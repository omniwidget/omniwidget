/**
 * The platform services widget loaders may use, and just-in-time selection of
 * the implementation for whatever runtime the host is running in.
 *
 * Loaders never pick a platform themselves: `load` declares what it needs
 * (`Effect<Data, AdapterError, Platform.Services>`) and the host provides it.
 *
 *   Effect.provide(Platform.layer)        – detect at first use: Bun, Node or browser
 *   Effect.provide(Platform.browser)      – fetch only; files and processes fail cleanly
 *   Effect.provide(myNodeLayer)           – a bundled host (e.g. Raycast) provides its own
 *
 * The Bun and Node implementations are imported lazily through variable
 * specifiers, so a browser bundle of core never pulls them in. The flip side:
 * a *bundled* Bun or Node host can't resolve them lazily and must provide its
 * own layer (the Raycast extension does, with @omniwidget/raycast's nodePlatform).
 */
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { ChildProcessSpawner } from "effect/process"

export type Services =
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
  | HttpClient.HttpClient

export type Runtime = "bun" | "node" | "browser"

export const detect = (): Runtime =>
  "Bun" in globalThis
    ? "bun"
    : typeof process !== "undefined" && typeof process.versions?.node === "string"
    ? "node"
    : "browser"

const unsupported = (module: string, method: string) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module,
    method,
    description: `${module}.${method} is not available in this runtime (${detect()})`
  })

/** Browser (or any fetch-only runtime): HTTP works, files and processes fail with a PlatformError. */
export const browser: Layer.Layer<Services> = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner)(
    ChildProcessSpawner.make(() => Effect.fail(unsupported("ChildProcess", "spawn")))
  ),
  FetchHttpClient.layer
)

// Variable specifiers keep bundlers from following these imports.
const BUN = "@effect/platform-bun/BunServices"
const NODE = "@effect/platform-node/NodeServices"

const native = (specifier: string) =>
  Effect.tryPromise({
    try: () => import(specifier) as Promise<{ readonly layer: Layer.Layer<Exclude<Services, HttpClient.HttpClient>> }>,
    catch: (cause) =>
      new Error(
        `Platform.layer couldn't load ${specifier} at runtime (${detect()}). Bundled hosts can't resolve it lazily: ` +
          `provide a platform layer yourself, e.g. Layer.merge(NodeServices.layer, FetchHttpClient.layer).`,
        { cause }
      )
  }).pipe(
    Effect.orDie,
    Effect.map((m) => Layer.merge(m.layer, FetchHttpClient.layer))
  )

/** Picks the platform for the current runtime the first time it's built. */
export const layer: Layer.Layer<Services> = Layer.unwrap(
  Effect.suspend(() => {
    switch (detect()) {
      case "bun":
        return native(BUN)
      case "node":
        return native(NODE)
      case "browser":
        return Effect.succeed(browser)
    }
  })
)
