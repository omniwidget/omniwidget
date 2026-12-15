/**
 * Input adapter: an A2UI message stream → IR.
 *
 *   Text                  → Text (Markdown heading / h1–h5 → title or headline, caption → caption)
 *   Row / Column          → horizontal / vertical Stack (justify → justify, align → align)
 *   List                  → List when every item is a simple row, else a Stack
 *   Card                  → its child
 *   Image                 → Image (http(s), data: and relative URLs only)
 *   Icon                  → a one-character Text glyph, when the icon has one
 *   Button                → Button: event actions → Prompt, openUrl → OpenUrl
 *   Tabs                  → a number state variable, one SetState button per tab,
 *                           one `when` stack per tab
 *   Modal                 → a boolean state variable: the trigger toggles it, the
 *                           content is a `when` stack
 *   Divider               → nothing
 *   inputs, media, other  → dropped, with a warning
 *
 * Data bindings, templates and catalog functions are resolved at decode time
 * against the surface's data model, so the widget holds concrete values.
 *
 * `partial: true` accepts a stream cut off anywhere: an incomplete last line
 * is closed at its last complete value, components that are referenced but not
 * defined yet are skipped, and nothing is warned about.
 */
import { Effect, Option, Predicate, Schema } from "effect"
import { Adapters, Ir } from "@omniwidget/core"
import * as DataModel from "./DataModel.ts"
import * as Expr from "./Expr.ts"
import * as Json from "./Json.ts"
import * as Protocol from "./Protocol.ts"

type Node = Ir.Node
type StackNode = Extract<Node, { _tag: "Stack" }>
type ListItem = typeof Ir.ListItem.Type

/** An agent event a button sends, with its context resolved. */
export interface A2uiEvent {
  readonly name: string
  readonly context: Readonly<Record<string, unknown>>
  readonly userMessage?: string
  /** The button's label. */
  readonly label: string
}

export interface DecodeOptions {
  readonly partial?: boolean
  /** Which surface to show; default the first one (in creation order) that has a root component. */
  readonly surfaceId?: string
  /** Widget id; default the surface id. */
  readonly id?: string
  /** Widget title; default the first heading text of the surface. */
  readonly title?: string
  /** Default "medium": A2UI surfaces have no size. */
  readonly size?: Ir.Size
  /** Locale for formatNumber, formatCurrency, formatDate and pluralize; default "en-US". */
  readonly locale?: string
  /** Time zone for formatDate; default "UTC". */
  readonly timeZone?: string
  /** The prompt text a button's agent event sends; default `promptText`. */
  readonly prompt?: (event: A2uiEvent) => string
}

/**
 * Default prompt text for an agent event: its `userMessage` if it has one,
 * else the event name followed by its resolved context as JSON.
 */
export const promptText = (event: A2uiEvent): string =>
  event.userMessage !== undefined && event.userMessage !== ""
    ? event.userMessage
    : Object.keys(event.context).length === 0
    ? event.name
    : `${event.name} ${JSON.stringify(event.context)}`

interface Ctx {
  readonly partial: boolean
  readonly warnings: Array<string>
  readonly surface: Protocol.Surface
  readonly env: Expr.Env
  readonly state: Array<Ir.StateVar>
  readonly prompt: (event: A2uiEvent) => string
  nodes: number
}

const MAX_DEPTH = 48
const MAX_NODES = 2000

const warn = (ctx: { readonly partial: boolean; readonly warnings: Array<string> }, message: string) => {
  if (!ctx.partial && !ctx.warnings.includes(message)) ctx.warnings.push(message)
}

// ---------------------------------------------------------------------------
// Text

type TextStyle = NonNullable<Extract<Node, { _tag: "Text" }>["style"]>

const HINT_STYLE: Record<string, TextStyle> = {
  h1: "title",
  h2: "title",
  h3: "headline",
  h4: "headline",
  h5: "headline",
  caption: "caption",
  body: "body"
}

/** Removes the inline Markdown a widget can't draw: emphasis, code, links, escapes. */
export const stripMarkdown = (input: string): string => {
  // Escaped characters are set aside first, so `\*stars\*` stays literal.
  const escaped: Array<string> = []
  const s = input.replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, (_, c: string) => `\uE000${escaped.push(c) - 1}\uE001`)
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, "$1$2")
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\uE000(\d+)\uE001/g, (_, i: string) => escaped[Number(i)] ?? "")
}

