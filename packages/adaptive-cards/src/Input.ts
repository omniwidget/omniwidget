/**
 * Input adapter: Adaptive Card JSON → IR.
 *
 *   TextBlock, RichTextBlock → Text (size/weight/fontType → style, color/isSubtle → tone)
 *   Container               → vertical Stack (a single child collapses into it)
 *   ColumnSet / Column      → horizontal Stack (column widths → justify)
 *   FactSet                 → one Stat per fact
 *   Image                   → Image
 *   ActionSet, card actions → Button (Action.OpenUrl → OpenUrl, Action.Submit /
 *                             Action.Execute → Prompt)
 *   Teams: Badge, ProgressBar, Chart.Gauge, Chart.Line, Chart.VerticalBar
 *   `ow-*` ids written by the output adapter → Gauge, Range, Chart, List, Badge
 *
 * Unknown elements follow Adaptive Cards' own rule: their `fallback` is used
 * if they have one, otherwise they are dropped — with a logged warning, since
 * there is no IR node to keep them in (inputs, media, tables, ShowCard…).
 *
 * `partial: true` accepts a JSON text cut off anywhere (a card still being
 * streamed): it is closed at the last complete value, and elements that are
 * still incomplete are skipped silently.
 */
import { Effect, Option, Predicate, Schema } from "effect"
import { Adapters, Ir } from "@omniwidget/core"
import * as Card from "./Card.ts"
import { pngSize } from "./Png.ts"
import { BAR_MIN, BAR_SPAN, MARKER, PROMPT_VERB, RANGE_ROLES, RANGE_STYLES } from "./Output.ts"

type Node = Ir.Node

export interface DecodeOptions {
  readonly partial?: boolean
  /** Widget id; default "adaptive-card". */
  readonly id?: string
  /** Widget title; default the card's `fallbackText`. */
  readonly title?: string
  /** Default "medium": a card doesn't say which widget size it is. */
  readonly size?: Ir.Size
}

interface Ctx {
  readonly partial: boolean
  readonly warnings: Array<string>
}

const decodeAs = <S extends Schema.Top>(schema: S) => Schema.decodeUnknownOption(schema as any) as (u: unknown) => Option.Option<S["Type"]>
const asKnown = decodeAs(Card.KnownElement)
const asAny = decodeAs(Card.AnyElement)
const asColumn = decodeAs(Card.Column)
const asAction = decodeAs(Card.KnownAction)
const asPrompt = decodeAs(Card.PromptData)
const asCard = decodeAs(Card.Card)

/** AC enum values are case-insensitive. */
const lc = (s: unknown) => (Predicate.isString(s) ? s.toLowerCase() : undefined)

