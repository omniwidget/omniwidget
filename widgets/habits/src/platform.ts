/**
 * Bun's FileSystem (and friends), imported lazily on first use so the widget
 * module stays importable in a browser (the loader just can't run there).
 */
import { Effect, Layer } from "effect"

// A variable specifier keeps bundlers (the site's browser build) from pulling
// Node-only code into the bundle.
const BUN_SERVICES = "@effect/platform-bun/BunServices"

export const platform = Layer.unwrap(
  Effect.promise(() => import(BUN_SERVICES) as Promise<typeof import("@effect/platform-bun/BunServices")>).pipe(
    Effect.map((m) => m.layer)
  )
)
