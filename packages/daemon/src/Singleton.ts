/**
 * One widgetd per data dir. Omniwidget.app and its background agent start an
 * embedded widgetd on their own, and you may still run `bun run daemon` by
 * hand; two daemons writing the same files would fight. So the daemon holds
 *
 *   <dataDir>/widgetd.lock   flock(2)ed exclusively for its whole life; contains its pid
 *
 * The kernel drops an flock when its process dies, however it dies, so a lock
 * is never stale. A second widgetd for the same data dir fails with
 * `AlreadyRunning`, and `main.ts` exits with `ALREADY_RUNNING_EXIT` (75,
 * EX_TEMPFAIL), which the app's supervisor reads as "someone else has it; try
 * again later" rather than a crash.
 *
 * This is not the instances.json write lock (Lock.ts): that one is held for a
 * single read-modify-write by every writer; this one only keeps daemons apart.
 * flock comes from libc through bun:ffi; in a runtime without it (Node) the
 * lock is skipped with a warning.
 */
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { Effect, Option, Schema } from "effect"

export const ALREADY_RUNNING_EXIT = 75

export const daemonLockPath = (dataDir: string) => join(dataDir, "widgetd.lock")

export class AlreadyRunning extends Schema.TaggedError<AlreadyRunning>()("AlreadyRunning", {
  path: Schema.String,
  message: Schema.String
}) {}

export class DaemonLockError extends Schema.TaggedError<DaemonLockError>()("DaemonLockError", {
  path: Schema.String,
  message: Schema.String,
  cause: Schema.Defect()
}) {}

const LOCK_EX = 2
const LOCK_NB = 4
const LOCK_UN = 8

type Flock = (fd: number, operation: number) => number

/** libc's flock, or none outside Bun. Loaded once. */
const flock: Effect.Effect<Option.Option<Flock>> = Effect.cached(
  Effect.promise(async () => {
    if (!("Bun" in globalThis)) return Option.none<Flock>()
    const { dlopen, FFIType } = await import("bun:ffi")
    const path = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6"
    const lib = dlopen(path, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } })
    return Option.some<Flock>((fd, operation) => lib.symbols.flock(fd, operation))
  }).pipe(Effect.orElseSucceed(() => Option.none<Flock>()))
).pipe(Effect.runSync)

const holder = (path: string) =>
  Option.liftThrowable(() => readFileSync(path, "utf8").trim())().pipe(
    Option.filter((pid) => /^\d+$/.test(pid))
  )

/**
 * Holds the data dir's daemon lock until the scope closes. Fails with
 * `AlreadyRunning` when another live process holds it.
 */
export const holdDaemonLock = Effect.fnUntraced(function*(dataDir: string) {
  const path = daemonLockPath(dataDir)
  const lock = yield* flock
  if (Option.isNone(lock)) {
    return yield* Effect.logWarning(`widgetd: no flock in this runtime; not guarding ${path}`)
  }
  const fail = (message: string) => (cause: unknown) => new DaemonLockError({ path, message, cause })
  const fd = yield* Effect.try({
    try: () => {
      mkdirSync(dataDir, { recursive: true })
      return openSync(path, "a+")
    },
    catch: fail("can't open the daemon lock")
  })
  yield* Effect.acquireRelease(
    Effect.suspend(() => {
      if (lock.value(fd, LOCK_EX | LOCK_NB) === 0) return Effect.void
      closeSync(fd)
      const pid = Option.match(holder(path), { onNone: () => "", onSome: (pid) => ` (pid ${pid})` })
      return Effect.fail(
        new AlreadyRunning({ path, message: `another widgetd${pid} is already running for ${dataDir}` })
      )
    }).pipe(
      Effect.andThen(Effect.try({
        try: () => {
          ftruncateSync(fd, 0)
          writeSync(fd, `${process.pid}\n`, 0)
        },
        catch: fail("can't write the daemon lock")
      }))
    ),
    // Leave the file: unlinking it would let a third daemon lock a new inode
    // while a second still waits on the old one.
    () =>
      Effect.sync(() => {
        lock.value(fd, LOCK_UN)
        closeSync(fd)
      })
  )
})
