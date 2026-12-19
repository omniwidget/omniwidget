/**
 * widgetd: keeps every instance in `instances.json` built and written to disk.
 *
 *   <dataDir>/instances.json          what to run (created with defaults if missing)
 *   <dataDir>/instances/<id>.json     encoded `Ir.Widget`, rewritten atomically
 *   <dataDir>/instances/<id>.html     the same widget through the web renderer
 *   <dataDir>/instances/<id>.<size>.json   the instance in each size its source has
 *                                     (`sizesToBuild`), for WidgetKit's families
 *   <dataDir>/instances/<id>.<size>.raster/<path>.html   pages for hosts to
 *                                     rasterize: Html/Raster nodes (Raster.ts)
 *   <dataDir>/sources.json            every source with its settings schema (Catalog.ts)
 *
 * Each instance runs `Source.build` on its source's `refresh` schedule in its
 * own fiber. A failed refresh is logged and leaves the last good files alone.
 * `reconcile` diffs the file against what's running: new instances start,
 * removed ones stop (and their files go), and instances whose widget, size or
 * settings changed restart. Position and visibility changes (written by the
 * companion app) don't restart anything.
 *
 * An instance's `widget` is a built-in source id (Registry.ts) or the id of a
 * declarative widget saved in `<dataDir>/widgets/` (Library.ts, written by
 * the MCP server). Declarative instances restart when their HTML or the
 * approval of one of their sources changes; their unapproved shell/mcp
 * sources never run and are listed in `<dataDir>/pending.json` (Approvals.ts).
 */
import { homedir } from "node:os"
import { join } from "node:path"
import { Config, Context, Duration, Effect, FiberMap, Layer, Option, Predicate, Ref, Schedule, Schema, Semaphore, Stream } from "effect"
import { Adapters, Declarative, Ir, Platform, Source } from "@omniwidget/core"
import { approvalHash, approvalsPath, isApprovedIn, pendingItems, pendingPath, readApprovals } from "./Approvals.ts"
import { CSS, render, SIZES } from "@omniwidget/web"
import { catalog, sourcesPath } from "./Catalog.ts"
import { rasterPage, rasterTargets } from "./Raster.ts"
import { Files } from "./Files.ts"
import { defaultInstances, type Instance, InstancesJson, withInstancesLock } from "./Instances.ts"
import { gatedSpecs, libraryDir, readSaved, type SavedWidget } from "./Library.ts"
import { McpServers } from "./McpServers.ts"
import { type AnySource, Sources } from "./Registry.ts"

/** Seconds between refreshes for sources that don't say. */
export const DEFAULT_REFRESH = 300

export class DataDir extends Context.Service<DataDir, string>()("@omniwidget/daemon/DataDir") {
  static readonly defaultPath = process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "omniwidget")
    : join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "omniwidget")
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
  html: (id: string) => join(dataDir, "instances", `${id}.html`),
  /** The instance built in `size` (every size in `sizesToBuild`). */
  sized: (id: string, size: Ir.Size) => join(dataDir, "instances", `${id}.${size}.json`),
  /** Raster pages (and the host's PNGs) for the instance in `size`. */
  raster: (id: string, size: Ir.Size) => join(dataDir, "instances", `${id}.${size}.raster`),
  sourcesFile: join(dataDir, "sources.json")
})

const ALL_SIZES = Object.keys(SIZES) as ReadonlyArray<Ir.Size>

/**
 * The sizes widgetd builds an instance in, its own size first. WidgetKit
 * picks the file for its family (`<id>.<size>.json`). Building all of them
 * costs one render per size (the data loads once); to build fewer (only for
 * instances on some surface), change this.
 */
