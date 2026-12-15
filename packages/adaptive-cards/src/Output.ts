/**
 * Output adapter: IR → Adaptive Card JSON (schema 1.5 by default, 1.6 on request).
 *
 *   Stack vertical    → Container (the root stack becomes the card body)
 *   Stack horizontal  → ColumnSet, one Column per child; `justify` → column widths
 *   Text              → TextBlock (style → size/weight/fontType, tone → color/isSubtle)
 *   Stat (adjacent)   → one FactSet
 *   Button (adjacent) → one ActionSet (OpenUrl → Action.OpenUrl, Prompt → Action.Submit
 *                       or Action.Execute, Run → dropped)
 *   Image             → Image
 *   List              → Container of ColumnSets (title | subtitle | accessory)
 *   Badge             → bold small TextBlock (or Teams `Badge` with that fallback)
 *   Gauge, Range      → ColumnSet of weighted columns painted with stretched
 *                       solid PNGs (or container styles); Teams: `ProgressBar`
 *   Chart             → ColumnSet of bottom-aligned bars (or Teams `Chart.*`)
 *   Raster (Html…)    → Image of a host-supplied snapshot, else its text
 *   State (`when`, paged lists, SetState) → elements with ids and `isVisible`,
 *                       switched by Action.ToggleVisibility; or Action.Execute
 *                       verbs for hosts that re-render (option `state`)
 *
 * Composite approximations carry an `id` starting with `ow-<kind>-` so the
 * input adapter can read them back. See docs/adaptive-cards.md.
 */
import { Effect } from "effect"
import { type Adapters, Fidelity, type Ir, State } from "@omniwidget/core"
import { type AdaptiveCard, type Element, SCHEMA_URL, SPACING_POINTS, type Spacing, type Version } from "./Card.ts"
import { type Rgba, solid } from "./Png.ts"

export interface Options {
  /** Card schema version. Default "1.5". 1.6 changes nothing this mapping uses. */
  readonly version?: Version
  /**
   * Use Teams-only elements (`Chart.Line`, `Chart.VerticalBar`, `ProgressBar`,
   * `Badge`), each with the standard approximation as its `fallback`. Default false.
   */
  readonly teams?: boolean
  /**
   * How Prompt buttons are sent: "submit" → Action.Submit (Teams/Outlook bots),
   * "execute" → Action.Execute with verb "omniwidget.prompt" (Windows widgets,
   * PWA widgets, Universal Actions). Default "submit".
   */
  readonly prompt?: "submit" | "execute"
  /**
   * "approximate" (default) draws Gauge, Range and Chart with ColumnSet bars;
   * "raster" leaves them out of `capabilities` so they arrive as `Raster`.
   */
  readonly graphics?: "approximate" | "raster"
  /**
   * How bars (Gauge, Range, Chart) are painted: "images" (default) stretches
   * 1×1 data: URI PNGs, which gives thin bars and real heights; "styles" uses
   * container styles only (no images; the host theme picks the colours, but
   * hosts pad styled columns, so bars are thick and chart heights flatten).
   */
  readonly bars?: "images" | "styles"
  /**
   * Nominal content width in px that image bars are proportioned for; they
   * scale evenly with the real width. Default: the widget size's width less
   * 16px padding on each side (small 138, medium/large 332, wide 508).
   */
  readonly width?: number
  /** URL (https: or data:) of a snapshot of a Raster node; without one the node falls back to its text. */
  readonly snapshot?: (node: Ir.Node) => string | undefined
  /**
   * Widget-local state. "toggle" (default): every branch is in the card, with
   * ids and `isVisible`, and state buttons are `Action.ToggleVisibility`, so
   * paging and tabs work in any host with no round trip. "execute": the card
   * shows `values` only, and state buttons are `Action.Execute` with verb
   * `omniwidget.setState`; the host applies them (`State.apply`) and sends a
   * new card. "static": the defaults, without state buttons.
   */
  readonly state?: "toggle" | "execute" | "static"
  /** State values to draw (default: the widget's defaults). */
  readonly values?: State.Values
}

export const PROMPT_VERB = "omniwidget.prompt"
export const STATE_VERB = "omniwidget.setState"

const BASE: ReadonlyArray<Ir.NodeTag> = ["Stack", "Text", "Stat", "List", "Image", "Badge", "Button", "Raster"]
const GRAPHICS: ReadonlyArray<Ir.NodeTag> = ["Gauge", "Range", "Chart"]

