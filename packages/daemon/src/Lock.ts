/**
 * A lock file shared by every process that writes a file in the data dir
 * (the convention is the same in TypeScript and Swift):
 *
 *   <file>.lock   e.g. <dataDir>/instances.json.lock
 *
 * - **Acquire**: create the lock file exclusively (`open(…, "wx")`,
 *   `O_CREAT | O_EXCL`) and write `{"pid": <pid>, "at": <ms since the epoch>}`.
 * - **Busy**: if it exists, retry with backoff (5 ms doubling to 100 ms, with
 *   jitter) for up to ~2 s, then give up with `LockTimeout`.
 * - **Stale**: a lock whose `at` is more than 10 s ago is stale (when its
 *   content can't be read or parsed, its modification time counts instead);
 *   whoever sees that removes it and retries. Nobody holds the lock for long:
 *   it covers one read-modify-write.
 * - **Release**: unlink the lock file, but only if it is still ours (same
 *   `pid` and `at`), so a holder whose lock was broken as stale can't remove
 *   the next holder's.
 * - **Writes under the lock are atomic**: write a sibling temp file and
 *   rename it over the target, so readers that don't lock never see half a
 *   file.
 */
import { open, readFile, stat, unlink } from "node:fs/promises"
import { Clock, Duration, Effect, Random, Schema } from "effect"

/** A lock older than this is abandoned. */
export const STALE_AFTER = Duration.seconds(10)
/** How long `withLock` keeps retrying before it fails. */
export const ACQUIRE_TIMEOUT = Duration.seconds(2)

export const lockPath = (file: string) => `${file}.lock`

export class LockTimeout extends Schema.TaggedError<LockTimeout>()("LockTimeout", {
  path: Schema.String,
  message: Schema.String
}) {}

export class LockError extends Schema.TaggedError<LockError>()("LockError", {
  path: Schema.String,
  message: Schema.String,
  cause: Schema.Defect()
}) {}

const LockContent = Schema.fromJsonString(Schema.Struct({ pid: Schema.Finite, at: Schema.Finite }))
const decodeContent = Schema.decodeUnknownOption(LockContent)

const code = (cause: unknown) =>
  cause !== null && typeof cause === "object" && "code" in cause ? String((cause as { code: unknown }).code) : undefined

/** One attempt: true when we created the lock. */
const tryCreate = (path: string, content: string) =>
  Effect.tryPromise({
    try: async () => {
      const handle = await open(path, "wx")
      try {
        await handle.writeFile(content)
      } finally {
        await handle.close()
      }
      return true
    },
    catch: (cause) => cause
  }).pipe(
    Effect.catch((cause) =>
      code(cause) === "EEXIST"
        ? Effect.succeed(false)
        : Effect.fail(new LockError({ path, message: `can't create ${path}: ${String(cause)}`, cause }))
    )
  )

/** When the lock at `path` was taken (ms), or undefined when it's gone. */
const takenAt = (path: string) =>
  Effect.promise(async () => {
    try {
      const text = await readFile(path, "utf8")
      const content = decodeContent(text)
      if (content._tag === "Some") return content.value.at
    } catch (cause) {
      if (code(cause) === "ENOENT") return undefined
    }
    try {
      return (await stat(path)).mtimeMs
    } catch {
      return undefined
    }
  })

/** Takes the lock, retrying with backoff; returns what we wrote (to check on release). */
export const acquire = Effect.fnUntraced(function*(file: string, options?: { readonly timeout?: Duration.Input }) {
  const path = lockPath(file)
  const start = yield* Clock.currentTimeMillis
  const deadline = start + Duration.toMillis(Duration.fromInputUnsafe(options?.timeout ?? ACQUIRE_TIMEOUT))
  let delay = 5
  while (true) {
    const now = yield* Clock.currentTimeMillis
    const content = JSON.stringify({ pid: process.pid, at: now })
    if (yield* tryCreate(path, content)) return content
    const at = yield* takenAt(path)
    if (at !== undefined && now - at > Duration.toMillis(STALE_AFTER)) {
      yield* Effect.logWarning(`removing stale lock ${path} (taken ${Math.round((now - at) / 1000)} s ago)`)
      yield* Effect.promise(() => unlink(path).catch(() => undefined))
      continue
    }
    if (now >= deadline) {
      return yield* new LockTimeout({ path, message: `${path} is held by another process (tried for ${now - start} ms)` })
    }
    const jitter = yield* Random.nextBetween(0.5, 1.5)
    yield* Effect.sleep(Duration.millis(Math.min(delay * jitter, Math.max(1, deadline - now))))
    delay = Math.min(delay * 2, 100)
  }
})

/** Unlinks the lock if it is still the one we wrote. */
export const release = (file: string, content: string) =>
  Effect.promise(async () => {
    const path = lockPath(file)
    try {
      if ((await readFile(path, "utf8")) === content) await unlink(path)
    } catch {
      // already gone
    }
  })

/** Runs `effect` while holding `<file>.lock`. */
export const withLock = <A, E, R>(
  file: string,
  effect: Effect.Effect<A, E, R>,
  options?: { readonly timeout?: Duration.Input }
): Effect.Effect<A, E | LockTimeout | LockError, R> =>
  Effect.acquireUseRelease(acquire(file, options), () => effect, (content) => release(file, content))