export const sizesToBuild = (inst: Instance, source: AnySource): ReadonlyArray<Ir.Size> => [
  inst.size,
  ...source.sizes.filter((s: Ir.Size) => s !== inst.size)
]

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
      const dataDir = yield* DataDir
      const p = paths(dataDir)
      const mcp = yield* Effect.serviceOption(McpServers)
      const lastPending = yield* Ref.make("")
      const lastCatalog = yield* Ref.make("")
      const fibers = yield* FiberMap.make<string>()
      /** Instance id → key of what it's running (widget, size, settings). */
      const state = yield* Ref.make(new Map<string, string>())
      const lock = yield* Semaphore.make(1)
      /** The platform loaders run on, captured once: whoever builds this layer chooses it. */
      const platform = yield* Effect.context<Platform.Services>()

      /** Writes `path` only when its content changed (raster pages: hosts re-snapshot on change). */
      const writeIfChanged = (path: string, content: string) =>
        files.read(path).pipe(
          Effect.flatMap((old) => Option.contains(old, content) ? Effect.void : files.writeAtomic(path, content))
        )

      /** The raster pages for one size; removes pages (and PNGs) of nodes that are gone. */
      const writeRasters = Effect.fnUntraced(function*(id: string, widget: Ir.Widget) {
        const dir = p.raster(id, widget.size)
        const targets = rasterTargets(widget.root)
        if (targets.length === 0) return yield* files.remove(dir)
        const keep = new Set(targets.map((t) => t.path))
        for (const name of yield* files.list(dir)) {
          const stem = name.replace(/\.(html|png)$/, "")
          if (!keep.has(stem)) yield* files.remove(join(dir, name))
        }
        for (const t of targets) yield* writeIfChanged(join(dir, `${t.path}.html`), rasterPage(widget, t.node))
      })

      const encode = (widget: Ir.Widget) => JSON.stringify(encodeWidget(widget), null, 2) + "\n"

      const refreshOnce = Effect.fnUntraced(function*(inst: Instance, source: AnySource) {
        const settings = yield* Schema.decodeUnknownEffect(source.config)(mergeSettings(source, inst.settings)).pipe(
          Effect.mapError((cause) => new Adapters.AdapterError({ adapter: source.id, message: "Invalid settings", cause }))
        )
        const data = yield* source.load(settings).pipe(Effect.provideContext(platform))
        const renderIn = (size: Ir.Size) =>
          Effect.try({
            try: () => Source.render(source, data, size),
            catch: (cause) => new Adapters.AdapterError({ adapter: source.id, message: `view failed (${size})`, cause })
          })
        const [own, ...others] = sizesToBuild(inst, source)
        // The instance's own size first: if it fails, the refresh fails and the last good files stay.
        const widget = yield* renderIn(own!)
        yield* writeRasters(inst.id, widget)
        yield* files.writeAtomic(p.sized(inst.id, widget.size), encode(widget))
        yield* files.writeAtomic(p.html(inst.id), webPage(widget))
        yield* files.writeAtomic(p.json(inst.id), encode(widget))
        for (const size of others) {
          yield* renderIn(size).pipe(
            Effect.tap((w) => writeRasters(inst.id, w)),
            Effect.flatMap((w) => files.writeAtomic(p.sized(inst.id, size), encode(w))),
            Effect.catch((e) => Effect.logWarning(`${inst.id}: no ${size} layout`, e))
          )
        }
        yield* Effect.logDebug(`refreshed ${inst.id}`)
      })

      /** Every file widgetd writes for an instance. */
      const removeOutputs = Effect.fnUntraced(function*(id: string) {
        yield* files.remove(p.json(id))
        yield* files.remove(p.html(id))
        for (const size of ALL_SIZES) {
          yield* files.remove(p.sized(id, size))
          yield* files.remove(p.raster(id, size))
        }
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
          // Under the instances lock, and only if nobody created it meanwhile.
          const created = yield* withInstancesLock(dataDir, Effect.gen(function*() {
            if (Option.isSome(yield* files.read(p.instancesFile))) return false
            yield* files.writeAtomic(p.instancesFile, JSON.stringify(defaultInstances, null, 2) + "\n")
            return true
          }))
          if (created) {
            yield* Effect.logInfo(`created ${p.instancesFile} with default instances`)
            return defaultInstances
          }
          const again = yield* files.read(p.instancesFile)
          if (Option.isNone(again)) return defaultInstances
          return yield* Schema.decodeUnknownEffect(InstancesJson)(again.value)
        }
        return yield* Schema.decodeUnknownEffect(InstancesJson)(text.value)
      })

      const reconcile = Effect.gen(function*() {
        const file = yield* readInstances
        const approvals = yield* readApprovals(files, dataDir)
        const runtime: Declarative.Runtime = {
          isApproved: isApprovedIn(approvals),
          mcp: Option.getOrUndefined(Option.map(mcp, (m) => m.call))
        }
        const declarative: Array<{ instance: Instance; saved: SavedWidget }> = []
        const desired = new Map<string, { inst: Instance; source: AnySource; key: string }>()
        for (const inst of file.instances) {
          let source = sources.get(inst.widget)
          /** For declarative widgets: what they run and which of it is approved. */
          let version: unknown = null
          if (!source && !desired.has(inst.id)) {
            const saved = yield* readSaved(files, dataDir, inst.widget)
            if (Option.isSome(saved)) {
              const s = saved.value
              source = Declarative.source({ id: s.id, html: s.html, title: s.widget.title }, runtime)
              const approved = gatedSpecs(s).filter(runtime.isApproved).map(approvalHash).sort()
              version = [Bun.hash(s.html).toString(36), s.widget.title, approved]
              declarative.push({ instance: inst, saved: s })
            }
          }
          if (desired.has(inst.id)) {
            yield* Effect.logWarning(`duplicate instance id ${inst.id}; ignoring the later one`)
          } else if (!source) {
            yield* Effect.logWarning(`instance ${inst.id}: unknown widget "${inst.widget}"`)
          } else if (!source.sizes.includes(inst.size)) {
            yield* Effect.logWarning(`instance ${inst.id}: ${inst.widget} has no ${inst.size} size`)
          } else {
            const key = JSON.stringify([inst.widget, inst.size, inst.settings ?? null, version])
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
            yield* removeOutputs(id)
          }
        }
        for (const [id, { inst, source, key }] of desired) {
          if (current.get(id) === key) continue
          yield* Effect.logInfo(`${current.has(id) ? "restarting" : "starting"} ${id} (${inst.widget}, ${inst.size})`)
          yield* FiberMap.run(fibers, id, runInstance(inst, source))
        }
        yield* Ref.set(state, new Map([...desired].map(([id, d]) => [id, d.key])))

        const pending = JSON.stringify(pendingItems(declarative, approvals))
        if (pending !== (yield* Ref.get(lastPending))) {
          yield* files.writeAtomic(
            pendingPath(dataDir),
            JSON.stringify({ updatedAt: new Date().toISOString(), pending: JSON.parse(pending) }, null, 2) + "\n"
          )
          yield* Ref.set(lastPending, pending)
        }

        const entries = JSON.stringify(yield* catalog(files, dataDir, sources.all))
        if (entries !== (yield* Ref.get(lastCatalog))) {
          yield* files.writeAtomic(
            sourcesPath(dataDir),
            JSON.stringify({ updatedAt: new Date().toISOString(), sources: JSON.parse(entries) }, null, 2) + "\n"
          )
          yield* Ref.set(lastCatalog, entries)
        }
      }).pipe(
        Effect.catch((error) => Effect.logError(`can't apply ${p.instancesFile}; keeping current instances`, error)),
        lock.withPermits(1)
      )

      const running = Ref.get(state).pipe(Effect.map((m) => [...m.keys()].sort()))

      return Daemon.of({ reconcile, running })
    })
  )
}

