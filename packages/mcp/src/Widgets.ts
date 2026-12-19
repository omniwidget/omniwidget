/**
 * Widgets an agent made over MCP: the HTML it wrote, the IR parsed from it,
 * and a store that keeps them in memory and as one JSON file per widget in
 * the data dir widgetd and the companion app share:
 *
 *   <dataDir>/widgets/<id>.json   (widgetd runs these as declarative sources)
 *
 * The HTML may be a declarative template (`<ow-data>` + `{{…}}`); the stored
 * IR is then the template rendered with its sample data.
 */
import { Config, Context, Effect, FileSystem, Layer, Option, Ref, Schema } from "effect"
import { Declarative, Ir, Svg } from "@omniwidget/core"
import { DataDir as DaemonDataDir, libraryDir } from "@omniwidget/daemon"
import { join } from "node:path"

export class WidgetError extends Schema.TaggedError<WidgetError>()("WidgetError", {
  message: Schema.String
}) {}

/** Lowercase letters, digits and dashes: safe as a file name. */
export const WidgetId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,79}$/)).annotate({
  description: "A widget id returned by create_widget, e.g. \"weather-3fk9qa\""
})

export class StoredWidget extends Schema.Class<StoredWidget>("@omniwidget/mcp/StoredWidget")({
  id: WidgetId,
  /** The HTML dialect source the agent wrote. */
  html: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  widget: Ir.Widget
}) {}

const StoredWidgetJson = Schema.fromJsonString(StoredWidget)
const decodeStored = Schema.decodeUnknownEffect(StoredWidgetJson)
const encodeStored = Schema.encodeEffect(StoredWidgetJson)

/**
 * HTML + overrides → validated widget. Tool arguments win over `<ow-widget>`
 * attributes. Templates render with their `sample` data.
 */
export const build = (
  html: string,
  options: { readonly id: string; readonly title?: string | undefined; readonly size?: Ir.Size | undefined }
): Effect.Effect<Ir.Widget, WidgetError> =>
  Effect.try({
    try: () => {
      const parsed = Declarative.preview(html, options.id)
      return new Ir.Widget({
        ...parsed,
        id: options.id,
        title: options.title ?? parsed.title,
        size: options.size ?? parsed.size
      })
    },
    catch: (cause) =>
      new WidgetError({ message: `The HTML did not produce a valid widget: ${cause instanceof Error ? cause.message : String(cause)}` })
  })

export interface Analysis {
  /** How many nodes of each kind the IR has. */
  readonly nodes: Record<string, number>
  /** Things an author probably wants to fix. */
  readonly warnings: ReadonlyArray<string>
}

/** Counts node kinds and flags markup that won't render natively. */
export const analyze = (widget: Ir.Widget): Analysis => {
  const nodes: Record<string, number> = {}
  const raw: Array<string> = []
  let runs = 0
  const visit = (n: Ir.Node): void => {
    nodes[n._tag] = (nodes[n._tag] ?? 0) + 1
    switch (n._tag) {
      case "Stack":
        return n.children.forEach(visit)
      case "Raster":
        return visit(n.of)
      case "Html":
        raw.push(n.html)
        return
      case "Button":
        if (n.action._tag === "Run") runs++
        return
      case "List":
        runs += n.items.filter((i) => i.action?._tag === "Run").length
        return
    }
  }
  visit(widget.root)
  const warnings: Array<string> = []
  if (widget.root._tag === "Stack" && widget.root.children.length === 0) {
    warnings.push("The widget is empty: nothing in the HTML mapped to a node. Call widget_guide for the supported elements.")
  }
  // One warning per distinct problem, naming the element and what to use instead.
  for (const advice of new Set(raw.map(rawAdvice))) {
    warnings.push(`${advice} Kept as raw HTML: web surfaces draw it, native widgets only show a snapshot (or nothing).`)
  }
  if (runs > 0) warnings.push(`${runs} data-run action(s): hosts ask the user before running commands, and chat previews can't run them.`)
  if (!widget.title) warnings.push("The widget has no title.")
  return { nodes, warnings }
}

