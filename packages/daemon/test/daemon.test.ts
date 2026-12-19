import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Clock, Effect, Layer, Logger, Schema, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { Adapters, Ir, type Source, Platform } from "@omniwidget/core"
import { Daemon, DataDir, Files, type InstancesFile, paths, Sources, sources, Watcher } from "../src/index.ts"

let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "widgetd-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

interface Count {
  readonly n: number
  readonly now: number
  readonly label: string
}

/** A source that counts its loads, stamps the (test) clock, and fails when told to. */
const counter = (fail: (n: number) => boolean = () => false): Source.WidgetSource<{ label: string }, Count> => {
  let n = 0
  return {
    id: "counter",
    title: "Counter",
    sizes: ["small", "medium"],
    refresh: 60,
    config: Schema.Struct({ label: Schema.String }),
    defaults: { label: "x" },
    load: (c) =>
      Effect.gen(function*() {
        n++
        if (fail(n)) return yield* new Adapters.AdapterError({ adapter: "counter", message: `load ${n} failed` })
        return { n, now: yield* Clock.currentTimeMillis, label: c.label }
      }),
    view: (d) => `<ow-widget title="Counter"><p>${d.label} ${d.n} at ${d.now}</p></ow-widget>`
  }
}

const quiet = Logger.layer([])

const run = <A, E>(
  list: ReadonlyArray<Source.WidgetSource<any, any>>,
  effect: Effect.Effect<A, E, Daemon | Files | DataDir | Scope.Scope>,
  options: { readonly testClock?: boolean } = {}
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Daemon.layerNoDeps.pipe(
          Layer.provideMerge(Layer.mergeAll(Files.layer, Sources.layerWith(list), DataDir.layerWith(dir), Platform.layer))
        )
      ),
      Effect.provide(options.testClock === false ? quiet : Layer.merge(TestClock.layer(), quiet)),
      Effect.scoped
    )
  )

const readText = (path: string) => Effect.promise(async () => {
  const f = Bun.file(path)
  return (await f.exists()) ? await f.text() : undefined
})

/** Waits (in real time) for file I/O done by background fibers. */
const waitFor = (path: string, check: (text: string | undefined) => boolean) =>
  Effect.gen(function*() {
    for (let i = 0; i < 400; i++) {
      const text = yield* readText(path)
      if (check(text)) {
        // Let the instance fiber finish trailing writes (e.g. .html) and park on TestClock.
        yield* Effect.promise(() => Bun.sleep(25))
        yield* Effect.yieldNow
        return text
      }
      yield* Effect.promise(() => Bun.sleep(5))
    }
    return yield* Effect.die(new Error(`timed out waiting for ${path}: ${yield* readText(path)}`))
  })

/** Lets background fibers run, then returns the file as it is. */
const settle = (path: string) => Effect.promise(() => Bun.sleep(40)).pipe(Effect.andThen(readText(path)))

const writeInstances = (file: InstancesFile) =>
  Effect.promise(() => Bun.write(paths(dir).instancesFile, JSON.stringify(file)))

const one = (id: string, extra: Partial<InstancesFile["instances"][number]> = {}): InstancesFile => ({
  instances: [{ id, widget: "counter", size: "small", ...extra }]
})

test("creates a default instances.json and writes JSON + HTML for the sun widget", async () => {
  await run(sources, Effect.gen(function*() {
    const daemon = yield* Daemon
    yield* daemon.reconcile
    expect(yield* daemon.running).toEqual(["sun-large", "sun-medium", "sun-small"])
    const p = paths(dir)
    expect(JSON.parse((yield* readText(p.instancesFile))!).instances).toHaveLength(3)
    for (const size of ["small", "medium", "large"] as const) {
      const json = yield* waitFor(p.json(`sun-${size}`), (t) => t !== undefined)
      const widget = Schema.decodeUnknownSync(Ir.Widget)(JSON.parse(json!))
      expect(widget.size).toBe(size)
      expect(widget.id).toBe("sunrise-sunset")
      expect(yield* waitFor(p.html(`sun-${size}`), (t) => t !== undefined)).toContain("ow-widget")
    }
  }))
})