/**
 * Runs the daemon: reconcile once, then again whenever `instances.json`,
 * `approvals.json` or a saved declarative widget changes.
 */
export const Watcher = Layer.effectDiscard(Effect.gen(function*() {
  const daemon = yield* Daemon
  const files = yield* Files
  const dataDir = yield* DataDir
  yield* Effect.logInfo(`widgetd: data dir ${dataDir}`)
  const approvals = approvalsPath(dataDir).slice(dataDir.length + 1)
  // Watch first, then reconcile: a change made while the first reconcile runs isn't missed.
  yield* Stream.merge(
    files.watch(dataDir, (name) => name === "instances.json" || name === approvals),
    files.watch(libraryDir(dataDir), (name) => name.endsWith(".json"))
  ).pipe(
    Stream.debounce(Duration.millis(150)),
    Stream.runForEach(() => daemon.reconcile),
    Effect.catch((error) => Effect.logError("watching the data dir failed", error)),
    Effect.forkScoped
  )
  yield* daemon.reconcile
}))

/** Everything but the data dir, sources and file system. */
export const layerNoDeps = Watcher.pipe(Layer.provideMerge(Daemon.layerNoDeps))

/** The MCP data provider, for the servers in `<dataDir>/mcp.json`. */
export const mcpServersLayer = Layer.unwrap(Effect.gen(function*() {
  return McpServers.layerAt(yield* DataDir)
}))

/**
 * The production daemon on a given platform. A bundled or compiled host
 * (`bun build --compile`, the widgetd embedded in Omniwidget.app) can't load
 * `Platform.layer`'s lazy imports and passes its own (see main.ts).
 */
export const layerWith = (platform: Layer.Layer<Platform.Services>) =>
  layerNoDeps.pipe(
    Layer.provide(mcpServersLayer),
    Layer.provide([Files.layer, Sources.layer, DataDir.layer, platform])
  )

/** The production daemon, picking its platform at first use. */
export const layer = layerWith(Platform.layer)