/** A Text's IR text and style: a leading Markdown heading wins over the variant. */
const textOf = (raw: string, hint: unknown): { readonly text: string; readonly style: TextStyle } => {
  const heading = /^(#{1,6})[ \t]+(.*)$/s.exec(raw.trimStart())
  const level = heading ? Math.min(5, heading[1]!.length) : undefined
  const style = level !== undefined ? HINT_STYLE[`h${level}`]! : Predicate.isString(hint) ? HINT_STYLE[hint] ?? "body" : "body"
  return { text: stripMarkdown(heading ? heading[2]! : raw).trim(), style }
}

// ---------------------------------------------------------------------------
// Icons: the basic catalog's names that have a plain text glyph

export const ICON_GLYPHS: Readonly<Record<string, string>> = {
  add: "+",
  arrowBack: "←",
  arrowForward: "→",
  calendarToday: "📅",
  call: "✆",
  check: "✓",
  close: "✕",
  delete: "⌫",
  download: "↓",
  edit: "✎",
  error: "⚠",
  event: "📅",
  fastForward: "⏩",
  favorite: "♥",
  favoriteOff: "♡",
  help: "?",
  home: "⌂",
  info: "ℹ",
  locationOn: "📍",
  lock: "🔒",
  lockOpen: "🔓",
  mail: "✉",
  menu: "☰",
  moreHoriz: "⋯",
  moreVert: "⋮",
  pause: "⏸",
  phone: "✆",
  play: "▶",
  print: "⎙",
  refresh: "↻",
  rewind: "⏪",
  search: "⌕",
  send: "➤",
  settings: "⚙",
  share: "⇪",
  skipNext: "⏭",
  skipPrevious: "⏮",
  star: "★",
  starHalf: "⯨",
  starOff: "☆",
  stop: "■",
  upload: "↑",
  warning: "⚠"
}

// ---------------------------------------------------------------------------
// Media URLs: the basic catalog's mandatory checks (http(s) with a host, data:, relative paths)

export const safeMediaUrl = (raw: string): string | undefined => {
  // eslint-disable-next-line no-control-regex
  const url = raw.replace(/^[\s\u0000-\u001f]+|[\s\u0000-\u001f]+$/g, "")
  // Tabs and newlines inside a URL are stripped by browsers, which can turn "ht\ttps:" into a scheme: refuse them.
  if (url === "" || /[\u0000-\u001f]/.test(url)) return undefined
  const probe = url.slice(0, 64).replace(/[\t\n\r]/g, "")
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(probe)
  if (scheme) {
    const s = scheme[1]!.toLowerCase()
    if (s === "data") return url
    if ((s === "http" || s === "https") && /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\\?#\s]+/.test(probe)) return url
    return undefined
  }
  return /^[/\\]{2}/.test(probe) ? undefined : url
}

// ---------------------------------------------------------------------------
// Layout

const stack = (direction: StackNode["direction"], children: ReadonlyArray<Node>, props: Partial<Omit<StackNode, "_tag" | "children" | "direction">> = {}): ReadonlyArray<Node> =>
  children.length === 0 ? [] : children.length === 1 ? children : [{ _tag: "Stack", direction, ...props, children }]

const justifyOf = (v: unknown): StackNode["justify"] | undefined =>
  v === "end" ? "end" : v === "spaceBetween" || v === "spaceAround" || v === "spaceEvenly" ? "between" : undefined

const alignOf = (v: unknown): StackNode["align"] | undefined => (v === "start" || v === "center" || v === "end" ? v : undefined)

const layoutProps = (props: Readonly<Record<string, unknown>>) => {
  const justify = justifyOf(props.justify ?? props.distribution)
  const align = alignOf(props.align ?? props.alignment)
  return { ...(justify ? { justify } : {}), ...(align ? { align } : {}) }
}

/** The text a node shows, for button labels and list rows. */
const labelOf = (nodes: ReadonlyArray<Node>): string =>
  nodes
    .map((n): string => {
      switch (n._tag) {
        case "Text":
          return n.text
        case "Button":
        case "Badge":
          return n.label
        case "Stack":
          return labelOf(n.children)
        default:
          return ""
      }
    })
    .filter((s) => s !== "")
    .join(" ")

/** A list row for a simple item: a text, a button, two stacked texts, optionally after an image. */
const listItem = (n: Node): ListItem | undefined => {
  if (n._tag === "Text") return { title: n.text }
  if (n._tag === "Button") return { title: n.label, action: n.action }
  if (n._tag !== "Stack" || n.when !== undefined) return undefined
  const [a, b, c] = n.children
  if (n.direction === "vertical" && n.children.length === 2 && a?._tag === "Text" && b?._tag === "Text") {
    return { title: a.text, subtitle: b.text }
  }
  if (n.direction === "horizontal" && n.children.length === 2 && a?._tag === "Image" && b !== undefined) {
    const rest = listItem(b)
    return rest && rest.action === undefined && rest.icon === undefined ? { ...rest, icon: a.src } : undefined
  }
  if (n.direction === "horizontal" && n.justify === "between" && n.children.length === 2 && a?._tag === "Text" && b?._tag === "Text" && c === undefined) {
    return { title: a.text, accessory: b.text }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// State variables (Tabs, Modal)

/** A stack drawn only while `name` equals `equals`; a lone child stack takes the condition itself. */
const whenStack = (name: string, equals: Ir.StateValue, children: ReadonlyArray<Node>): Node => {
  const only = children.length === 1 ? children[0] : undefined
  return only?._tag === "Stack" && only.when === undefined
    ? { ...only, when: { name, equals } }
    : { _tag: "Stack", direction: "vertical", when: { name, equals }, children }
}

const stateName = (ctx: Ctx, prefix: string, id: string): string => {
  const base = `${prefix}_${id.replace(/[^A-Za-z0-9_]/g, "_")}`.slice(0, 36)
  const taken = new Set(ctx.state.map((v) => v.name))
  let name = base
  for (let k = 2; taken.has(name); k++) name = `${base}_${k}`
  return name
}

// ---------------------------------------------------------------------------
// Components

interface Visit {
  readonly scope: Expr.Scope
  /** Ids of the components above this one, to break reference cycles. */
  readonly path: ReadonlyArray<string>
}

const decodeAs = <S extends Schema.Top>(schema: S) => Schema.decodeUnknownOption(schema as any) as (u: unknown) => Option.Option<S["Type"]>
const Template = decodeAs(Schema.Struct({ componentId: Schema.String, path: Schema.String }))
const TemplateV08 = decodeAs(Schema.Struct({
  template: Schema.Struct({ componentId: Schema.String, dataBinding: Schema.String })
}))
const ExplicitV08 = decodeAs(Schema.Struct({ explicitList: Schema.Array(Schema.String) }))
const IdList = decodeAs(Schema.Array(Schema.String))
const TabItem = decodeAs(Schema.Struct({ title: Schema.Unknown, child: Schema.String }))
const EventAction = decodeAs(Schema.Struct({
  event: Schema.Struct({
    name: Schema.String,
    userMessage: Schema.optionalKey(Schema.Unknown),
    context: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
  })
}))
const ActionV08 = decodeAs(Schema.Struct({
  name: Schema.String,
  context: Schema.optionalKey(Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Unknown })))
}))
const FunctionAction = decodeAs(Schema.Struct({ functionCall: Schema.Record(Schema.String, Schema.Unknown) }))

/** Each child of a container, rendered: a static id list, or a template over a data-model list. */
const childrenOf = (ctx: Ctx, raw: unknown, v: Visit): Array<ReadonlyArray<Node>> => {
  const ids = IdList(raw)
  if (Option.isSome(ids)) return ids.value.map((id) => render(ctx, id, v))
  const explicit = ExplicitV08(raw)
  if (Option.isSome(explicit)) return explicit.value.explicitList.map((id) => render(ctx, id, v))
  const t = Template(raw)
  const t08 = TemplateV08(raw)
  const template = Option.isSome(t)
    ? t.value
    : Option.isSome(t08)
    ? { componentId: t08.value.template.componentId, path: t08.value.template.dataBinding }
    : undefined
  if (template === undefined) {
    if (raw !== undefined) warn(ctx, `Component "${v.path.at(-1)}" has malformed children`)
    return []
  }
  const base = DataModel.resolvePath(v.scope.base, template.path)
  const list = DataModel.get(ctx.env.data, base)
  const keys = Array.isArray(list) ? list.map((_, i) => String(i)) : Predicate.isObject(list) ? Object.keys(list) : []
  return keys.map((key, index) => render(ctx, template.componentId, { ...v, scope: { base: [...base, key], index } }))
}

/** A Button: the label of its child, and its action in IR terms. */
const button = (ctx: Ctx, c: Protocol.Component, v: Visit): ReadonlyArray<Node> => {
  const p = c.props
  const label = Predicate.isString(p.child) ? labelOf(render(ctx, p.child, v)) : ""
  const ev = EventAction(p.action)
  const ev08 = ctx.surface.dialect === "0.8" ? ActionV08(p.action) : Option.none()
  const fn = FunctionAction(p.action)
  let action: Ir.Action | undefined
  let name = ""
  if (Option.isSome(ev) || Option.isSome(ev08)) {
    const context: Record<string, unknown> = {}
    let userMessage: string | undefined
    if (Option.isSome(ev)) {
      name = ev.value.event.name
      for (const [k, x] of Object.entries(ev.value.event.context ?? {})) context[k] = Expr.resolve(ctx.env, v.scope, x)
      if (ev.value.event.userMessage !== undefined) userMessage = Expr.text(ctx.env, v.scope, ev.value.event.userMessage)
    } else if (Option.isSome(ev08)) {
      name = ev08.value.name
      for (const { key, value } of ev08.value.context ?? []) context[key] = Expr.resolve(ctx.env, v.scope, value)
    }
    const event: A2uiEvent = { name, context, label: label || name, ...(userMessage === undefined ? {} : { userMessage }) }
    action = { _tag: "Prompt", text: ctx.prompt(event) }
  } else if (Option.isSome(fn)) {
    const call = fn.value.functionCall
    const fname = call[ctx.surface.dialect === "1.0" ? "@call" : "call"]
    const args = Predicate.isObject(call.args) ? call.args : {}
    if (fname === "openUrl") {
      const url = Expr.text(ctx.env, v.scope, args.url)
      if (url !== "") action = { _tag: "OpenUrl", url }
      name = url
    } else {
      warn(ctx, `Dropped button "${c.id}": its function ${String(fname)} runs on the renderer, which the IR can't express`)
      return []
    }
  }
  if (action === undefined) {
    warn(ctx, `Dropped button "${c.id}": it has no action the IR can express`)
    return []
  }
  return [{ _tag: "Button", label: label || name || "Button", action }]
}

const INPUTS = new Set(["TextField", "CheckBox", "ChoicePicker", "MultipleChoice", "Slider", "DateTimeInput"])

const component = (ctx: Ctx, c: Protocol.Component, v: Visit): ReadonlyArray<Node> => {
  const p = c.props
  const { env } = ctx
  switch (c.type) {
    case "Text": {
      const raw = Expr.text(env, v.scope, p.text)
      const t = textOf(raw, p.variant ?? p.usageHint)
      return t.text === "" ? [] : [{ _tag: "Text", text: t.text, style: t.style }]
    }
    case "Row":
    case "Column": {
      const children = childrenOf(ctx, p.children, v).flat()
      return stack(c.type === "Row" ? "horizontal" : "vertical", children, layoutProps(p))
    }
    case "List": {
      const items = childrenOf(ctx, p.children, v)
      const direction = p.direction === "horizontal" ? "horizontal" : "vertical"
      if (direction === "vertical" && items.length > 0 && items.every((i) => i.length === 1)) {
        const rows = items.map((i) => listItem(i[0]!))
        if (rows.every((r) => r !== undefined)) return [{ _tag: "List", items: rows }]
      }
      return stack(direction, items.flat(), layoutProps(p))
    }
    case "Card":
      return Predicate.isString(p.child) ? render(ctx, p.child, v) : []
    case "Image": {
      const raw = Expr.text(env, v.scope, p.url)
      if (raw === "") return []
      const src = safeMediaUrl(raw)
      if (src === undefined) {
        warn(ctx, `Dropped image "${c.id}": its URL scheme is not allowed`)
        return []
      }
      const accessibility = p["@accessibility"] ?? p.accessibility
      const alt = Expr.text(env, v.scope, p.description ?? p.altText ?? (Predicate.isObject(accessibility) ? accessibility.label : undefined))
      return [{ _tag: "Image", src, ...(alt ? { alt } : {}) }]
    }
    case "Icon": {
      const name = Expr.resolve(env, v.scope, p.name)
      const glyph = Predicate.isString(name) ? ICON_GLYPHS[name] : undefined
      if (glyph === undefined) {
        if (!(name === undefined && ctx.partial)) {
          warn(ctx, `Dropped icon "${c.id}" (${Predicate.isString(name) ? name : "custom SVG path"}): it has no text glyph`)
        }
        return []
      }
      return [{ _tag: "Text", text: glyph, style: "body" }]
    }
    case "Divider":
      return []
    case "Button":
      return button(ctx, c, v)
    case "Tabs": {
      const raw = Array.isArray(p.tabs) ? p.tabs : Array.isArray(p.tabItems) ? p.tabItems : []
      const tabs = raw.flatMap((t) => {
        const item = TabItem(t)
        return Option.isSome(item) ? [item.value] : []
      }).slice(0, Ir.MAX_STATE_VALUES)
      if (raw.length > Ir.MAX_STATE_VALUES) warn(ctx, `Tabs "${c.id}": only the first ${Ir.MAX_STATE_VALUES} tabs are kept`)
      if (tabs.length === 0) return []
      const name = stateName(ctx, "tab", c.id)
      ctx.state.push({ name, type: "number", default: 0, min: 0, max: tabs.length - 1 })
      const titles = tabs.map((t, i) => stripMarkdown(Expr.text(env, v.scope, t.title)) || `Tab ${i + 1}`)
      return [{
        _tag: "Stack",
        direction: "vertical",
        children: [
          {
            _tag: "Stack",
            direction: "horizontal",
            children: titles.map((label, i): Node => ({ _tag: "Button", label, action: { _tag: "SetState", name, op: "set", value: i } }))
          },
          ...tabs.map((t, i) => whenStack(name, i, render(ctx, t.child, v)))
        ]
      }]
    }
    case "Modal": {
      const trigger = p.trigger ?? p.entryPointChild
      const content = p.content ?? p.contentChild
      if (!Predicate.isString(trigger) || !Predicate.isString(content)) return []
      const name = stateName(ctx, "modal", c.id)
      ctx.state.push({ name, type: "boolean", default: false })
      const t = ctx.surface.components.get(trigger)
      const label = t?.type === "Button" && Predicate.isString(t.props.child)
        ? labelOf(render(ctx, t.props.child, { ...v, path: [...v.path, trigger] }))
        : labelOf(render(ctx, trigger, v))
      return [
        { _tag: "Button", label: label || "Open", action: { _tag: "SetState", name, op: "toggle" } },
        whenStack(name, true, render(ctx, content, v))
      ]
    }
    default:
      if (INPUTS.has(c.type)) warn(ctx, `Dropped input ${c.type} "${c.id}": the IR has no input nodes`)
      else if (c.type === "Video" || c.type === "AudioPlayer") warn(ctx, `Dropped ${c.type} "${c.id}": the IR has no media players`)
      else warn(ctx, `Dropped unknown component ${c.type} "${c.id}"`)
      return []
  }
}

const render = (ctx: Ctx, id: string, v: Visit): ReadonlyArray<Node> => {
  const parent = v.path.at(-1)
  const c = ctx.surface.components.get(id)
  if (c === undefined) {
    warn(ctx, parent === undefined ? `Component "${id}" is not defined` : `Component "${id}" (a child of "${parent}") is not defined`)
    return []
  }
  if (v.path.includes(id)) {
    warn(ctx, `Component "${id}" contains itself; the cycle is cut`)
    return []
  }
  if (v.path.length >= MAX_DEPTH) {
    warn(ctx, `Component "${id}" is nested more than ${MAX_DEPTH} levels deep; it is cut`)
    return []
  }
  if (++ctx.nodes > MAX_NODES) {
    warn(ctx, `The surface has more than ${MAX_NODES} components after expanding templates; the rest are cut`)
    return []
  }
  return component(ctx, c, { ...v, path: [...v.path, id] })
}

// ---------------------------------------------------------------------------
// Stream → widget

export interface Decoded {
  readonly widget: Ir.Widget
  readonly warnings: ReadonlyArray<string>
  /** The surface the widget shows, if any. */
  readonly surfaceId: string | undefined
}

const firstHeading = (n: Node): string | undefined => {
  if (n._tag === "Text") return n.style === "title" || n.style === "headline" || n.style === "display" ? n.text : undefined
  if (n._tag === "Stack") {
    for (const c of n.children) {
      const h = firstHeading(c)
      if (h !== undefined) return h
    }
  }
  return undefined
}

/** A2UI messages (an array, a `{ messages }` wrapper, one message, or JSON/JSONL text) → widget plus warnings. */
export const read = (source: unknown, options: DecodeOptions = {}): Decoded | Adapters.AdapterError => {
  const partial = options.partial === true
  const fail = (message: string, cause?: unknown) =>
    new Adapters.AdapterError({ adapter: "a2ui", message, ...(cause === undefined ? {} : { cause }) })
  const raws = Json.messages(source, partial)
  if (Predicate.isString(raws)) return fail(raws)
  const log = { partial, warnings: [] as Array<string> }
  const stream = Protocol.apply(raws, (m) => warn(log, m))

  const surfaces = [...stream.surfaces.values()]
  const hasRoot = (s: Protocol.Surface) => s.components.has(s.root)
  const surface = options.surfaceId !== undefined
    ? stream.surfaces.get(options.surfaceId)
    : surfaces.find(hasRoot) ?? (partial ? surfaces[0] : undefined)
  const empty = (): Decoded => ({
    widget: new Ir.Widget({
      id: options.id || surface?.id || options.surfaceId || "a2ui",
      title: options.title ?? "",
      size: options.size ?? "medium",
      root: { _tag: "Stack", direction: "vertical", children: [] }
    }),
    warnings: log.warnings,
    surfaceId: surface?.id
  })
  if (surface === undefined || !hasRoot(surface)) {
    if (partial) return empty()
    if (options.surfaceId !== undefined) {
      return fail(
        stream.deleted.has(options.surfaceId)
          ? `Surface "${options.surfaceId}" was deleted by the stream`
          : surface === undefined
          ? `No surface "${options.surfaceId}" in the stream`
          : `Surface "${options.surfaceId}" has no root component "${surface.root}"`
      )
    }
    return fail(
      surfaces.length === 0 && stream.deleted.size > 0
        ? "Every surface in the stream was deleted"
        : "No surface in the stream has a root component"
    )
  }

  const ctx: Ctx = {
    partial,
    warnings: log.warnings,
    surface,
    env: {
      data: surface.data,
      dialect: surface.dialect,
      locale: options.locale ?? "en-US",
      timeZone: options.timeZone ?? "UTC",
      warn: (m) => warn(log, m)
    },
    state: [],
    prompt: options.prompt ?? promptText,
    nodes: 0
  }
  const nodes = render(ctx, surface.root, { scope: Expr.ROOT, path: [] })
  const root: Node = nodes.length === 1 ? nodes[0]! : { _tag: "Stack", direction: "vertical", children: [...nodes] }
  try {
    const widget = new Ir.Widget({
      id: options.id || surface.id || "a2ui",
      title: options.title ?? firstHeading(root) ?? "",
      size: options.size ?? "medium",
      ...(ctx.state.length > 0 ? { state: ctx.state } : {}),
      root
    })
    return { widget, warnings: log.warnings, surfaceId: surface.id }
  } catch (cause) {
    return fail("The surface decoded into an invalid widget", cause)
  }
}

export const decode = Effect.fnUntraced(function*(source: unknown, options: DecodeOptions = {}) {
  const result = read(source, options)
  if (Predicate.isTagged(result, "AdapterError")) return yield* result
  for (const w of result.warnings) yield* Effect.logWarning(`a2ui: ${w}`)
  return result.widget
})

export const A2uiInput: Adapters.InputAdapter = {
  name: "a2ui",
  decode: (source, options) => decode(source, options?.partial === undefined ? {} : { partial: options.partial })
}
