import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Logger, Schema, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { Ir, Platform, type Source } from "@omniwidget/core"
import { Daemon, DataDir, Files, paths, rasterTargets, Sources, sourcesPath } from "../src/index.ts"

let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "widgetd-out-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Small is native only; medium and large add an svg with a filter (outside the Vector subset, so an Html node) next to the text. */
const sized: Source.WidgetSource<{ label: string; on: boolean }, { label: string }> = {
  id: "sized",
  title: "Sized",
  sizes: ["small", "medium", "large"],
  config: Schema.Struct({ label: Schema.String, on: Schema.Boolean }),
  defaults: { label: "x", on: true },
  load: (c) => Effect.succeed({ label: c.label }),
  view: (d, size) =>
    size === "small"
      ? `<ow-widget><p>${d.label} ${size}</p></ow-widget>`
      : `<ow-widget><p>${d.label} ${size}</p><svg width="40" height="20"><filter id="f"><feGaussianBlur stdDeviation="1"/></filter><rect width="40" height="20" filter="url(#f)"/></svg></ow-widget>`
}

const run = <A, E>(effect: Effect.Effect<A, E, Daemon | Files | DataDir | Scope.Scope>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Daemon.layerNoDeps.pipe(
          Layer.provideMerge(Layer.mergeAll(Files.layer, Sources.layerWith([sized]), DataDir.layerWith(dir), Platform.layer))
        )
      ),
      Effect.provide(Layer.merge(TestClock.layer(), Logger.layer([]))),
      Effect.scoped
    )
  )

const readText = (path: string) =>
  Effect.promise(async () => {
    const f = Bun.file(path)
    return (await f.exists()) ? await f.text() : undefined
  })

const waitFor = (path: string, check: (text: string | undefined) => boolean = (t) => t !== undefined) =>
  Effect.gen(function*() {
    for (let i = 0; i < 400; i++) {
      const text = yield* readText(path)
      if (check(text)) return text
      yield* Effect.promise(() => Bun.sleep(5))
    }
    return yield* Effect.die(new Error(`timed out waiting for ${path}`))
  })

const writeInstances = (instances: ReadonlyArray<Record<string, unknown>>) =>
  Effect.promise(() => Bun.write(paths(dir).instancesFile, JSON.stringify({ instances })))

const decode = (text: string | undefined) => Schema.decodeUnknownSync(Ir.Widget)(JSON.parse(text!))

test("builds every size the source has, keeping <id>.json the instance's own size", async () => {
  await run(Effect.gen(function*() {
    yield* writeInstances([{ id: "s", widget: "sized", size: "medium" }])
    yield* (yield* Daemon).reconcile
    const p = paths(dir)
    expect(decode(yield* waitFor(p.json("s"))).size).toBe("medium")
    for (const size of ["small", "medium", "large"] as const) {
      const w = decode(yield* waitFor(p.sized("s", size)))
      expect(w.size).toBe(size)
    }
    expect(yield* readText(p.sized("s", "wide"))).toBeUndefined()

    // Removing the instance removes every size and its raster pages.
    yield* writeInstances([])
    yield* (yield* Daemon).reconcile
    expect(yield* Effect.promise(() => readdir(p.instancesDir))).toEqual([])
  }))
})

test("writes a raster page per Html node, by index path", async () => {
  await run(Effect.gen(function*() {
    yield* writeInstances([{ id: "s", widget: "sized", size: "small" }])
    yield* (yield* Daemon).reconcile
    const p = paths(dir)
    const large = decode(yield* waitFor(p.sized("s", "large")))
    expect(rasterTargets(large.root).map((t) => t.path)).toEqual(["1"])
    const page = yield* waitFor(join(p.raster("s", "large"), "1.html"))
    expect(page).toContain("<svg")
    expect(page).toContain("ow-widget")
    expect(page).not.toContain("large</div>") // only the node, not the text beside it
    // The small layout has no Html node, so no raster dir.
    expect(yield* readText(join(p.raster("s", "small"), "1.html"))).toBeUndefined()
  }))
})

test("rasterTargets: Html and Raster nodes, not inside each other", () => {
  const html = { _tag: "Html", html: "<svg/>" } as const
  const text = { _tag: "Text", text: "t" } as const
  const root: Ir.Node = {
    _tag: "Stack",
    direction: "vertical",
    children: [
      text,
      { _tag: "Stack", direction: "horizontal", children: [text, html] },
      { _tag: "Raster", of: { _tag: "Stack", direction: "vertical", children: [html] } }
    ]
  }
  expect(rasterTargets(root).map((t) => t.path)).toEqual(["1.1", "2"])
  expect(rasterTargets(html).map((t) => t.path)).toEqual(["root"])
  expect(rasterTargets(text)).toEqual([])
})

test("sources.json lists sources with their settings as JSON Schema", async () => {
  await run(Effect.gen(function*() {
    yield* writeInstances([])
    yield* Effect.promise(() =>
      Bun.write(
        join(dir, "widgets", "chat-1.json"),
        JSON.stringify({ id: "chat-1", html: "<ow-widget title=\"Chat\"><p>hi</p></ow-widget>", updatedAt: "x", widget: { title: "Chat", size: "small" } })
      )
    )
    yield* (yield* Daemon).reconcile
    const file = JSON.parse((yield* readText(sourcesPath(dir)))!)
    expect(file.sources.map((s: { id: string }) => s.id)).toEqual(["sized", "chat-1"])
    const [builtin, chat] = file.sources
    expect(builtin.kind).toBe("builtin")
    expect(builtin.sizes).toEqual(["small", "medium", "large"])
    expect(builtin.defaults).toEqual({ label: "x", on: true })
    expect(builtin.settings.schema.properties).toEqual({ label: { type: "string" }, on: { type: "boolean" } })
    expect(chat.kind).toBe("declarative")
    expect(chat.title).toBe("Chat")
  }))
})