test("refreshes on the source's schedule (test clock)", async () => {
  await run([counter()], Effect.gen(function*() {
    yield* writeInstances(one("c"))
    yield* (yield* Daemon).reconcile
    const json = paths(dir).json("c")
    yield* waitFor(json, (t) => t?.includes("x 1 at 0") ?? false)
    yield* TestClock.adjust("59 seconds")
    expect(yield* settle(json)).toContain("x 1 at 0")
    yield* TestClock.adjust("1 second")
    yield* waitFor(json, (t) => t?.includes("x 2 at 60000") ?? false)
    yield* TestClock.adjust("60 seconds")
    yield* waitFor(json, (t) => t?.includes("x 3 at 120000") ?? false)
  }))
})

test("a failing loader keeps the last good output and recovers on the next tick", async () => {
  await run([counter((n) => n === 2 || n === 3)], Effect.gen(function*() {
    yield* writeInstances(one("c"))
    yield* (yield* Daemon).reconcile
    const json = paths(dir).json("c")
    const first = yield* waitFor(json, (t) => t?.includes("x 1 at 0") ?? false)
    yield* TestClock.adjust("60 seconds")
    expect(yield* settle(json)).toBe(first)
    yield* TestClock.adjust("60 seconds")
    expect(yield* settle(json)).toBe(first)
    yield* TestClock.adjust("60 seconds")
    yield* waitFor(json, (t) => t?.includes("x 4 at 180000") ?? false)
  }))
})

test("a loader that never succeeds writes nothing", async () => {
  await run([counter(() => true)], Effect.gen(function*() {
    yield* writeInstances(one("c"))
    const daemon = yield* Daemon
    yield* daemon.reconcile
    expect(yield* daemon.running).toEqual(["c"])
    expect(yield* settle(paths(dir).json("c"))).toBeUndefined()
  }))
})

test("reconcile starts, stops and restarts instances; moves don't restart", async () => {
  await run([counter()], Effect.gen(function*() {
    const daemon = yield* Daemon
    const p = paths(dir)
    yield* writeInstances({
      instances: [
        { id: "a", widget: "counter", size: "small" },
        { id: "b", widget: "counter", size: "small" }
      ]
    })
    yield* daemon.reconcile
    expect(yield* daemon.running).toEqual(["a", "b"])
    yield* waitFor(p.json("a"), (t) => t !== undefined)
    const b = yield* waitFor(p.json("b"), (t) => t !== undefined)

    // Moving and hiding b (what the companion app writes) changes nothing.
    yield* writeInstances({
      panelLevel: "floating",
      instances: [
        { id: "a", widget: "counter", size: "small" },
        { id: "b", widget: "counter", size: "small", position: { x: 10, y: 20 }, hidden: true }
      ]
    })
    yield* daemon.reconcile
    expect(yield* settle(p.json("b"))).toBe(b)

    // Drop a, resize and relabel b, add c, and list an unknown widget.
    yield* writeInstances({
      instances: [
        { id: "b", widget: "counter", size: "medium", settings: { label: "y" } },
        { id: "c", widget: "counter", size: "small" },
        { id: "d", widget: "nope", size: "small" }
      ]
    })
    yield* daemon.reconcile
    expect(yield* daemon.running).toEqual(["b", "c"])
    expect(yield* readText(p.json("a"))).toBeUndefined()
    expect(yield* readText(p.html("a"))).toBeUndefined()
    const resized = yield* waitFor(p.json("b"), (t) => t?.includes("\"size\": \"medium\"") ?? false)
    expect(resized).toContain("y ")
    yield* waitFor(p.json("c"), (t) => t !== undefined)
  }))
})

test("an invalid instances.json keeps the running instances", async () => {
  await run([counter()], Effect.gen(function*() {
    const daemon = yield* Daemon
    yield* writeInstances(one("c"))
    yield* daemon.reconcile
    yield* Effect.promise(() => Bun.write(paths(dir).instancesFile, "{ not json"))
    yield* daemon.reconcile
    expect(yield* daemon.running).toEqual(["c"])
    yield* writeInstances({ instances: [{ id: "../escape", widget: "counter", size: "small" }] })
    yield* daemon.reconcile
    expect(yield* daemon.running).toEqual(["c"])
  }))
})

test("the watcher reconciles when instances.json changes (live clock)", async () => {
  await run([counter()], Effect.gen(function*() {
    yield* writeInstances(one("first"))
    yield* Layer.build(Watcher)
    const p = paths(dir)
    yield* waitFor(p.json("first"), (t) => t !== undefined)
    yield* writeInstances(one("second"))
    yield* waitFor(p.json("second"), (t) => t !== undefined)
    yield* waitFor(p.json("first"), (t) => t === undefined)
  }), { testClock: false })
})