/** What the card can draw natively. `Html` never: it is lowered to `Raster`. */
export const capabilities = (options: Options = {}): Fidelity.Capabilities => ({
  nodes: new Set([...BASE, ...(options.graphics === "raster" ? [] : GRAPHICS)])
})

// ---------------------------------------------------------------------------
// Binding: plain values for a card, `${key}` expressions for a template.

export interface Binder {
  readonly bind: <A extends string | number>(value: A, key: string) => A | string
}
export const plain: Binder = { bind: (value) => value }

/** Collects every bound value into `data` and returns `${key}` expressions. */
export const collecting = (): Binder & { readonly data: Record<string, string | number> } => {
  const data: Record<string, string | number> = {}
  const counts = new Map<string, number>()
  return {
    data,
    bind: (value, key) => {
      const n = counts.get(key) ?? 0
      counts.set(key, n + 1)
      data[`${key}${n}`] = value
      return `\${${key}${n}}`
    }
  }
}

/** Content width (px) of each widget size: the web renderer's sizes less 16px padding per side. */
export const NOMINAL_WIDTH: Record<Ir.Size, number> = { small: 138, medium: 332, large: 332, wide: 508 }

interface Ctx {
  readonly options: Options
  /** Nominal content width for image bars. */
  readonly width: number
  readonly binder: Binder
  readonly ids: Map<string, number>
  /** Alignment inherited from the nearest stack with `align`. */
  readonly halign: "center" | "right" | undefined
  /** Pre-rendered state (option `state: "toggle"`), when the widget has any. */
  readonly state: StateCtx | undefined
  /** The widget's state variables (for `execute` mode). */
  readonly vars: ReadonlyArray<Ir.StateVar> | undefined
}

interface StateCtx {
  readonly vars: ReadonlyArray<Ir.StateVar>
  readonly values: State.Values
  /** Ids of the elements shown for each `name=value`. */
  readonly shown: Map<string, Array<string>>
}

const stateKey = (name: string, value: State.Value) => `${name}=${JSON.stringify(value)}`

/**
 * Wraps an element so it shows only while `name == value`: a Container with
 * an id, hidden unless that holds for the initial values. `undefined` when it
 * can never hold.
 */
const onlyIf = (ctx: Ctx, name: string, value: State.Value, elements: ReadonlyArray<Element>): Element | undefined => {
  const s = ctx.state
  const v = s?.vars.find((x) => x.name === name)
  if (s === undefined || v === undefined || !State.domain(v).includes(value)) return undefined
  const id = nextId(ctx, "state")
  const key = stateKey(name, value)
  s.shown.set(key, [...(s.shown.get(key) ?? []), id])
  const [head, ...tail] = elements
  const { spacing, ...first } = (head ?? {}) as Element
  return {
    type: "Container",
    id,
    items: head ? [first as Element, ...tail] : [],
    ...(spacing === undefined ? {} : { spacing }),
    ...(s.values[name] === value ? {} : { isVisible: false })
  }
}

/** Placeholder for the targets of a ToggleVisibility, filled in once every element is known. */
const TARGETS = "__omniwidgetTargets"

/** Replaces target placeholders: show the elements for the new value, hide those for every other. */
const fillTargets = (value: unknown, s: StateCtx): unknown => {
  if (Array.isArray(value)) return value.map((v) => fillTargets(v, s))
  if (value === null || typeof value !== "object") return value
  const o = value as Record<string, unknown>
  const t = o.targetElements as Record<string, unknown> | undefined
  if (o.type === "Action.ToggleVisibility" && t && TARGETS in t) {
    const { name, to } = t[TARGETS] as { name: string; to: State.Value }
    const v = s.vars.find((x) => x.name === name)
    const targets = (v ? State.domain(v) : []).flatMap((d) =>
      (s.shown.get(stateKey(name, d)) ?? []).map((elementId) => ({ elementId, isVisible: d === to }))
    )
    return { ...o, targetElements: targets }
  }
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fillTargets(v, s)]))
}

const nextId = (ctx: Ctx, kind: string) => {
  const n = ctx.ids.get(kind) ?? 0
  ctx.ids.set(kind, n + 1)
  return `ow-${kind}-${n}`
}
const bind = <A extends string | number>(ctx: Ctx, value: A, key: string) => ctx.binder.bind(value, key)

// ---------------------------------------------------------------------------
// Small mappings

