/**
 * widgetd: keeps every instance in `instances.json` built and written to disk.
 *
 *   <dataDir>/instances.json          what to run (created with defaults if missing)
 *   <dataDir>/instances/<id>.json     encoded `Ir.Widget`, rewritten atomically
 *   <dataDir>/instances/<id>.html     the same widget through the web renderer
 *
 * Each instance runs `Source.build` on its source's `refresh` schedule in its
 * own fiber. A failed refresh is logged and leaves the last good files alone.
 * `reconcile` diffs the file against what's running: new instances start,
 * removed ones stop (and their files go), and instances whose widget, size or
 * settings changed restart. Position and visibility changes (written by the
 * companion app) don't restart anything.
 */
import { homedir } from "node:os"
import { join } from "node:path"
import { Config, Context, Duration, Effect, FiberMap, Layer, Option, Predicate, Ref, Schedule, Schema, Semaphore, Stream } from "effect"
import { Ir, Platform, Source } from "@omniwidget/core"
import { CSS, render } from "@omniwidget/web"
import { Files } from "./Files.ts"
import { defaultInstances, type Instance, InstancesJson } from "./Instances.ts"
import { type AnySource, Sources } from "./Registry.ts"

/** Seconds between refreshes for sources that don't say. */
export const DEFAULT_REFRESH = 300

export class DataDir extends Context.Service<DataDir, string>()("@omniwidget/daemon/DataDir") {
  static readonly defaultPath = join(homedir(), "Library", "Application Support", "omniwidget")
  /** `OMNIWIDGET_DATA_DIR`, else `~/Library/Application Support/omniwidget`. */
  static readonly layer = Layer.effect(
    DataDir,
    Config.NonEmptyString("OMNIWIDGET_DATA_DIR").pipe(Config.withDefault(DataDir.defaultPath))
  )
  static readonly layerWith = (dir: string) => Layer.succeed(DataDir, dir)
}

export const paths = (dataDir: string) => ({
  instancesFile: join(dataDir, "instances.json"),
  instancesDir: join(dataDir, "instances"),
  json: (id: string) => join(dataDir, "instances", `${id}.json`),
  html: (id: string) => join(dataDir, "instances", `${id}.html`)
})

