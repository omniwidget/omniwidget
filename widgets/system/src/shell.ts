/**
 * Runs a command and returns its stdout, failing on a non-zero exit. The
 * platform layer is imported lazily so the widget module itself stays
 * importable in a browser (the loader just can't run there).
 */
import { Effect, Layer, Stream } from "effect"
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
      return yield* new Adapters.AdapterError({ adapter, message: `${command} exited with ${code}: ${stderr.trim().slice(0, 200)}` })
    }
    return stdout
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (cause) => Effect.fail(new Adapters.AdapterError({ adapter, message: `Could not run ${command}`, cause })))
  )

/** Bun's ChildProcessSpawner (and friends), loaded on first use. */
// A variable specifier keeps bundlers (the site's browser build) from pulling
// Node-only code into the bundle.
const BUN_SERVICES = "@effect/platform-bun/BunServices"

export const platform = Layer.unwrap(
  Effect.promise(() => import(BUN_SERVICES) as Promise<typeof import("@effect/platform-bun/BunServices")>).pipe(
    Effect.map((m) => m.layer)
  )
)
