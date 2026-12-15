import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit } from "effect"
import { acquire, Files, instancesPath, lockPath, release, showInstance, withLock } from "../src/index.ts"

const WRITER = new URL("./fixtures/instances-writer.ts", import.meta.url).pathname
let root = ""
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "widgetd-lock-"))
})
afterAll(() => rm(root, { recursive: true, force: true }))

let n = 0
const freshDir = async () => {
  const dir = join(root, `d${n++}`)
  await Bun.write(join(dir, ".keep"), "")
  return dir
}

const ids = async (dir: string) =>
  (JSON.parse(await readFile(instancesPath(dir), "utf8")) as { instances: Array<{ id: string }> }).instances.map((i) => i.id).sort()

test("the lock file holds {pid, at} while held and is gone after", async () => {
  const dir = await freshDir()
  const file = join(dir, "x.json")
  const seen = await Effect.runPromise(withLock(file, Effect.promise(() => readFile(lockPath(file), "utf8"))))
  const content = JSON.parse(seen)
  expect(content.pid).toBe(process.pid)
  expect(Math.abs(content.at - Date.now())).toBeLessThan(5_000)
  expect(existsSync(lockPath(file))).toBe(false)
})

test("many fibers editing instances.json at once lose no updates", async () => {
  const dir = await freshDir()
  await Effect.runPromise(
    Effect.gen(function*() {
      const files = yield* Files
      yield* Effect.forEach(
        Array.from({ length: 40 }, (_, i) => i),
        (i) => showInstance(files, dir, `f-${i}`, "sunrise-sunset", { size: "small" }),
        { concurrency: "unbounded" }
      )
    }).pipe(Effect.provide(Files.layer))
  )
  expect(await ids(dir)).toEqual(Array.from({ length: 40 }, (_, i) => `f-${i}`).sort())
  expect(existsSync(lockPath(instancesPath(dir)))).toBe(false)
}, 20_000)

test("many processes editing instances.json at once lose no updates", async () => {
  const dir = await freshDir()
  const procs = Array.from({ length: 6 }, (_, p) =>
    Bun.spawn(["bun", WRITER, dir, `p${p}`, "8"], { stdout: "inherit", stderr: "inherit" }))
  expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0, 0, 0, 0, 0])
  const expected = Array.from({ length: 6 }, (_, p) => Array.from({ length: 8 }, (_, k) => `p${p}-${k}`)).flat().sort()
  expect(await ids(dir)).toEqual(expected)
}, 60_000)

test("a lock older than 10 s is stale and gets taken over", async () => {
  const dir = await freshDir()
  const file = join(dir, "x.json")
  await writeFile(lockPath(file), JSON.stringify({ pid: 999999, at: Date.now() - 11_000 }))
  expect(await Effect.runPromise(withLock(file, Effect.succeed("got it")))).toBe("got it")
  // Unreadable content falls back to the file's mtime.
  await writeFile(lockPath(file), "")
  const old = new Date(Date.now() - 20_000)
  await utimes(lockPath(file), old, old)
  expect(await Effect.runPromise(withLock(file, Effect.succeed("again")))).toBe("again")
})

test("a fresh lock held by someone else times out after the retry budget", async () => {
  const dir = await freshDir()
  const file = join(dir, "x.json")
  await writeFile(lockPath(file), JSON.stringify({ pid: 999999, at: Date.now() }))
  const started = Date.now()
  const exit = await Effect.runPromiseExit(withLock(file, Effect.succeed(1), { timeout: "300 millis" }))
  expect(Exit.isFailure(exit)).toBe(true)
  expect(String(exit)).toContain("LockTimeout")
  expect(Date.now() - started).toBeGreaterThanOrEqual(250)
  // and it wasn't removed: it isn't ours
  expect(existsSync(lockPath(file))).toBe(true)
})

test("release only removes our own lock", async () => {
  const dir = await freshDir()
  const file = join(dir, "x.json")
  const mine = await Effect.runPromise(acquire(file))
  await writeFile(lockPath(file), JSON.stringify({ pid: 1, at: Date.now() }))
  await Effect.runPromise(release(file, mine))
  expect(existsSync(lockPath(file))).toBe(true)
})