/** A standalone page for web tiles: the web renderer's output, transparent around the widget. */
export const webPage = (widget: Ir.Widget) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${widget.title.replace(/</g, "&lt;")}</title>
<style>${CSS}
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
.ow-widget{box-shadow:none}</style></head>
<body>${render(widget)}</body></html>
`

const mergeSettings = (source: AnySource, settings: Instance["settings"]) =>
  settings === undefined
    ? source.defaults
    : Predicate.isObject(source.defaults)
    ? { ...source.defaults, ...settings }
    : settings

const encodeWidget = Schema.encodeSync(Ir.Widget)

export class Daemon extends Context.Service<Daemon, {
  /** Re-read `instances.json` and start, stop or restart instances to match it. */
  readonly reconcile: Effect.Effect<void>
  /** Ids of the instances currently running, sorted. */
  readonly running: Effect.Effect<ReadonlyArray<string>>
}>()("@omniwidget/daemon/Daemon") {
  static readonly layerNoDeps = Layer.effect(
    Daemon,
    Effect.gen(function*() {
      const files = yield* Files
      const sources = yield* Sources
      const p = paths(yield* DataDir)
      const fibers = yield* FiberMap.make<string>()
      /** Instance id → key of what it's running (widget, size, settings). */
      const state = yield* Ref.make(new Map<string, string>())
      const lock = yield* Semaphore.make(1)
      /** The platform loaders run on, captured once: whoever builds this layer chooses it. */
      const platform = yield* Effect.context<Platform.Services>()

      const refreshOnce = Effect.fnUntraced(function*(inst: Instance, source: AnySource) {
        const widget = yield* Source.build(source, inst.size, mergeSettings(source, inst.settings)).pipe(
          Effect.provideContext(platform)
        )
        yield* files.writeAtomic(p.html(inst.id), webPage(widget))
        yield* files.writeAtomic(p.json(inst.id), JSON.stringify(encodeWidget(widget), null, 2) + "\n")
        yield* Effect.logDebug(`refreshed ${inst.id}`)
      })

      const runInstance = (inst: Instance, source: AnySource) =>
        refreshOnce(inst, source).pipe(
          Effect.catchCause((cause) => Effect.logError(`refresh failed for ${inst.id}; keeping last good output`, cause)),
          Effect.repeat(Schedule.spaced(Duration.seconds(source.refresh ?? DEFAULT_REFRESH))),
          Effect.annotateLogs({ instance: inst.id, widget: inst.widget })
        )

      const readInstances = Effect.gen(function*() {
        const text = yield* files.read(p.instancesFile)
        if (Option.isNone(text)) {
          yield* files.writeAtomic(p.instancesFile, JSON.stringify(defaultInstances, null, 2) + "\n")
          yield* Effect.logInfo(`created ${p.instancesFile} with default instances`)
          return defaultInstances
        }
        return yield* Schema.decodeUnknownEffect(InstancesJson)(text.value)
      })

      const reconcile = Effect.gen(function*() {
        const file = yield* readInstances
        const desired = new Map<string, { inst: Instance; source: AnySource; key: string }>()
        for (const inst of file.instances) {
          const source = sources.get(inst.widget)
          if (desired.has(inst.id)) {
            yield* Effect.logWarning(`duplicate instance id ${inst.id}; ignoring the later one`)
          } else if (!source) {
            yield* Effect.logWarning(`instance ${inst.id}: unknown widget "${inst.widget}"`)
          } else if (!source.sizes.includes(inst.size)) {
            yield* Effect.logWarning(`instance ${inst.id}: ${inst.widget} has no ${inst.size} size`)
          } else {
            const key = JSON.stringify([inst.widget, inst.size, inst.settings ?? null])
            desired.set(inst.id, { inst, source, key })
          }
        }

        const current = yield* Ref.get(state)
        for (const [id, key] of current) {
          const next = desired.get(id)
          if (next?.key === key) continue
          yield* FiberMap.remove(fibers, id)
          if (!next) {
            yield* Effect.logInfo(`stopped ${id}`)
            yield* files.remove(p.json(id))
            yield* files.remove(p.html(id))
          }
        }
        for (const [id, { inst, source, key }] of desired) {
          if (current.get(id) === key) continue
          yield* Effect.logInfo(`${current.has(id) ? "restarting" : "starting"} ${id} (${inst.widget}, ${inst.size})`)
          yield* FiberMap.run(fibers, id, runInstance(inst, source))
        }
        yield* Ref.set(state, new Map([...desired].map(([id, d]) => [id, d.key])))
      }).pipe(
        Effect.catch((error) => Effect.logError(`can't apply ${p.instancesFile}; keeping current instances`, error)),
        lock.withPermits(1)
      )

      const running = Ref.get(state).pipe(Effect.map((m) => [...m.keys()].sort()))

      return Daemon.of({ reconcile, running })
    })
  )
}

/** Runs the daemon: reconcile once, then again whenever `instances.json` changes. */
export const Watcher = Layer.effectDiscard(Effect.gen(function*() {
  const daemon = yield* Daemon
  const files = yield* Files
  const dataDir = yield* DataDir
  yield* Effect.logInfo(`widgetd: data dir ${dataDir}`)
  yield* daemon.reconcile
  yield* files.watch(dataDir, "instances.json").pipe(
    Stream.debounce(Duration.millis(150)),
    Stream.runForEach(() => daemon.reconcile),
    Effect.catch((error) => Effect.logError("watching instances.json failed", error)),
    Effect.forkScoped
  )
}))

/** Everything but the data dir, sources and file system. */
export const layerNoDeps = Watcher.pipe(Layer.provideMerge(Daemon.layerNoDeps))

/** The production daemon. */
export const layer = layerNoDeps.pipe(
  Layer.provide([Files.layer, Sources.layer, DataDir.layer, Platform.layer])
)
