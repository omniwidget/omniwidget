/**
 * The declarative widget engine for JavaScriptCore (Omniwidget for iOS).
 *
 * Bundled by `apps/ios/engine/build.ts` into one classic script that installs
 * `globalThis.omniwidget`. The iOS app evaluates it in a `JSContext` after
 * installing the native bridge described in `./polyfills.ts` (URLSession-backed
 * fetch, timers), and calls:
 *
 *   omniwidget.inspect(html)                   → JSON: title, size, refresh, sources, errors, warnings
 *   omniwidget.preview(html, id, size?)        → IR JSON rendered with the `sample` data
 *   omniwidget.build(html, id, sizes, done)    → done(error, resultJson): loads once, renders
 *                                                each size ("small,medium,large"; empty = the widget's own)
 *
 * Only `http` sources run on the phone: `shell` and `mcp` need a Mac (a
 * process, an MCP client and the user's approval). They are reported as
 * unavailable, their names stay empty in the template, and a widget made only
 * of such sources shows an "Unavailable on iPhone" view.
 */
import "./polyfills.ts"
import { Effect, Schema, Tracer } from "effect"
import * as Declarative from "../Declarative.ts"
import { parse } from "../HtmlDialect.ts"
import { type Size, Widget } from "../Ir.ts"
import * as Platform from "../Platform.ts"
import * as Source from "../Source.ts"

export const VERSION = 1

const decodeSize = Schema.decodeUnknownOption(Widget.fields.size)
const encodeWidget = Schema.encodeSync(Widget)

const sizeOr = (size: unknown, fallback: Size): Size => {
  const o = decodeSize(size)
  return o._tag === "Some" ? o.value : fallback
}

const isAvailable = (spec: Declarative.DataSpec): spec is Declarative.HttpSpec => spec.source === "http"

export interface SourceInfo {
  readonly name: string
  readonly source: Declarative.DataSpec["source"]
  readonly summary: string
  /** Only `http` sources run on iOS. */
  readonly available: boolean
}

export interface Inspection {
  readonly title: string
  readonly size: Size
  readonly refresh: number | undefined
  readonly sources: ReadonlyArray<SourceInfo>
  readonly errors: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}

export const inspect = (html: string): Inspection => {
  const def = Declarative.define(html)
  return {
    title: def.title,
    size: def.size,
    refresh: def.refresh ?? (def.specs.length > 0 ? Declarative.DEFAULT_REFRESH : undefined),
    sources: def.specs.map((s) => ({ name: s.name, source: s.source, summary: Declarative.describe(s), available: isAvailable(s) })),
    errors: def.errors,
    warnings: def.warnings
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** What a widget whose every source needs a Mac shows on the phone. */
export const unavailableView = (title: string, specs: ReadonlyArray<Declarative.DataSpec>): string =>
  `<ow-widget title="${esc(title)}">
  <div data-gap="6">
    <h3>${esc(title || "Widget")}</h3>
    <div data-direction="horizontal"><mark data-tone="warning">Unavailable on iPhone</mark></div>
    <ul>${specs.map((s) => `<li>${esc(Declarative.describe(s))}</li>`).join("")}</ul>
    <small data-tone="muted">Shell and MCP sources run only in widgetd on a Mac. Sync it from your Mac instead.</small>
  </div>
</ow-widget>`

export interface BuildResult {
  /** Size → the encoded `Ir.Widget` for that size. */
  readonly widgets: Readonly<Partial<Record<Size, unknown>>>
  /** Source name → ok | error | unavailable, with a message for failures. */
  readonly status: Readonly<Record<string, { readonly state: string; readonly message?: string }>>
  readonly title: string
  readonly refresh: number | undefined
}

const parseSizes = (sizes: ReadonlyArray<string> | string | undefined, fallback: Size): ReadonlyArray<Size> => {
  const list = (typeof sizes === "string" ? sizes.split(",") : sizes ?? [])
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => sizeOr(s, fallback))
  return list.length === 0 ? [fallback] : [...new Set(list)]
}

/**
 * Loads the widget's http sources once and renders it in each size: the IR the
 * widgets on the phone draw (one per WidgetKit family).
 */
export const build = Effect.fnUntraced(function*(html: string, id: string, sizes?: ReadonlyArray<string> | string) {
  const source = Declarative.source({ id, html }, Declarative.httpOnly)
  const def = source.definition
  const targets = parseSizes(sizes, def.size)
  const available = def.specs.filter(isAvailable)
  const unavailable = def.specs.filter((s) => !isAvailable(s))
  const unavailableStatus = Object.fromEntries(
    unavailable.map((s) => [s.name, { state: "unavailable", message: `${s.source} sources need a Mac` }])
  )
  const renderAll = (render: (size: Size) => Widget) => Object.fromEntries(targets.map((size) => [size, encodeWidget(render(size))]))
  if (available.length === 0 && unavailable.length > 0) {
    const parsed = parse(unavailableView(source.title, unavailable), id)
    return {
      widgets: renderAll((size) => new Widget({ ...parsed, id, title: parsed.title || source.title, size })),
      status: unavailableStatus,
      title: source.title,
      refresh: source.refresh
    } satisfies BuildResult
  }
  const loaded = yield* Declarative.load(available, Declarative.httpOnly)
  const data: Declarative.Loaded = {
    ...loaded,
    // To templates an unavailable source is a failed one ({{$status.name}} = "error").
    status: {
      ...loaded.status,
      ...Object.fromEntries(unavailable.map((s) => [s.name, { state: "error" as const, message: "unavailable on iOS" }]))
    }
  }
  return {
    widgets: renderAll((size) => Source.render(source, data, size)),
    status: { ...loaded.status, ...unavailableStatus },
    title: source.title,
    refresh: source.refresh
  } satisfies BuildResult
}, Effect.provide(Platform.browser), Effect.provideService(Tracer.DisablePropagation, true))

/** The widget with its `sample` data, without loading anything. */
export const preview = (html: string, id: string, size?: string): unknown => {
  const w = Declarative.preview(html, id)
  return encodeWidget(new Widget({ ...w, id, size: sizeOr(size, w.size) }))
}

const message = (e: unknown) =>
  e !== null && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e)

const api = {
  version: VERSION,
  inspect: (html: string): string => JSON.stringify(inspect(html)),
  preview: (html: string, id: string, size?: string): string => JSON.stringify(preview(html, id, size)),
  build: (html: string, id: string, sizes: string | undefined, done: (error: string | null, result: string | null) => void): void => {
    Effect.runPromise(build(html, id, sizes ?? undefined)).then(
      (result) => done(null, JSON.stringify(result)),
      (error) => done(message(error), null)
    )
  }
}

;(globalThis as any).omniwidget = api
