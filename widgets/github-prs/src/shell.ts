/**
 * Runs a command and returns its stdout, failing on a non-zero exit. Needs a
 * ChildProcessSpawner, which the host provides (see core's Platform.ts).
 */
import { Effect, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Adapters } from "@omniwidget/core"

export const run = (adapter: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make(command, args))
    const [stdout, stderr, code] = yield* Effect.all([
      handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
      handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      handle.exitCode
    ], { concurrency: "unbounded" })
    if (code !== 0) {
      const detail = stderr.trim().slice(0, 200)
      const message = command === "gh" && /gh auth login|not logged in|authentication/i.test(detail)
        ? `Run 'gh auth login' to authenticate GitHub CLI (${detail})`
        : `${command} exited with ${code}: ${detail}`
      return yield* new Adapters.AdapterError({ adapter, message })
    }
    return stdout
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (cause) => {
      const isNotFound = (cause as { readonly reason?: { readonly _tag?: string } }).reason?._tag === "NotFound" ||
        String(cause).includes("ENOENT")
      const message = command === "gh" && isNotFound
        ? "GitHub CLI (gh) not found — install gh and run 'gh auth login'"
        : `Could not run ${command}`
      return Effect.fail(new Adapters.AdapterError({ adapter, message, cause }))
    })
  )