export const unescapeMarkdown = (s: string) => s.replace(/\\([\\*_[\]`~#\-+.])/g, "$1")

const warn = (ctx: Ctx, message: string) => {
  if (!ctx.partial) ctx.warnings.push(message)
}

// ---------------------------------------------------------------------------
// Text

const toneOf = (color: unknown, subtle: unknown): Ir.Tone | undefined => {
  switch (lc(color)) {
    case "good":
      return "success"
    case "warning":
      return "warning"
    case "attention":
      return "danger"
    case "accent":
      return "accent"
  }
  return subtle === true ? "muted" : undefined
}

type TextStyle = NonNullable<Extract<Node, { _tag: "Text" }>["style"]>
const styleOf = (t: typeof Card.TextBlock.Type): TextStyle => {
  if (lc(t.fontType) === "monospace") return "mono"
  switch (lc(t.size)) {
    case "extralarge":
      return "display"
    case "large":
      return "title"
    case "medium":
      return "headline"
    case "small":
      return "caption"
  }
  if (lc(t.weight) === "bolder") return "headline"
  if (lc(t.style) === "heading") return "title"
  return "body"
}

const withTone = (tone: Ir.Tone | undefined) => (tone === undefined ? {} : { tone })

// ---------------------------------------------------------------------------
// Actions

/** An Action.ToggleVisibility that only switches `ow-state-*` elements. */
const isStateToggle = (raw: unknown): boolean =>
  Predicate.isObject(raw) && raw.type === "Action.ToggleVisibility" && Array.isArray(raw.targetElements) && raw.targetElements.length > 0 &&
  raw.targetElements.every((t) => Predicate.isObject(t) && Predicate.isString(t.elementId) && t.elementId.startsWith("ow-state-"))

const toAction = (ctx: Ctx, raw: unknown): { readonly label: string; readonly action: Ir.Action } | undefined => {
  const a = asAction(raw)
  if (Option.isNone(a)) {
    // Our own state switches (Output's `state: "toggle"`): the card shows one state, and that is what we read.
    if (isStateToggle(raw)) return undefined
    const type = Predicate.isObject(raw) && "type" in raw ? String(raw.type) : "action"
    warn(ctx, `Dropped unsupported ${type}`)
    return undefined
  }
  const v = a.value
  if (v.type === "Action.OpenUrl") return { label: v.title ?? v.url, action: { _tag: "OpenUrl", url: v.url } }
  const prompt = asPrompt(v.data)
  const text = Option.isSome(prompt)
    ? prompt.value.text
    : v.title ?? (v.verb !== undefined && v.verb !== PROMPT_VERB ? v.verb : "")
  return { label: v.title ?? text, action: { _tag: "Prompt", text } }
}

// ---------------------------------------------------------------------------
// Layout helpers

const gapOf = (raws: ReadonlyArray<unknown>): number | undefined => {
  for (const raw of raws.slice(1)) {
    const s = Predicate.isObject(raw) && "spacing" in raw ? lc(raw.spacing) : undefined
    if (s === undefined) continue
    const named = Object.entries(Card.SPACING_POINTS).find(([k]) => k.toLowerCase() === s)
    if (named && named[0] !== "default") return named[1]
    return undefined
  }
  return undefined
}

/** The horizontal alignment every leaf in `raw` agrees on. */
const alignOf = (raw: unknown): string | undefined => {
  if (!Predicate.isObject(raw)) return undefined
  if ("items" in raw && Array.isArray(raw.items) && raw.type === "Container") return common(raw.items.map(alignOf))
  return lc((raw as { horizontalAlignment?: unknown }).horizontalAlignment) ?? "left"
}
const common = (all: ReadonlyArray<string | undefined>) =>
  all.length > 0 && all.every((a) => a !== undefined && a === all[0]) ? all[0] : undefined

const isBetweenWrapper = (raw: unknown) =>
  Predicate.isObject(raw) && raw.type === "Container" && lc(raw.height) === "stretch" &&
  Array.isArray(raw.items) && raw.items.length === 1 && raw.verticalContentAlignment !== undefined

const stack = (
  children: ReadonlyArray<Node>,
  props: Omit<Extract<Node, { _tag: "Stack" }>, "_tag" | "children">
): Node | undefined =>
  children.length === 0 ? undefined : children.length === 1 ? children[0] : { _tag: "Stack", ...props, children }

const vertical = (ctx: Ctx, raws: ReadonlyArray<unknown>, valign?: unknown): Node | undefined => {
  const children = raws.flatMap((r) => element(ctx, r))
  const between = raws.length > 1 && raws.slice(1).every(isBetweenWrapper) &&
    lc((raws[raws.length - 1] as { verticalContentAlignment?: unknown }).verticalContentAlignment) === "bottom"
  const justify = between ? "between" : lc(valign) === "bottom" ? "end" : undefined
  const align = common(raws.map(alignOf))
  const gap = gapOf(raws)
  return stack(children, {
    direction: "vertical",
    ...(gap === undefined ? {} : { gap }),
    ...(align === "right" ? { align: "end" as const } : align === "center" ? { align: "center" as const } : {}),
    ...(justify ? { justify } : {})
  })
}

const columnsOf = (ctx: Ctx, raw: ReadonlyArray<unknown> | undefined): Array<Card.Column> =>
  (raw ?? []).flatMap((c) => {
    const col = asColumn(c)
    if (Option.isNone(col)) {
      warn(ctx, "Dropped a malformed Column")
      return []
    }
    return col.value.isVisible === false ? [] : [col.value]
  })

const widthOf = (c: Card.Column) => (Predicate.isNumber(c.width) ? "weight" : lc(c.width) ?? "stretch")
const isEmpty = (c: Card.Column) => (c.items ?? []).length === 0

const horizontal = (ctx: Ctx, rawColumns: ReadonlyArray<unknown> | undefined): Node | undefined => {
  let columns = columnsOf(ctx, rawColumns)
  let justify: "between" | "end" | undefined
  if (columns.length > 1 && isEmpty(columns[0]!) && widthOf(columns[0]!) === "stretch") {
    justify = "end"
    columns = columns.slice(1)
  }
  columns = columns.filter((c) => !isEmpty(c))
  const widths = columns.map(widthOf)
  if (justify === undefined) {
    if (widths.length === 2 && widths[0] === "stretch" && widths[1] === "auto") justify = "between"
    else if (widths.length > 2 && widths.every((w) => w === "stretch")) justify = "between"
  }
  const children = columns.flatMap((c) => {
    const n = vertical(ctx, c.items ?? [])
    return n ? [n] : []
  })
  const valign = common(columns.map((c) => lc(c.verticalContentAlignment) ?? "top"))
  const textOnly = columns.every((c) => (c.items ?? []).every((i) => Predicate.isObject(i) && i.type === "TextBlock"))
  const align = valign === "center" ? "center" : valign === "bottom" ? (textOnly ? "baseline" : "end") : undefined
  const gap = gapOf(columns)
  return stack(children, {
    direction: "horizontal",
    ...(gap === undefined ? {} : { gap }),
    ...(align ? { align } : {}),
    ...(justify ? { justify } : {})
  })
}

const firstText = (items: ReadonlyArray<unknown> | undefined): string | undefined => {
  for (const i of items ?? []) {
    if (Predicate.isObject(i) && i.type === "TextBlock" && Predicate.isString(i.text)) return unescapeMarkdown(i.text)
  }
  return undefined
}
const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)
const weight = (c: Card.Column) => (Predicate.isNumber(c.width) ? c.width : 0)
const asColumnSet = decodeAs(Card.ColumnSet)

// ---------------------------------------------------------------------------
// Composite approximations written by Output.ts (`ow-<kind>-<n>` ids)

const STYLE_TONE: Record<string, Ir.Tone | undefined> = {
  accent: undefined,
  emphasis: "muted",
  good: "success",
  warning: "warning",
  attention: "danger"
}

/** Role of a bar segment: from its `ow-<role>-<n>` id, else from its container style. */
const roleOf = (c: Card.Column): string | undefined => {
  const m = /^ow-(.+)-\d+$/.exec(c.id ?? "")
  if (m) return m[1]
  const level = RANGE_STYLES.indexOf(lc(c.style) as (typeof RANGE_STYLES)[number])
  return level < 0 ? undefined : RANGE_ROLES[level]
}
const fillTone = (c: Card.Column): Ir.Tone | undefined => {
  const tone = Schema.decodeUnknownOption(Ir.Tone)(roleOf(c)?.replace(/^fill-/, ""))
  if (Option.isSome(tone)) return tone.value === "default" ? undefined : tone.value
  return STYLE_TONE[lc(c.style) ?? "accent"]
}

const gauge = (ctx: Ctx, items: ReadonlyArray<unknown>): Node | undefined => {
  const label = firstText(items)
  for (const raw of items) {
    const known = asKnown(raw)
    if (Option.isNone(known)) continue
    const el = known.value
    if (el.type === "ProgressBar") {
      const tone = toneOf(el.color, false)
      return {
        _tag: "Gauge",
        ...(label ? { label } : {}),
        value: clamp((el.value ?? 0) / (el.max ?? 100)),
        ...withTone(tone === "accent" ? undefined : tone)
      }
    }
    if (el.type === "ColumnSet") {
      const [fill, rest] = columnsOf(ctx, el.columns)
      if (!fill) return undefined
      const total = weight(fill) + (rest ? weight(rest) : 0)
      return {
        _tag: "Gauge",
        ...(label ? { label } : {}),
        value: clamp(total > 0 ? weight(fill) / total : 0),
        ...withTone(fillTone(fill))
      }
    }
  }
  return undefined
}

/** Items of a positioned row, at the fraction of weight before them. */
const positions = (columns: ReadonlyArray<Card.Column>) => {
  const total = columns.reduce((s, c) => s + weight(c), 0) || 1
  let before = 0
  const out: Array<{ readonly at: number; readonly text: string }> = []
  for (const c of columns) {
    if (!isEmpty(c)) out.push({ at: clamp(before / total), text: firstText(c.items) ?? "" })
    before += weight(c)
  }
  return out
}

const round4 = (v: number) => Math.round(v * 10000) / 10000

const range = (ctx: Ctx, items: ReadonlyArray<unknown>): Node | undefined => {
  let marker: number | undefined
  let labels: Array<{ at: number; text: string }> = []
  let spans: Array<{ from: number; to: number; emphasis: "low" | "high" }> | undefined
  for (const raw of items) {
    const set = asColumnSet(raw)
    if (Option.isNone(set)) continue
    const columns = columnsOf(ctx, set.value.columns)
    const placed = positions(columns)
    const roles = columns.map(roleOf)
    if (columns.length > 0 && roles.every((r) => r !== undefined && (RANGE_ROLES as ReadonlyArray<string>).includes(r))) {
      const total = columns.reduce((s, c) => s + weight(c), 0) || 1
      let at = 0
      const segs = columns.map((c, k) => {
        const from = at / total
        at += weight(c)
        return { from, to: at / total, level: RANGE_ROLES.indexOf(roles[k] as (typeof RANGE_ROLES)[number]) }
      })
      spans = []
      const runs = (pred: (l: number) => boolean) => {
        const out: Array<{ from: number; to: number; levels: Set<number> }> = []
        for (const s of segs) {
          if (!pred(s.level)) continue
          const last = out[out.length - 1]
          if (last && Math.abs(last.to - s.from) < 1e-9) {
            last.to = s.to
            last.levels.add(s.level)
          } else out.push({ from: s.from, to: s.to, levels: new Set([s.level]) })
        }
        return out
      }
      for (const r of runs((l) => l >= 1)) {
        if (r.levels.has(1)) spans.push({ from: round4(r.from), to: round4(r.to), emphasis: "low" })
      }
      for (const r of runs((l) => l === 2)) spans.push({ from: round4(r.from), to: round4(r.to), emphasis: "high" })
    } else if (placed.length === 1 && placed[0]!.text === MARKER) {
      marker = round4(placed[0]!.at)
    } else {
      labels = placed.map((p) => ({ at: round4(p.at), text: p.text }))
    }
  }
  if (spans === undefined) return undefined
  return {
    _tag: "Range",
    spans,
    ...(marker === undefined ? {} : { marker }),
    ...(labels.length ? { labels } : {})
  }
}

const chart = (ctx: Ctx, kind: "line" | "bar", items: ReadonlyArray<unknown>): Node | undefined => {
  const label = firstText(items)
  for (const raw of items) {
    const set = asColumnSet(raw)
    if (Option.isNone(set)) continue
    const points = columnsOf(ctx, set.value.columns).map((c) => {
      const bar = (c.items ?? [])[0]
      const h = !Predicate.isObject(bar)
        ? NaN
        : bar.type === "Image" && Predicate.isString(bar.url)
        ? pngSize(bar.url)?.height ?? NaN
        : Predicate.isString(bar.minHeight)
        ? parseFloat(bar.minHeight)
        : NaN
      return Number.isFinite(h) ? round4((h - BAR_MIN) / BAR_SPAN) : null
    })
    return { _tag: "Chart", kind, ...(label ? { label } : {}), points }
  }
  return undefined
}

const list = (ctx: Ctx, items: ReadonlyArray<unknown>): Node | undefined => {
  // Rows, or (a paged list) visible Containers of rows.
  const flat = (all: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
    all.flatMap((raw) =>
      Predicate.isObject(raw) && raw.type === "Container" && Array.isArray(raw.items)
        ? (raw.isVisible === false ? [] : flat(raw.items))
        : [raw]
    )
  const rows = flat(items).flatMap((raw) => {
    const set = asColumnSet(raw)
    if (Option.isNone(set)) return []
    const columns = columnsOf(ctx, set.value.columns)
    const iconCol = columns.length === 4 ? columns[0] : undefined
    const [title, subtitle, accessory] = columns.slice(iconCol ? 1 : 0)
    const iconItem = iconCol?.items?.[0]
    const icon = Predicate.isObject(iconItem)
      ? iconItem.type === "Image" && Predicate.isString(iconItem.url) ? iconItem.url : firstText(iconCol?.items)
      : undefined
    const sub = firstText(subtitle?.items)
    const acc = firstText(accessory?.items)
    const action = set.value.selectAction === undefined ? undefined : toAction(ctx, set.value.selectAction)
    return [{
      title: firstText(title?.items) ?? "",
      ...(sub ? { subtitle: sub } : {}),
      ...(acc ? { accessory: acc } : {}),
      ...(icon ? { icon } : {}),
      ...(action ? { action: action.action } : {})
    }]
  })
  return { _tag: "List", items: rows }
}

// ---------------------------------------------------------------------------
// Elements

const element = (ctx: Ctx, raw: unknown): ReadonlyArray<Node> => {
  const any = asAny(raw)
  if (Option.isNone(any)) {
    warn(ctx, "Dropped a value that is not an element")
    return []
  }
  if (any.value.isVisible === false) return []
  const known = asKnown(raw)
  if (Option.isNone(known)) {
    const fallback = any.value.fallback
    if (Predicate.isObject(fallback)) return element(ctx, fallback)
    if (fallback !== "drop") warn(ctx, `Dropped unsupported element ${any.value.type}`)
    return []
  }
  const el = known.value
  const id = el.id ?? ""
  switch (el.type) {
    case "TextBlock": {
      const text = unescapeMarkdown(el.text)
      const tone = toneOf(el.color, el.isSubtle)
      if (id.startsWith("ow-badge-")) return [{ _tag: "Badge", label: text, ...withTone(tone === "accent" ? undefined : tone) }]
      return [{ _tag: "Text", text, style: styleOf(el), ...withTone(tone) }]
    }
    case "RichTextBlock": {
      const text = el.inlines
        .map((i) => (Predicate.isString(i) ? i : Predicate.isObject(i) && Predicate.isString(i.text) ? i.text : ""))
        .join("")
      return text ? [{ _tag: "Text", text, style: "body" }] : []
    }
    case "Container": {
      const special = id.startsWith("ow-gauge-")
        ? gauge(ctx, el.items)
        : id.startsWith("ow-range-")
        ? range(ctx, el.items)
        : id.startsWith("ow-chart-line-")
        ? chart(ctx, "line", el.items)
        : id.startsWith("ow-chart-bar-")
        ? chart(ctx, "bar", el.items)
        : id.startsWith("ow-list-")
        ? list(ctx, el.items)
        : undefined
      const n = special ?? vertical(ctx, el.items, el.verticalContentAlignment)
      return n ? [n] : []
    }
    case "ColumnSet": {
      const n = horizontal(ctx, el.columns)
      return n ? [n] : []
    }
    case "FactSet":
      return el.facts.map((f): Node => {
        const value = unescapeMarkdown(f.value)
        const m = /^(.*) \(([+\-−±][^()]*)\)$/.exec(value)
        return { _tag: "Stat", label: unescapeMarkdown(f.title), value: m ? m[1]! : value, ...(m ? { delta: m[2]! } : {}) }
      })
    case "Image":
      return [{ _tag: "Image", src: el.url, ...(el.altText ? { alt: el.altText } : {}) }]
    case "ActionSet":
      return el.actions.flatMap((a) => {
        const b = toAction(ctx, a)
        return b ? [{ _tag: "Button" as const, label: b.label, action: b.action }] : []
      })
    case "ProgressBar": {
      const tone = toneOf(el.color, false)
      return [{ _tag: "Gauge", value: clamp((el.value ?? 0) / (el.max ?? 100)), ...withTone(tone === "accent" ? undefined : tone) }]
    }
    case "Badge": {
      const style = lc(el.style)
      const tone: Ir.Tone | undefined = style === "subtle" ? "muted" : style === "default" || style === "informative" ? "default" : toneOf(style, false)
      return [{ _tag: "Badge", label: el.text ?? "", ...withTone(tone === "accent" ? undefined : tone) }]
    }
    case "Chart.Gauge": {
      const min = el.min ?? 0
      const max = el.max ?? 100
      return [{
        _tag: "Gauge",
        ...(el.title ? { label: el.title } : {}),
        value: clamp(max > min ? ((el.value ?? 0) - min) / (max - min) : 0),
        variant: "ring"
      }]
    }
    case "Chart.Line":
      return [{
        _tag: "Chart",
        kind: "line",
        ...(el.title ? { label: el.title } : {}),
        points: (el.data[0]?.values ?? []).map((p) => p.y)
      }]
    case "Chart.VerticalBar":
      return [{ _tag: "Chart", kind: "bar", ...(el.title ? { label: el.title } : {}), points: el.data.map((p) => p.y) }]
  }
}

// ---------------------------------------------------------------------------
// Partial JSON

/**
 * Closes a JSON text cut off anywhere, at the last point where it was
 * complete. Returns undefined when nothing usable has arrived yet.
 */
export const closeJson = (text: string): unknown => {
  const stack: Array<string> = []
  const cuts: Array<{ readonly at: number; readonly stack: ReadonlyArray<string> }> = []
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === "\"") inString = false
      continue
    }
    if (c === "\"") inString = true
    else if (c === "{" || c === "[") {
      stack.push(c === "{" ? "}" : "]")
      cuts.push({ at: i + 1, stack: [...stack] })
    } else if (c === "}" || c === "]") {
      stack.pop()
      cuts.push({ at: i + 1, stack: [...stack] })
    } else if (c === ",") cuts.push({ at: i, stack: [...stack] })
  }
  const close = (s: ReadonlyArray<string>) => [...s].reverse().join("")
  const attempts = [text + (inString ? "\"" : "") + close(stack), ...cuts.reverse().map((c) => text.slice(0, c.at) + close(c.stack))]
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt)
    } catch {
      // try an earlier cut
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Card

export interface Decoded {
  readonly widget: Ir.Widget
  readonly warnings: ReadonlyArray<string>
}

/** Card JSON (object or text) → widget plus the warnings for what was dropped. */
export const read = (source: unknown, options: DecodeOptions = {}): Decoded | Adapters.AdapterError => {
  const partial = options.partial === true
  const fail = (message: string, cause?: unknown) =>
    new Adapters.AdapterError({ adapter: "adaptive-cards", message, ...(cause === undefined ? {} : { cause }) })
  let json = source
  if (Predicate.isString(source)) {
    try {
      json = JSON.parse(source)
    } catch (cause) {
      if (!partial) return fail("Card is not valid JSON", cause)
      json = closeJson(source) ?? {}
    }
  }
  if (
    partial && Predicate.isObject(json) &&
    (!("type" in json) || (Predicate.isString(json.type) && "AdaptiveCard".startsWith(json.type)))
  ) json = { ...json, type: "AdaptiveCard" }
  const card = asCard(json)
  if (Option.isNone(card)) return fail("Not an Adaptive Card (expected an object with type \"AdaptiveCard\")")
  const ctx: Ctx = { partial, warnings: [] }
  const main = vertical(ctx, card.value.body ?? [], card.value.verticalContentAlignment)
  const actions = (card.value.actions ?? []).flatMap((a): Array<Node> => {
    const b = toAction(ctx, a)
    return b ? [{ _tag: "Button", label: b.label, action: b.action }] : []
  })
  const root: Node = actions.length === 0
    ? main ?? { _tag: "Stack", direction: "vertical", children: [] }
    : { _tag: "Stack", direction: "vertical", children: [...(main ? [main] : []), ...actions] }
  try {
    const widget = new Ir.Widget({
      id: options.id ?? "adaptive-card",
      title: options.title ?? card.value.fallbackText ?? "",
      size: options.size ?? "medium",
      root
    })
    return { widget, warnings: ctx.warnings }
  } catch (cause) {
    return fail("Card decoded into an invalid widget", cause)
  }
}

export const decode = Effect.fnUntraced(function*(source: unknown, options: DecodeOptions = {}) {
  const result = read(source, options)
  if (Predicate.isTagged(result, "AdapterError")) return yield* result
  for (const w of result.warnings) yield* Effect.logWarning(`adaptive-cards: ${w}`)
  return result.widget
})

export const AdaptiveCardsInput: Adapters.InputAdapter = {
  name: "adaptive-cards",
  decode: (source, options) => decode(source, options?.partial === undefined ? {} : { partial: options.partial })
}