/** Nearest named spacing for a gap in points; ties go to the smaller one. */
export const spacingFor = (gap: number | undefined): Spacing | undefined => {
  if (gap === undefined) return undefined
  const named: ReadonlyArray<Spacing> = ["none", "small", "default", "medium", "large", "extraLarge"]
  let best: Spacing = "none"
  for (const s of named) {
    if (Math.abs(SPACING_POINTS[s] - gap) < Math.abs(SPACING_POINTS[best] - gap)) best = s
  }
  return best === "default" ? undefined : best
}

const TONE_COLOR: Record<Ir.Tone, Record<string, unknown>> = {
  default: {},
  muted: { isSubtle: true },
  accent: { color: "accent" },
  success: { color: "good" },
  warning: { color: "warning" },
  danger: { color: "attention" }
}
/** Container styles: the only way to paint an area in standard Adaptive Cards. */
const TONE_STYLE: Record<Ir.Tone, string> = {
  default: "accent",
  muted: "emphasis",
  accent: "accent",
  success: "good",
  warning: "warning",
  danger: "attention"
}
/** Range track / low span / high span, as container styles. */
export const RANGE_STYLES = ["emphasis", "accent", "good"] as const
export const RANGE_ROLES = ["track", "low", "high"] as const

/**
 * Colours for image bars: the web renderer's tone colours, and greys with
 * alpha for tracks so they read on light and dark host themes alike.
 */
const TONE_RGBA: Record<Ir.Tone, Rgba> = {
  default: [10, 100, 214, 255],
  muted: [128, 128, 128, 160],
  accent: [10, 100, 214, 255],
  success: [31, 138, 59, 255],
  warning: [178, 106, 0, 255],
  danger: [196, 48, 43, 255]
}
const ROLE_RGBA = {
  track: [128, 128, 128, 64],
  low: [128, 128, 128, 140],
  high: TONE_RGBA.accent,
  rest: [128, 128, 128, 64]
} as const

type TextStyle = NonNullable<Extract<Ir.Node, { _tag: "Text" }>["style"]>
/**
 * Follows the Windows widgets type ramp (Caption = Small, Body = Default,
 * Body Strong = Default/Bolder, Subtitle = Large/Bolder, Title = ExtraLarge/Bolder).
 */
const TEXT_STYLE: Record<TextStyle, Record<string, unknown>> = {
  display: { size: "extraLarge", weight: "bolder" },
  title: { size: "large", weight: "bolder", style: "heading" },
  headline: { weight: "bolder" },
  body: {},
  caption: { size: "small" },
  mono: { fontType: "monospace" }
}

/**
 * TextBlock text is a Markdown subset; escape what would turn into emphasis,
 * links or list items so text shows as written.
 */
