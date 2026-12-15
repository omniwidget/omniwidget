import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Logger } from "effect"
import { Platform } from "@omniwidget/core"
import {
  approvalsPath,
  approve,
  Daemon,
  DataDir,
  Files,
  listPending,
  paths,
  pendingPath,
  revoke,
  Sources,
  sources
} from "../src/index.ts"

let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "widgetd-approvals-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

/** A declarative widget whose shell source leaves a marker file when it runs: the spy. */
const saveWidget = (id: string, command: string) =>
  Bun.write(
    join(dir, "widgets", `${id}.json`),
    JSON.stringify({
      id,
      html: `<ow-widget title="Up"><ow-data name="up" source="shell" command="${command}"></ow-data><p>{{up}}</p></ow-widget>`,
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
      widget: { title: "Up", size: "small" }
    })
  )

const files = Effect.runSync(Effect.gen(function*() {
  return yield* Files
}).pipe(Effect.provide(Files.layer)))

const run = <A, E>(effect: Effect.Effect<A, E, Daemon>) =>
  Effect.runPromise(effect.pipe(
    Effect.provide(Daemon.layerNoDeps.pipe(
      Layer.provide(Layer.mergeAll(Files.layer, Sources.layerWith(sources), DataDir.layerWith(dir), Platform.layer))
    )),
    Effect.provide(Logger.layer([])),
    Effect.scoped
  ))

const settle = () => Bun.sleep(150)

test("an unapproved shell source never runs; approving runs it; changing the command needs a new approval", async () => {
  const marker = join(dir, "ran")
  await saveWidget("up-abc123", `touch ${marker} && echo yes`)
  await Bun.write(paths(dir).instancesFile, JSON.stringify({ instances: [{ id: "up", widget: "up-abc123", size: "small" }] }))

  await run(Effect.gen(function*() {
    const daemon = yield* Daemon
    yield* daemon.reconcile
    yield* Effect.promise(settle)
    expect(existsSync(marker)).toBe(false)
    const built = yield* Effect.promise(() => Bun.file(paths(dir).json("up")).text())
    expect(built).toContain("Needs approval")
    const pending = JSON.parse(yield* Effect.promise(() => Bun.file(pendingPath(dir)).text()))
    expect(pending.pending).toMatchObject([{ instance: "up", widget: "up-abc123", name: "up", source: "shell", summary: `shell: touch ${marker} && echo yes` }])
    expect(yield* listPending(files, dir)).toHaveLength(1)

    const approved = yield* approve(files, dir, "up")
    expect(approved.approved).toEqual([`shell: touch ${marker} && echo yes`])
    expect((yield* approve(files, dir, "up")).approved).toEqual([])
    yield* daemon.reconcile
    yield* Effect.promise(settle)
    expect(existsSync(marker)).toBe(true)
    expect(yield* Effect.promise(() => Bun.file(paths(dir).json("up")).text())).toContain(`"text": "yes"`)
    expect(yield* listPending(files, dir)).toEqual([])
    expect(JSON.parse(yield* Effect.promise(() => Bun.file(pendingPath(dir)).text())).pending).toEqual([])

    // A different command is a different spec: back to "Needs approval", and the new command doesn't run.
    const marker2 = join(dir, "ran2")
    yield* Effect.promise(() => saveWidget("up-abc123", `touch ${marker2}`))
    yield* daemon.reconcile
    yield* Effect.promise(settle)
    expect(existsSync(marker2)).toBe(false)
    expect(yield* Effect.promise(() => Bun.file(paths(dir).json("up")).text())).toContain("Needs approval")

    // Revoking stops the old one too.
    yield* Effect.promise(() => saveWidget("up-abc123", `touch ${marker} && echo yes`))
    expect((yield* revoke(files, dir, "up-abc123")).revoked).toEqual([`shell: touch ${marker} && echo yes`])
    yield* daemon.reconcile
    yield* Effect.promise(settle)
    expect(yield* Effect.promise(() => Bun.file(paths(dir).json("up")).text())).toContain("Needs approval")
  }))
})

test("a corrupt approvals.json approves nothing", async () => {
  const marker = join(dir, "ran")
  await saveWidget("up-abc123", `touch ${marker}`)
  await Bun.write(paths(dir).instancesFile, JSON.stringify({ instances: [{ id: "up", widget: "up-abc123", size: "small" }] }))
  await Effect.runPromise(approve(files, dir, "up"))
  await Bun.write(approvalsPath(dir), "{ not json")
  await run(Effect.gen(function*() {
    yield* (yield* Daemon).reconcile
    yield* Effect.promise(settle)
    expect(existsSync(marker)).toBe(false)
  }))
})

test("approve explains unknown ids and built-in widgets", async () => {
  await Bun.write(paths(dir).instancesFile, JSON.stringify({ instances: [{ id: "sun", widget: "sunrise-sunset", size: "small" }] }))
  const unknown = await Effect.runPromise(Effect.flip(approve(files, dir, "nope")))
  expect(unknown.message).toContain(`no instance or saved widget "nope"`)
  const builtin = await Effect.runPromise(Effect.flip(approve(files, dir, "sun")))
  expect(builtin.message).toContain("built-in widgets need no approval")
})

test("the CLI lists pending requests and approves", async () => {
  await saveWidget("up-abc123", "echo hi")
  await Bun.write(paths(dir).instancesFile, JSON.stringify({ instances: [{ id: "up", widget: "up-abc123", size: "small" }] }))
  const main = new URL("../src/main.ts", import.meta.url).pathname
  const cli = (...args: Array<string>) => {
    const p = Bun.spawnSync(["bun", main, ...args], { env: { ...process.env, OMNIWIDGET_DATA_DIR: dir } })
    return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() }
  }
  expect(cli("list-pending").out).toContain("up\tUp\tup\tshell: echo hi")
  expect(cli("approve", "up")).toEqual({ code: 0, out: "Approved for Up:\n  shell: echo hi\n" })
  expect(cli("list-pending").out).toContain("Nothing is waiting for approval.")
  expect(cli("approve").code).toBe(2)
  expect(cli("approve", "nope").code).toBe(1)
})