/** Why markup stayed raw HTML, and what to write instead. */
export const rawAdvice = (html: string): string => {
  const tag = /^<\s*([a-zA-Z][\w-]*)/.exec(html)?.[1]?.toLowerCase() ?? "?"
  const chart = /^<[^>]*\sdata-chart\s*=\s*["']?([^"'\s>]*)/i.exec(html)?.[1]
  if (chart !== undefined) return `<${tag} data-chart="${chart}">: data-chart must be line, bar or area.`
  switch (tag) {
    case "svg": {
      const r = Svg.fromMarkup(html)
      return r._tag === "Unsupported" ? `<svg>: ${r.reason}.` : "<svg>: could not be read."
    }
    case "canvas":
      return "<canvas>: needs a script, and scripts never run in widgets. Use data-chart for charts, or <svg> with paths and fills for drawings."
    case "script":
      return "<script>: scripts never run in widgets. Use <ow-data> for live data and data-chart for charts."
    case "style":
    case "link":
      return `<${tag}>: CSS is dropped. Use data-tone, data-style and the layout attributes.`
    case "table":
      return "<table>: use <dl> for label/value pairs, or <ul> with data-accessory for rows."
    case "iframe":
    case "video":
    case "audio":
    case "object":
    case "embed":
      return `<${tag}>: embedded content can't be shown natively. Use <img> or a button that opens a link.`
    case "input":
    case "select":
    case "textarea":
    case "form":
    case "label":
      return `<${tag}>: widgets have no form inputs. Use <button> with an action.`
    case "picture":
      return "<picture>: use <img>."
    default:
      return tag.includes("-")
        ? `<${tag}>: unknown custom element. Use the dialect elements (call widget_guide).`
        : `<${tag}>: has no native meaning. Use the dialect elements (call widget_guide); data-chart for charts, <svg> with paths for drawings.`
  }
}

/** Template and `<ow-data>` problems in the HTML. */
export const analyzeTemplate = (html: string): ReadonlyArray<string> => {
  const def = Declarative.define(html)
  const missingSamples = def.specs.filter((s) => s.sample === undefined).map((s) => s.name)
  return [
    ...def.errors.map((e) => `Ignored ${e}`),
    ...def.warnings,
    ...(missingSamples.length > 0
      ? [`No sample for ${missingSamples.join(", ")}: add sample='…' (JSON shaped like the selected data) so previews show something before the data loads.`]
      : [])
  ]
}

export const summarize = (widget: Ir.Widget, analysis: Analysis): string => {
  const kinds = Object.entries(analysis.nodes).map(([k, n]) => `${k}×${n}`).join(", ")
  return [
    `widget "${widget.title}" (id ${widget.id}, ${widget.size}): ${kinds}.`,
    ...analysis.warnings.map((w) => `Warning: ${w}`)
  ].join("\n")
}

const slug = (title: string) =>
  title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "widget"

const randomSuffix = Effect.sync(() => crypto.randomUUID().replace(/-/g, "").slice(0, 6))

export const defaultDataDir = () => DaemonDataDir.defaultPath

/**
 * The data dir shared with widgetd and the companion app: `OMNIWIDGET_DATA_DIR`,
 * else `~/Library/Application Support/omniwidget`. Widgets go in its `widgets/`.
 */
export const DataDir = Config.NonEmptyString("OMNIWIDGET_DATA_DIR").pipe(Config.withDefault(defaultDataDir()))

export class WidgetStore extends Context.Service<WidgetStore, {
  /** The shared data dir (widgets live in its `widgets/`). */
  readonly dataDir: string
  readonly create: (input: { readonly title: string; readonly size?: Ir.Size | undefined; readonly html: string }) => Effect.Effect<StoredWidget, WidgetError>
  readonly update: (input: {
    readonly id: string
    readonly html?: string | undefined
    readonly title?: string | undefined
    readonly size?: Ir.Size | undefined
  }) => Effect.Effect<StoredWidget, WidgetError>
  readonly get: (id: string) => Effect.Effect<StoredWidget, WidgetError>
  readonly list: Effect.Effect<ReadonlyArray<StoredWidget>>
  readonly remove: (id: string) => Effect.Effect<void, WidgetError>
}>()("@omniwidget/mcp/WidgetStore") {
  static readonly layer = Layer.effect(
    WidgetStore,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const root = yield* DataDir
      const dataDir = libraryDir(root)
      const fileOf = (id: string) => join(dataDir, `${id}.json`)
      const ioError = (what: string) => (cause: { readonly message: string }) =>
        new WidgetError({ message: `Could not ${what}: ${cause.message}` })

      yield* fs.makeDirectory(dataDir, { recursive: true }).pipe(Effect.mapError(ioError(`create ${dataDir}`)))

      const legacy = new Set<string>()
      const initial = new Map<string, StoredWidget>()
      // Before the shared data dir, OMNIWIDGET_DATA_DIR named the widgets folder itself: pick those up
      // (they move into widgets/ the next time they're saved; instances.json and friends don't decode).
      for (const name of yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []))) {
        if (!name.endsWith(".json")) continue
        const stored = yield* fs.readFileString(join(root, name)).pipe(Effect.flatMap(decodeStored), Effect.option)
        if (stored._tag === "Some") {
          initial.set(stored.value.id, stored.value)
          legacy.add(stored.value.id)
        }
      }
      const widgets = yield* Ref.make(initial)
      const fileMeta = new Map<string, { readonly id: string; readonly mtimeMs: number; readonly size: bigint }>()

      const syncFromDisk = Effect.fnUntraced(function*() {
        const current = yield* Ref.get(widgets)
        const next = new Map<string, StoredWidget>()
        const nextMeta = new Map<string, { readonly id: string; readonly mtimeMs: number; readonly size: bigint }>()
        for (const name of yield* fs.readDirectory(dataDir).pipe(
          Effect.tapError((e) => Effect.logWarning(`Could not read ${dataDir}: ${e.message}`)),
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
        )) {
          if (!name.endsWith(".json")) continue
          const path = join(dataDir, name)
          const stat = yield* fs.stat(path).pipe(Effect.option)
          if (stat._tag === "None") continue
          const mtimeMs = Option.isSome(stat.value.mtime) ? stat.value.mtime.value.getTime() : -1
          const size = stat.value.size
          const prevMeta = fileMeta.get(name)
          const cached = prevMeta ? current.get(prevMeta.id) : undefined
          if (prevMeta && cached && mtimeMs !== -1 && prevMeta.mtimeMs === mtimeMs && prevMeta.size === size) {
            next.set(cached.id, cached)
            nextMeta.set(name, prevMeta)
            legacy.delete(cached.id)
            continue
          }
          const stored = yield* fs.readFileString(path).pipe(
            Effect.flatMap(decodeStored),
            Effect.tapError((e) => Effect.logWarning(`Skipping ${name}: ${e.message}`)),
            Effect.option
          )
          if (stored._tag === "Some") {
            next.set(stored.value.id, stored.value)
            nextMeta.set(name, { id: stored.value.id, mtimeMs, size })
            legacy.delete(stored.value.id)
          }
        }
        for (const id of legacy) {
          if (!next.has(id)) {
            const kept = current.get(id)
            if (kept) next.set(id, kept)
          }
        }
        fileMeta.clear()
        for (const [k, v] of nextMeta) fileMeta.set(k, v)
        yield* Ref.set(widgets, next)
      })

      yield* syncFromDisk()

      const save = Effect.fnUntraced(function*(stored: StoredWidget) {
        const json = yield* encodeStored(stored).pipe(Effect.mapError(ioError("encode the widget")))
        const tmp = `${fileOf(stored.id)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`
        yield* fs.writeFileString(tmp, json).pipe(Effect.mapError(ioError(`write ${tmp}`)))
        yield* fs.rename(tmp, fileOf(stored.id)).pipe(Effect.mapError(ioError(`write ${fileOf(stored.id)}`)))
        if (legacy.delete(stored.id)) yield* fs.remove(join(root, `${stored.id}.json`), { force: true }).pipe(Effect.ignore)
        const stat = yield* fs.stat(fileOf(stored.id)).pipe(Effect.option)
        if (stat._tag === "Some") {
          const mtimeMs = Option.isSome(stat.value.mtime) ? stat.value.mtime.value.getTime() : -1
          fileMeta.set(`${stored.id}.json`, { id: stored.id, mtimeMs, size: stat.value.size })
        } else {
          fileMeta.delete(`${stored.id}.json`)
        }
        yield* Ref.update(widgets, (m) => new Map(m).set(stored.id, stored))
        return stored
      })

      const get = Effect.fnUntraced(function*(id: string) {
        yield* syncFromDisk()
        const stored = (yield* Ref.get(widgets)).get(id)
        if (stored === undefined) {
          return yield* new WidgetError({ message: `No widget with id "${id}". Call list_widgets to see the ids.` })
        }
        return stored
      })

      const now = Effect.sync(() => new Date().toISOString())

      return WidgetStore.of({
        dataDir: root,
        create: Effect.fnUntraced(function*({ title, size, html }) {
          yield* syncFromDisk()
          const existing = yield* Ref.get(widgets)
          let id = `${slug(title)}-${yield* randomSuffix}`
          while (existing.has(id)) id = `${slug(title)}-${yield* randomSuffix}`
          const widget = yield* build(html, { id, title, size })
          const at = yield* now
          return yield* save(new StoredWidget({ id, html, createdAt: at, updatedAt: at, widget }))
        }),
        update: Effect.fnUntraced(function*({ id, html, title, size }) {
          const prev = yield* get(id)
          const widget = yield* build(html ?? prev.html, {
            id,
            title: title ?? prev.widget.title,
            size: size ?? prev.widget.size
          })
          return yield* save(new StoredWidget({ ...prev, html: html ?? prev.html, updatedAt: yield* now, widget }))
        }),
        get,
        list: syncFromDisk().pipe(
          Effect.andThen(Ref.get(widgets)),
          Effect.map((m) => [...m.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
        ),
        remove: Effect.fnUntraced(function*(id: string) {
          yield* get(id)
          yield* fs.remove(fileOf(id), { force: true }).pipe(Effect.mapError(ioError(`delete ${fileOf(id)}`)))
          fileMeta.delete(`${id}.json`)
          if (legacy.delete(id)) yield* fs.remove(join(root, `${id}.json`), { force: true }).pipe(Effect.ignore)
          yield* Ref.update(widgets, (m) => {
            const next = new Map(m)
            next.delete(id)
            return next
          })
        })
      })
    })
  )
}

// ── data exposure ───────────────────────────────────────────────────────────

/** What agents see instead of a string from a shell or MCP source (unless the user shares data). */
export const REDACTED = "‹redacted›"

/**
 * The same shape with nothing in it: strings become `‹redacted›`, numbers 0;
 * arrays keep their length, objects their keys, booleans and null stay. The
 * template still renders every row and branch, so the agent can debug the
 * layout without seeing the data.
 */
export const redactValue = (value: unknown): unknown =>
  typeof value === "string"
    ? REDACTED
    : typeof value === "number"
    ? 0
    : Array.isArray(value)
    ? value.map(redactValue)
    : value !== null && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v)]))
    : value

/** An error message without what a command or tool printed (stderr, an error result's content). */
export const redactMessage = (message: string): string =>
  message
    .replace(/(exited with -?\d+):[\s\S]*$/, `$1: ${REDACTED}`)
    .replace(/(returned an error):[\s\S]*$/, `$1: ${REDACTED}`)