export const escapeMarkdown = (s: string) => {
  // Only when the text would actually be formatted: renderers without a
  // Markdown processor (the JS SDK without markdown-it) show backslashes as-is.
  const formats = /([*_]).*\S\1|\[[^\]]*\]\(|`|~~/.test(s)
  return (formats ? s.replace(/([\\*_[\]`~])/g, "\\$1") : s)
    .replace(/^(\s*)([-+*]|#{1,6})(\s)/, "$1\\$2$3")
    .replace(/^(\s*)(\d+)\.(\s)/, "$1$2\\.$3")
}

const halign = (ctx: Ctx) => (ctx.halign ? { horizontalAlignment: ctx.halign } : {})

const textBlock = (ctx: Ctx, text: string, props: Record<string, unknown>, key = "text"): Element => ({
  type: "TextBlock",
  text: bind(ctx, escapeMarkdown(text), key),
  ...props,
  ...halign(ctx)
})

/** Plain text of any node, for fallbacks and alt text. */
export const textOf = (n: Ir.Node): string => {
  switch (n._tag) {
    case "Text":
      return n.text
    case "Stat":
      return `${n.label}: ${n.value}${n.delta ? ` (${n.delta})` : ""}`
    case "Gauge":
      return `${n.label ? `${n.label} ` : ""}${Math.round(n.value * 100)}%`
    case "Chart":
      return n.label ?? ""
    case "List":
      return n.items.map((i) => i.title).join(", ")
    case "Range":
      return (n.labels ?? []).map((l) => l.text).join(" – ")
    case "Image":
      return n.alt ?? ""
    case "Badge":
    case "Button":
      return n.label
    case "Vector":
      return n.label ?? ""
    case "Html":
      return n.html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
    case "Stack":
      return n.children.map(textOf).filter(Boolean).join(" ")
    case "Raster":
      return textOf(n.of)
  }
}

// ---------------------------------------------------------------------------
// Actions

/**
 * `current` is the variable's value the action is drawn for (toggle mode
 * draws inc/dec/toggle buttons once per value).
 */
const action = (ctx: Ctx, a: Ir.Action, title?: string, current?: State.Value): Element | undefined => {
  const titled = title === undefined ? {} : { title: bind(ctx, title, "title") }
  switch (a._tag) {
    case "SetState": {
      const s = ctx.state
      if (s !== undefined) {
        const values = current === undefined ? s.values : { ...s.values, [a.name]: current }
        const to = State.next(s.vars, values[a.name], a)
        if (to === undefined) return undefined
        const noop = State.isNoop(s.vars, values, a)
        return {
          type: "Action.ToggleVisibility",
          ...titled,
          targetElements: { [TARGETS]: { name: a.name, to } },
          ...(noop ? { isEnabled: false } : {})
        }
      }
      if (ctx.options.state !== "execute") return undefined
      const noop = State.isNoop(ctx.vars, ctx.options.values ?? {}, a)
      return {
        type: "Action.Execute",
        ...titled,
        verb: STATE_VERB,
        data: { omniwidget: "setState", name: a.name, op: a.op, ...(a.value === undefined ? {} : { value: a.value }) },
        ...(noop ? { isEnabled: false } : {})
      }
    }
    case "OpenUrl":
      return { type: "Action.OpenUrl", ...titled, url: bind(ctx, a.url, "url") }
    case "Prompt": {
      const data = { omniwidget: "prompt", text: bind(ctx, a.text, "prompt") }
      return ctx.options.prompt === "execute"
        ? { type: "Action.Execute", ...titled, verb: PROMPT_VERB, data }
        : { type: "Action.Submit", ...titled, data }
    }
    case "Run":
      // Cards can't run commands, and a host must ask first anyway: dropped.
      return undefined
  }
}

// ---------------------------------------------------------------------------
// Nodes

/** Renders a list of sibling nodes; adjacent Stats and Buttons are grouped. */
const siblings = (ctx: Ctx, nodes: ReadonlyArray<Ir.Node>, gap: number | undefined): Array<Element> => {
  const out: Array<Element> = []
  let i = 0
  while (i < nodes.length) {
    const n = nodes[i]!
    if (n._tag === "Stat" || n._tag === "Button") {
      let j = i
      while (j < nodes.length && nodes[j]!._tag === n._tag) j++
      const run = nodes.slice(i, j)
      i = j
      if (n._tag === "Stat") {
        out.push({
          type: "FactSet",
          facts: run.map((s) => {
            const stat = s as Extract<Ir.Node, { _tag: "Stat" }>
            return {
              title: bind(ctx, escapeMarkdown(stat.label), "label"),
              value: bind(ctx, escapeMarkdown(stat.delta ? `${stat.value} (${stat.delta})` : stat.value), "value")
            }
          })
        })
      } else {
        const buttons = run as ReadonlyArray<Extract<Ir.Node, { _tag: "Button" }>>
        // In toggle mode, inc/dec/toggle depend on the current value: one ActionSet per value.
        const dependent = (b: typeof buttons[number]) =>
          ctx.state !== undefined && b.action._tag === "SetState" && b.action.op !== "set"
        const actions = buttons.filter((b) => !dependent(b)).flatMap((b) => {
          const a = action(ctx, b.action, b.label)
          return a ? [a] : []
        })
        if (actions.length > 0) out.push({ type: "ActionSet", actions })
        const names = [...new Set(buttons.filter(dependent).map((b) => (b.action as Ir.SetState).name))]
        for (const name of names) {
          const v = ctx.state?.vars.find((x) => x.name === name)
          for (const value of v ? State.domain(v) : []) {
            const set = buttons.filter((b) => dependent(b) && (b.action as Ir.SetState).name === name).flatMap((b) => {
              const a = action(ctx, b.action, b.label, value)
              return a ? [a] : []
            })
            const el = set.length ? onlyIf(ctx, name, value, [{ type: "ActionSet", actions: set }]) : undefined
            if (el) out.push(el)
          }
        }
      }
      continue
    }
    out.push(...node(ctx, n))
    i++
  }
  const spacing = spacingFor(gap)
  return spacing === undefined ? out : out.map((e, k) => (k === 0 || "spacing" in e ? e : { ...e, spacing }))
}

const vertical = (
  ctx: Ctx,
  stack: Extract<Ir.Node, { _tag: "Stack" }>
): { readonly items: Array<Element>; readonly props: Record<string, unknown> } => {
  const inner: Ctx = stack.align === undefined || stack.align === "baseline"
    ? ctx
    : { ...ctx, halign: stack.align === "center" ? "center" : stack.align === "end" ? "right" : undefined }
  const items = siblings(inner, stack.children, stack.gap)
  if (stack.justify === "end") return { items, props: { verticalContentAlignment: "bottom", height: "stretch" } }
  if (stack.justify === "between" && items.length > 1) {
    // Space-between: later children sit in stretching wrappers, the last one bottom-aligned.
    const last = items.length - 1
    return {
      items: items.map((e, k) => {
        if (k === 0) return e
        const { spacing, ...rest } = e
        return {
          type: "Container",
          items: [rest as Element],
          height: "stretch",
          verticalContentAlignment: k === last ? "bottom" : "center",
          ...(spacing === undefined ? {} : { spacing })
        }
      }),
      props: { height: "stretch" }
    }
  }
  return { items, props: {} }
}

const horizontal = (ctx: Ctx, stack: Extract<Ir.Node, { _tag: "Stack" }>): Element => {
  const n = stack.children.length
  const spacing = spacingFor(stack.gap)
  const valign = stack.align === "center" ? "center" : stack.align === "end" || stack.align === "baseline" ? "bottom" : undefined
  const columns: Array<Element> = stack.children.map((child, k) => {
    const width = stack.justify === "between" ? (n === 2 ? (k === 0 ? "stretch" : "auto") : "stretch") : "auto"
    const align = stack.justify === "between" && n > 2 ? (k === 0 ? undefined : k === n - 1 ? "right" : "center") : undefined
    const inner: Ctx = { ...ctx, halign: align ?? (stack.justify === "between" && n > 2 ? undefined : ctx.halign) }
    return {
      type: "Column",
      width,
      items: siblings(inner, [child], undefined),
      ...(k > 0 && spacing !== undefined ? { spacing } : {}),
      ...(valign ? { verticalContentAlignment: valign } : {})
    }
  })
  if (stack.justify === "end") columns.unshift({ type: "Column", width: "stretch", items: [] })
  return { type: "ColumnSet", columns, ...halign(ctx) }
}

/** A stretched solid image, proportioned to be `width`×`height` px at the nominal card width. */
const bar = (ctx: Ctx, rgba: Rgba, width: number, height: number): Element => ({
  type: "Image",
  url: bind(ctx, solid(rgba, width, height), "bar"),
  size: "stretch"
})

/**
 * One segment of a bar: a weighted Column, painted with a stretched image or
 * a container style. Its `id` names its role (`ow-<role>-<n>`) for reading back.
 */
const segment = (
  ctx: Ctx,
  weight: number,
  role: string,
  paint: { readonly style: string; readonly rgba: Rgba; readonly px: number },
  first: boolean
): Element => ({
  type: "Column",
  id: nextId(ctx, role),
  width: bind(ctx, Math.max(1, Math.round(weight)), "w"),
  ...(ctx.options.bars === "styles"
    ? { style: paint.style, minHeight: "8px" }
    : { items: [bar(ctx, paint.rgba, paint.px, BAR_HEIGHT)] }),
  ...(first ? {} : { spacing: "none" })
})

const gaugeBar = (ctx: Ctx, g: Extract<Ir.Node, { _tag: "Gauge" }>): Element => {
  const fill = Math.round(g.value * 1000)
  const tone = g.tone ?? "default"
  return {
    type: "ColumnSet",
    spacing: "small",
    columns: [
      segment(ctx, fill, `fill-${tone}`, { style: TONE_STYLE[tone], rgba: TONE_RGBA[tone], px: g.value * ctx.width }, true),
      segment(ctx, 1000 - fill, "rest", { style: "emphasis", rgba: ROLE_RGBA.rest, px: (1 - g.value) * ctx.width }, false)
    ]
  }
}

const gauge = (ctx: Ctx, g: Extract<Ir.Node, { _tag: "Gauge" }>): Element => {
  const label = g.label ? [textBlock(ctx, g.label, { size: "small", isSubtle: true }, "label")] : []
  const bar = gaugeBar(ctx, g)
  const color = { success: "Good", warning: "Warning", danger: "Attention" } as Record<string, string>
  const item = ctx.options.teams
    ? {
      type: "ProgressBar",
      value: bind(ctx, Math.round(g.value * 100), "value"),
      max: 100,
      color: color[g.tone ?? ""] ?? "Accent",
      spacing: "small",
      fallback: bar
    }
    : bar
  return { type: "Container", id: nextId(ctx, "gauge"), items: [...label, item] }
}

/**
 * A row of items placed at fractions: a leading spacer column, then one
 * column per item, each as wide as the distance to the next item, so the
 * item's left edge sits at its fraction (and long text gets room).
 */
const positioned = (ctx: Ctx, at: ReadonlyArray<{ readonly at: number; readonly item: Element }>): Element => {
  const weight = (w: number) => bind(ctx, Math.max(1, Math.round(w * 10000)), "w")
  const columns: Array<Element> = [{ type: "Column", width: weight(at[0]?.at ?? 1) }]
  at.forEach(({ at: a, item }, k) => {
    columns.push({ type: "Column", width: weight((at[k + 1]?.at ?? 1) - a), items: [item], spacing: "none" })
  })
  return { type: "ColumnSet", columns, spacing: "none" }
}

export const MARKER = "▼"

const range = (ctx: Ctx, r: Extract<Ir.Node, { _tag: "Range" }>): Element => {
  const cuts = [...new Set([0, 1, ...r.spans.flatMap((s) => [s.from, s.to])])]
    .map((v) => Math.min(1, Math.max(0, v)))
    .sort((a, b) => a - b)
  const level = (x: number) =>
    r.spans.reduce((l, s) => (x >= s.from && x <= s.to ? Math.max(l, s.emphasis === "high" ? 2 : 1) : l), 0)
  const segs: Array<{ from: number; to: number; level: number }> = []
  for (let k = 0; k + 1 < cuts.length; k++) {
    const from = cuts[k]!
    const to = cuts[k + 1]!
    if (to - from < 0.0005) continue
    const l = level((from + to) / 2)
    const prev = segs[segs.length - 1]
    if (prev && prev.level === l) prev.to = to
    else segs.push({ from, to, level: l })
  }
  const bar: Element = {
    type: "ColumnSet",
    spacing: "none",
    columns: segs.map((s, k) => {
      const role = RANGE_ROLES[s.level]!
      return segment(
        ctx,
        (s.to - s.from) * 10000,
        role,
        { style: RANGE_STYLES[s.level]!, rgba: ROLE_RGBA[role], px: (s.to - s.from) * ctx.width },
        k === 0
      )
    })
  }
  const marker = r.marker === undefined ? [] : [positioned(ctx, [{
    at: r.marker,
    item: { type: "TextBlock", text: MARKER, size: "small", spacing: "none" }
  }])]
  const labels = r.labels?.length
    ? [{
      ...positioned(ctx, [...r.labels].sort((a, b) => a.at - b.at).map((l) => ({
        at: l.at,
        item: textBlock({ ...ctx, halign: undefined }, l.text, { size: "small", isSubtle: true }, "label")
      }))),
      spacing: "small"
    }]
    : []
  return { type: "Container", id: nextId(ctx, "range"), items: [...marker, bar, ...labels] }
}

/** Height of gauge and range bars, px at the nominal width. */
export const BAR_HEIGHT = 8
/** Chart bars: shortest and added height, px at the nominal width. */
export const BAR_MIN = 4
export const BAR_SPAN = 36

const chart = (ctx: Ctx, c: Extract<Ir.Node, { _tag: "Chart" }>): Element => {
  const values = c.points.filter((p): p is number => p !== null)
  const max = Math.max(...values, 0)
  const min = Math.min(...values, 0)
  const height = (v: number) => BAR_MIN + Math.round(((v - min) / (max - min || 1)) * BAR_SPAN)
  const bars: Element = {
    type: "ColumnSet",
    spacing: "small",
    columns: c.points.map((p, k) => ({
      type: "Column",
      width: 1,
      verticalContentAlignment: "bottom",
      ...(k > 0 ? { spacing: "small" } : {}),
      items: p === null
        ? []
        : ctx.options.bars === "styles"
        ? [{ type: "Container", style: "accent", minHeight: bind(ctx, `${height(p)}px`, "h"), items: [] }]
        : [bar(ctx, TONE_RGBA.accent, ctx.width / Math.max(1, c.points.length) - 4, height(p))]
    }))
  }
  const label = c.label ? [textBlock(ctx, c.label, { size: "small", isSubtle: true }, "label")] : []
  const id = nextId(ctx, `chart-${c.kind}`)
  if (ctx.options.teams) {
    const fallback: Element = { type: "Container", id, items: [...label, bars] }
    const title = c.label ? { title: bind(ctx, c.label, "label") } : {}
    const xOf = (x: number) => c.xLabels?.[x] || x + 1
    return c.kind !== "bar"
      ? {
        type: "Chart.Line",
        ...title,
        data: [{ name: c.name, points: c.points }, ...(c.series ?? [])].map((s, k) => ({
          legend: s.name ?? (k === 0 ? c.label ?? "Series" : `Series ${k + 1}`),
          values: s.points.flatMap((y, x) => (y === null ? [] : [{ x: xOf(x), y: bind(ctx, y, "y") }]))
        })),
        fallback
      }
      : {
        type: "Chart.VerticalBar",
        ...title,
        data: c.points.flatMap((y, x) => (y === null ? [] : [{ x: String(xOf(x)), y: bind(ctx, y, "y") }])),
        fallback
      }
  }
  return { type: "Container", id, items: [...label, bars] }
}

const isUrl = (s: string) => /^(https?:|data:)/i.test(s)

/** Icons we can show: image URLs, or a short glyph such as an emoji (not SF Symbol names). */
const iconKind = (icon: string | undefined) =>
  icon === undefined ? undefined : isUrl(icon) ? "image" : [...icon].length <= 2 ? "glyph" : undefined

const list = (ctx: Ctx, l: Extract<Ir.Node, { _tag: "List" }>): Element => {
  // Every row gets an icon column when any row has an icon, so columns line up.
  const icons = l.items.some((i) => iconKind(i.icon) !== undefined)
  const id = nextId(ctx, "list")
  const rows = listRows(ctx, l, icons)
  const page = l.page
  if (page === undefined) return { type: "Container", id, items: rows }
  // Paged (toggle mode): one Container per page, each shown for its value.
  const pages: Array<Element> = []
  for (let p = 0; p * page.size < rows.length; p++) {
    const chunk = rows.slice(p * page.size, (p + 1) * page.size).map((r, k) => {
      if (k > 0) return r
      const { spacing: _, ...rest } = r
      return rest as Element
    })
    const el = onlyIf(ctx, page.name, p, chunk)
    if (el) pages.push(el)
    else if (p === 0 && ctx.state?.vars.find((v) => v.name === page.name) === undefined) pages.push(...chunk)
  }
  return { type: "Container", id, items: pages }
}

const listRows = (ctx: Ctx, l: Extract<Ir.Node, { _tag: "List" }>, icons: boolean): Array<Element> =>
  l.items.map((item, k) => {
    const inner: Ctx = { ...ctx, halign: undefined }
    const kind = iconKind(item.icon)
    const icon: Array<Element> = !icons
      ? []
      : [{
        type: "Column",
        width: "20px",
        items: kind === "image"
          ? [{ type: "Image", url: bind(ctx, item.icon!, "url"), width: "20px", height: "20px" }]
          : kind === "glyph"
          ? [textBlock(inner, item.icon!, {}, "icon")]
          : []
      }]
    const select = item.action && !(ctx.state && item.action._tag === "SetState" && item.action.op !== "set")
      ? action(ctx, item.action)
      : undefined
    return {
      type: "ColumnSet",
      ...(k > 0 ? { spacing: "small" } : {}),
      ...(select ? { selectAction: select } : {}),
      columns: [
        ...icon,
        { type: "Column", width: "stretch", items: [textBlock(inner, item.title, { weight: "bolder" })] },
        {
          type: "Column",
          width: "stretch",
          items: item.subtitle ? [textBlock(inner, item.subtitle, { isSubtle: true })] : []
        },
        {
          type: "Column",
          width: "auto",
          items: item.accessory
            ? [textBlock(inner, item.accessory, { weight: "bolder", horizontalAlignment: "right" })]
            : []
        }
      ]
    }
  })

const BADGE_STYLE: Record<Ir.Tone, string> = {
  default: "Default",
  muted: "Subtle",
  accent: "Accent",
  success: "Good",
  warning: "Warning",
  danger: "Attention"
}

const badge = (ctx: Ctx, b: Extract<Ir.Node, { _tag: "Badge" }>): Element => {
  const tone = b.tone ?? "accent"
  const text: Element = {
    ...textBlock(ctx, b.label, { size: "small", weight: "bolder", ...TONE_COLOR[tone] }),
    id: nextId(ctx, "badge")
  }
  return ctx.options.teams
    ? { type: "Badge", text: text.text, style: BADGE_STYLE[tone], appearance: "Tint", ...halign(ctx), fallback: text }
    : text
}

const node = (ctx: Ctx, n: Ir.Node): Array<Element> => {
  switch (n._tag) {
    case "Stack": {
      const el: Element = n.direction === "horizontal"
        ? horizontal(ctx, n)
        : (() => {
          const { items, props } = vertical(ctx, n)
          return { type: "Container", items, ...props }
        })()
      if (n.when === undefined) return [el]
      const shown = onlyIf(ctx, n.when.name, n.when.equals, [el])
      return shown ? [shown] : []
    }
    case "Text":
      return [textBlock(ctx, n.text, { ...TEXT_STYLE[n.style ?? "body"], ...TONE_COLOR[n.tone ?? "default"] })]
    case "Stat":
    case "Button":
      return siblings(ctx, [n], undefined)
    case "Gauge":
      return [gauge(ctx, n)]
    case "Range":
      return [range(ctx, n)]
    case "Chart":
      return [chart(ctx, n)]
    case "List":
      return [list(ctx, n)]
    case "Image":
      return [{
        type: "Image",
        url: bind(ctx, n.src, "url"),
        ...(n.alt ? { altText: bind(ctx, n.alt, "alt") } : {}),
        ...halign(ctx)
      }]
    case "Badge":
      return [badge(ctx, n)]
    case "Raster": {
      const url = ctx.options.snapshot?.(n.of)
      const text = textOf(n.of)
      if (url) return [{ type: "Image", url: bind(ctx, url, "url"), ...(text ? { altText: bind(ctx, text, "alt") } : {}), ...halign(ctx) }]
      return text ? [textBlock(ctx, text, { isSubtle: true, wrap: true })] : []
    }
    case "Html":
    case "Vector":
      // Only reached when a caller skips lowering; same as a Raster without a snapshot.
      return node(ctx, { _tag: "Raster", of: n })
  }
}

/**
 * The card body for a root node, plus card-level props. A vertical root stack
 * becomes the body itself.
 */
export const body = (
  stateful: Ir.Widget,
  options: Options = {},
  binder: Binder = plain,
  ids: Map<string, number> = new Map()
): { readonly body: Array<Element>; readonly props: Record<string, unknown> } => {
  const mode = options.state ?? "toggle"
  const widget = mode === "toggle"
    ? stateful
    : State.resolve(stateful, options.values, { actions: mode === "execute" ? "keep" : "drop" })
  const lowered = Fidelity.lower(widget.root, capabilities(options))
  if (lowered === undefined) return { body: [], props: {} }
  const state: StateCtx | undefined = mode === "toggle" && State.usesState(stateful)
    ? { vars: stateful.state ?? [], values: State.normalize(stateful.state, options.values), shown: new Map() }
    : undefined
  const ctx: Ctx = {
    options,
    binder,
    ids,
    halign: undefined,
    width: options.width ?? NOMINAL_WIDTH[widget.size],
    state,
    vars: stateful.state
  }
  const done = (out: { readonly body: Array<Element>; readonly props: Record<string, unknown> }) =>
    state ? { ...out, body: fillTargets(out.body, state) as Array<Element> } : out
  if (lowered._tag === "Stack" && lowered.direction === "vertical") {
    const { items, props } = vertical(ctx, lowered)
    const { height: _, ...rest } = props
    return done({ body: items, props: rest })
  }
  return done({ body: node(ctx, lowered), props: {} })
}

/** A widget as a complete Adaptive Card. */
export const toCard = (widget: Ir.Widget, options: Options = {}): AdaptiveCard => {
  const { body: items, props } = body(widget, options)
  return {
    type: "AdaptiveCard",
    $schema: SCHEMA_URL,
    version: options.version ?? "1.5",
    ...(widget.title ? { fallbackText: widget.title } : {}),
    ...props,
    body: items
  }
}

export const makeOutput = (options: Options = {}): Adapters.OutputAdapter<AdaptiveCard> => ({
  name: "adaptive-cards",
  capabilities: capabilities(options),
  render: (widget) => Effect.succeed(toCard(widget, options))
})

/** Schema 1.5, standard elements only, Prompt → Action.Submit. */
export const AdaptiveCardsOutput = makeOutput()
