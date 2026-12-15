/**
 * IR → Raycast widget templates.
 *
 * Raycast widgets aren't free layout: a widget returns exactly one template
 * (`Widget.Stats`, `Widget.Gauges`, `Widget.Charts`, `Widget.List`,
 * `Widget.Status`, plus `Media` and `Timer` we don't target), and Raycast lays
 * it out for the width the user picks. So instead of drawing the tree we *read*
 * it: flatten it into semantic entries (stats, gauges, ranges, charts, list
 * items, text groups, buttons), pick the template that fits the dominant
 * content, and convert what else fits into that template's items. Whatever
 * can't be expressed is listed in `losses`. See docs/raycast.md for the table.
 *
 * `toRaycast` is pure and returns plain JSON; the generated extension turns it
 * into JSX (packages/raycast/template/omniwidget.tsx).
 */
import { Effect } from "effect"
import { type Adapters, Fidelity, type Ir, State } from "@omniwidget/core"

/** Raycast `Color` enum values (`Color.Green === "raycast-green"`); any string is a valid `Color.Raw` too. */
export type RaycastColor =
  | "raycast-blue"
  | "raycast-green"
  | "raycast-orange"
  | "raycast-red"
  | "raycast-secondary-text"

export type RaycastAction =
  | { readonly kind: "OpenInBrowser"; readonly title: string; readonly url: string }
  | { readonly kind: "CopyToClipboard"; readonly title: string; readonly content: string }
  /** Widget-local state: the extension runs `State.apply` in an `Action`'s `onAction` and re-maps with the new values. */
  | { readonly kind: "SetState"; readonly title: string; readonly set: Ir.SetState }

export type RaycastText = string | { readonly value: string; readonly color: RaycastColor }

export interface RaycastAccessory {
  readonly text: RaycastText
  readonly tooltip?: string
}

export interface StatsItem {
  readonly id: string
  readonly title: string
  readonly value: string
  readonly fraction?: number
  readonly color?: RaycastColor
  readonly tooltip?: string
  readonly isStale?: boolean
  readonly actions?: ReadonlyArray<RaycastAction>
}

export interface GaugesItem {
  readonly id: string
  readonly title: string
  readonly subtitle?: string
  readonly value?: string
  readonly fraction?: number
  readonly color?: RaycastColor
  readonly tooltip?: string
  readonly isStale?: boolean
  readonly actions?: ReadonlyArray<RaycastAction>
}

export interface ChartsItem {
  readonly id: string
  readonly title: string
  readonly points: ReadonlyArray<number | null>
  readonly accessories?: ReadonlyArray<RaycastAccessory>
  readonly actions?: ReadonlyArray<RaycastAction>
}

export interface ListItem {
  readonly id: string
  readonly title: string
  readonly subtitle?: RaycastText
  readonly accessories?: ReadonlyArray<RaycastAccessory>
  readonly icon?: string
  readonly actions?: ReadonlyArray<RaycastAction>
}

export interface EmptyState {
  readonly title: string
  readonly subtitle?: string
}

interface CardBase {
  /** Card-level actions (from `Button` nodes); the first is the primary action. */
  readonly actions: ReadonlyArray<RaycastAction>
  /** What the IR said that this card can't show, in plain words. */
  readonly losses: ReadonlyArray<string>
}

export type RaycastCard =
  | CardBase & { readonly template: "Stats"; readonly emptyState: EmptyState; readonly items: ReadonlyArray<StatsItem> }
  | CardBase & {
    readonly template: "Gauges"
    readonly variant: "ring"
    readonly emptyState: EmptyState
    readonly items: ReadonlyArray<GaugesItem>
  }
  | CardBase & { readonly template: "Charts"; readonly emptyState: EmptyState; readonly items: ReadonlyArray<ChartsItem> }
  | CardBase & {
    readonly template: "List"
    readonly layout: "tiles" | "rows"
    readonly emptyState: EmptyState
    readonly items: ReadonlyArray<ListItem>
  }
  | CardBase & { readonly template: "Status"; readonly title: string; readonly subtitle?: string }

export type RaycastTemplate = RaycastCard["template"]

/** Every Raycast template takes at most twelve items. */
export const MAX_ITEMS = 12

/**
 * What the Raycast adapter can express. `Image`, `Html` and `Raster` are left
 * out: no template has a free image or web slot, so `Fidelity.lower` drops them
 * (there's no `Raster` either, so nothing is wrapped for snapshotting).
 */
export const capabilities: Fidelity.Capabilities = {
  nodes: new Set<Ir.NodeTag>(["Stack", "Text", "Stat", "Gauge", "Chart", "List", "Range", "Badge", "Button"])
}

export interface Options {
  /** Mark readings as out of date (e.g. sample data shown after `load` failed). */
  readonly stale?: boolean
  /** Tooltip explaining why readings are stale. */
  readonly staleNote?: string
  /** Widget-local state values to draw (default: the widget's defaults). */
  readonly state?: State.Values
}

// ---------------------------------------------------------------------------
// Reading the tree into entries

type TextStyle = NonNullable<typeof Ir.Text.Type["style"]> | "badge"
interface Line {
  readonly text: string
  readonly style: TextStyle
  readonly tone?: Ir.Tone
}

type Entry =
  | { readonly kind: "stat"; readonly label: string; readonly value: string; readonly tone?: Ir.Tone; readonly notes: ReadonlyArray<string> }
  | { readonly kind: "gauge"; readonly node: typeof Ir.Gauge.Type }
  | { readonly kind: "range"; readonly node: typeof Ir.Range.Type }
  | { readonly kind: "chart"; readonly node: typeof Ir.Chart.Type }
  | { readonly kind: "list"; readonly node: typeof Ir.List.Type; readonly heading?: string }
  | { readonly kind: "text"; readonly lines: ReadonlyArray<Line> }
  | { readonly kind: "button"; readonly node: typeof Ir.Button.Type }

const RANK: Record<TextStyle, number> = { display: 5, title: 4, headline: 3, badge: 2, mono: 1, body: 1, caption: 0 }

/** A Text, a Badge, or a horizontal row of Texts (e.g. "4:42" + "PM") read as one line. */
const asLine = (node: Ir.Node): Line | undefined => {
  switch (node._tag) {
    case "Text":
      return { text: node.text, style: node.style ?? "body", ...(node.tone ? { tone: node.tone } : {}) }
    case "Badge":
      return { text: node.label, style: "badge", ...(node.tone ? { tone: node.tone } : {}) }
    case "Stack": {
      if (node.direction !== "horizontal" || node.children.length === 0) return undefined
      const lines = node.children.map(asLine)
      if (lines.some((l) => l === undefined || l.style === "badge")) return undefined
      const ls = lines as ReadonlyArray<Line>
      const strongest = ls.reduce((a, b) => (RANK[b.style] > RANK[a.style] ? b : a))
      return {
        text: ls.map((l) => l.text).join(" "),
        style: strongest.style,
        ...(strongest.tone ? { tone: strongest.tone } : {})
      }
    }
    default:
      return undefined
  }
}

const isLabel = (l: Line) => l.style !== "badge" && (l.tone === "muted" || l.style === "caption")
const isValue = (l: Line) =>
  (l.style === "display" || l.style === "title" || l.style === "headline") && l.tone !== "muted"

/**
 * Flattens a (lowered) tree in document order. Inside a stack, a label line
 * (muted or caption) directly followed by a value line (display/title/headline)
 * becomes a stat — the dialect's "small label over big number" idiom — and
 * label-like lines right after it become its notes. Other consecutive lines in
 * a stack form one text group.
 */
const read = (node: Ir.Node): Array<Entry> => {
  if (node._tag !== "Stack") {
    const line = asLine(node)
    if (line) return [{ kind: "text", lines: [line] }]
    switch (node._tag) {
      case "Stat":
        return [{ kind: "stat", label: node.label, value: node.value, ...(node.tone ? { tone: node.tone } : {}), notes: node.delta ? [node.delta] : [] }]
      case "Gauge":
        return [{ kind: "gauge", node }]
      case "Range":
        return [{ kind: "range", node }]
      case "Chart":
        return [{ kind: "chart", node }]
      case "List":
        return [{ kind: "list", node }]
      case "Button":
        return [{ kind: "button", node }]
      default:
        return []
    }
  }
  const asRow = asLine(node)
  if (asRow) return [{ kind: "text", lines: [asRow] }]

  const out: Array<Entry> = []
  let group: Array<Line> = []
  const flush = () => {
    if (group.length) out.push({ kind: "text", lines: group })
    group = []
  }
  const kids = node.children
  for (let i = 0; i < kids.length; i++) {
    const line = asLine(kids[i]!)
    if (!line) {
      flush()
      out.push(...read(kids[i]!))
      continue
    }
    const next = kids[i + 1] && asLine(kids[i + 1]!)
    if (isLabel(line) && next && isValue(next)) {
      flush()
      const notes: Array<string> = []
      let j = i + 2
      for (; j < kids.length; j++) {
        const after = asLine(kids[j]!)
        const afterNext = kids[j + 1] && asLine(kids[j + 1]!)
        if (!after || !isLabel(after) || (afterNext && isValue(afterNext))) break
        notes.push(after.text)
      }
      out.push({ kind: "stat", label: line.text, value: next.text, ...(next.tone ? { tone: next.tone } : {}), notes })
      i = j - 1
      continue
    }
    group.push(line)
  }
  flush()
  return out
}

/** A lone heading right before a list is that list's heading. */
const attachHeadings = (entries: ReadonlyArray<Entry>): Array<Entry> => {
  const out: Array<Entry> = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    // Buttons between a heading and its list (‹ › paging) become card actions anyway.
    let j = i + 1
    while (entries[j]?.kind === "button") j++
    const next = entries[j]
    if (
      e.kind === "text" && e.lines.length === 1 && next?.kind === "list" &&
      (e.lines[0]!.style === "title" || e.lines[0]!.style === "headline")
    ) {
      out.push(...entries.slice(i + 1, j), { ...next, heading: e.lines[0]!.text })
      i = j
      continue
    }
    out.push(e)
  }
  return out
}

// ---------------------------------------------------------------------------
// Converting entries into items

const TONE: Partial<Record<Ir.Tone, RaycastColor>> = {
  accent: "raycast-blue",
  success: "raycast-green",
  warning: "raycast-orange",
  danger: "raycast-red",
  muted: "raycast-secondary-text"
}
const color = (tone: Ir.Tone | undefined) => (tone ? TONE[tone] : undefined)
const colored = (text: string, tone: Ir.Tone | undefined): RaycastText => {
  const c = color(tone)
  return c ? { value: text, color: c } : text
}
const withKey = <K extends string, V>(key: K, value: V | undefined) =>
  (value === undefined || value === "" ? {} : { [key]: value }) as { [P in K]?: V }

const percent = (f: number) => `${Math.round(f * 100)}%`
const clamp = (f: number) => Math.min(1, Math.max(0, f))

/**
 * A Range read as one reading: with a marker, how far the marker is through
 * the highlighted (`high`) spans' window — "how far through the day"; without
 * one, how much of the track the highlighted spans cover.
 */
export const rangeFraction = (r: typeof Ir.Range.Type): number => {
  const high = r.spans.filter((s) => s.emphasis === "high")
  const spans = high.length ? high : r.spans
  if (spans.length === 0) return r.marker ?? 0
  if (r.marker === undefined) return clamp(spans.reduce((n, s) => n + Math.max(0, s.to - s.from), 0))
  const from = Math.min(...spans.map((s) => s.from))
  const to = Math.max(...spans.map((s) => s.to))
  return to > from ? clamp((r.marker - from) / (to - from)) : r.marker >= to ? 1 : 0
}
const rangeLabel = (r: typeof Ir.Range.Type) =>
  r.labels?.length ? [...r.labels].sort((a, b) => a.at - b.at).map((l) => l.text).join(" – ") : undefined

/** An action title for a state button: its label, unless that's only a glyph such as "‹". */
const stateTitle = (label: string, a: Ir.SetState) =>
  /[\p{L}\p{N}]/u.test(label)
    ? label
    : a.op === "inc"
    ? `Next ${a.name}`
    : a.op === "dec"
    ? `Previous ${a.name}`
    : a.op === "toggle"
    ? `Toggle ${a.name}`
    : `Show ${String(a.value)}`

const toAction = (label: string, a: Ir.Action, losses: Array<string>, vars?: ReadonlyArray<Ir.StateVar>, values?: State.Values): RaycastAction | undefined => {
  switch (a._tag) {
    case "SetState":
      // Buttons that would change nothing (first page's ‹, the current tab) are left out.
      return State.isNoop(vars, values ?? {}, a) ? undefined : { kind: "SetState", title: stateTitle(label, a), set: a }
    case "OpenUrl":
      return { kind: "OpenInBrowser", title: label || "Open", url: a.url }
    case "Prompt":
      return { kind: "CopyToClipboard", title: label ? `Copy Prompt: ${label}` : "Copy Prompt", content: a.text }
    case "Run":
      losses.push(`Run action "${label || a.command}" omitted (widgets don't run shell commands)`)
      return undefined
  }
}

/** Stable, unique ids from titles (Raycast asks for ids that aren't array indexes). */
const idMaker = () => {
  const seen = new Map<string, number>()
  return (title: string) => {
    const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item"
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base}-${n}`
  }
}

const countTags = (node: Ir.Node, into: Map<Ir.NodeTag, number>): Map<Ir.NodeTag, number> => {
  into.set(node._tag, (into.get(node._tag) ?? 0) + 1)
  if (node._tag === "Stack") node.children.forEach((c) => countTags(c, into))
  if (node._tag === "Raster") countTags(node.of, into)
  return into
}

const vectorsOf = (node: Ir.Node): ReadonlyArray<Ir.Vector> =>
  node._tag === "Vector" ? [node] : node._tag === "Stack" ? node.children.flatMap(vectorsOf) : node._tag === "Raster" ? vectorsOf(node.of) : []

const chooseTemplate = (entries: ReadonlyArray<Entry>): RaycastTemplate => {
  const n = (k: Entry["kind"]) => entries.filter((e) => e.kind === k).length
  if (n("list") > 0) return "List"
  if (n("chart") > 0) return "Charts"
  if (n("gauge") + n("range") > n("stat")) return "Gauges"
  if (n("stat") + n("gauge") + n("range") > 0) return "Stats"
  return "Status"
}

const lineText = (lines: ReadonlyArray<Line>) => lines.map((l) => l.text).join(" · ")

/** IR widget → a Raycast card description (template + props), plain JSON. */
export const toRaycast = (stateful: Ir.Widget, options: Options = {}): RaycastCard => {
  const losses: Array<string> = []
  // State: draw the current values; SetState buttons stay as callback actions.
  const vars = stateful.state
  const values = State.normalize(vars, options.state)
  const widget = State.resolve(stateful, values, { actions: "keep" })
  const tags = countTags(widget.root, new Map())
  for (const [tag, n] of tags) {
    if (tag === "Vector") continue
    if (!capabilities.nodes.has(tag) && tag !== "Raster") losses.push(`${n} ${tag} node${n === 1 ? "" : "s"} dropped (no template can show ${tag})`)
  }
  for (const v of vectorsOf(widget.root)) {
    losses.push(`vector graphic${v.label ? ` "${v.label}"` : ""} dropped (Raycast templates can't draw vector graphics)`)
  }
  if (tags.has("Raster")) losses.push("Raster nodes dropped (Raycast templates can't show snapshots)")
  if (widget.appearance) losses.push("appearance colours ignored (Raycast themes cards itself)")

  const lowered = Fidelity.lower(widget.root, capabilities)
  const entries = lowered ? attachHeadings(read(lowered)) : []
  const template = chooseTemplate(entries)
  const actions: Array<RaycastAction> = []
  const id = idMaker()
  const stale = options.stale ? { isStale: true } : {}
  const staleNote = options.stale ? options.staleNote : undefined
  const emptyState: EmptyState = { title: widget.title || widget.id, subtitle: "Nothing to show yet" }

  const itemActions = (label: string, a: Ir.Action | undefined) => {
    const act = a && toAction(label, a, losses, vars, values)
    return act ? { actions: [act] } : {}
  }
  const tooltip = (...parts: ReadonlyArray<string | undefined>) => {
    const t = parts.filter((p): p is string => !!p).join(" · ")
    return t ? { tooltip: t } : {}
  }
  for (const e of entries) {
    if (e.kind === "button") {
      const a = toAction(e.node.label, e.node.action, losses, vars, values)
      if (a) actions.push(a)
    }
  }
  const content = entries.filter((e) => e.kind !== "button")
  const cap = <A>(items: Array<A>): Array<A> => {
    if (items.length > MAX_ITEMS) losses.push(`${items.length - MAX_ITEMS} item(s) past Raycast's limit of ${MAX_ITEMS} dropped`)
    return items.slice(0, MAX_ITEMS)
  }

  switch (template) {
    case "Status": {
      const lines = content.flatMap((e) => (e.kind === "text" ? e.lines : []))
      if (lines.length === 0) return { template, title: widget.title || widget.id, actions, losses }
      const main = lines.reduce((a, b) => (RANK[b.style] > RANK[a.style] ? b : a))
      const rest = lines.filter((l) => l !== main)
      return { template, title: main.text, ...withKey("subtitle", lineText(rest)), actions, losses }
    }

    case "List": {
      const items: Array<ListItem> = []
      for (const e of content) {
        switch (e.kind) {
          case "list":
            if (e.heading) losses.push(`list heading "${e.heading}" dropped (Raycast list cards have no sections)`)
            for (const it of e.node.items) {
              items.push({
                id: id(it.title),
                title: it.title,
                ...withKey("subtitle", it.subtitle),
                ...(it.accessory ? { accessories: [{ text: it.accessory }] } : {}),
                ...withKey("icon", it.icon),
                ...itemActions(it.title, it.action)
              })
            }
            break
          case "stat":
            items.push({
              id: id(e.label),
              title: e.label,
              ...withKey("subtitle", e.notes.join(" · ")),
              accessories: [{ text: colored(e.value, e.tone) }]
            })
            break
          case "gauge":
            items.push({ id: id(e.node.label ?? "gauge"), title: e.node.label ?? widget.title, accessories: [{ text: colored(percent(e.node.value), e.node.tone) }] })
            break
          case "range": {
            const title = rangeLabel(e.node) ?? widget.title
            items.push({ id: id(title), title, accessories: [{ text: percent(rangeFraction(e.node)) }] })
            break
          }
          case "text": {
            const words = e.lines.filter((l) => l.style !== "badge")
            const badges = e.lines.filter((l) => l.style === "badge")
            const [first, ...rest] = words.length ? words : badges
            if (!first) break
            items.push({
              id: id(first.text),
              title: first.text,
              ...withKey("subtitle", lineText(words.length ? rest : [])),
              ...(words.length && badges.length ? { accessories: badges.map((b) => ({ text: colored(b.text, b.tone ?? "accent") })) } : {})
            })
            break
          }
          case "chart":
            losses.push(`chart "${e.node.label ?? "untitled"}" dropped (a list card can't draw charts)`)
            break
        }
      }
      const capped = cap(items)
      return { template, layout: capped.length > 4 ? "rows" : "tiles", emptyState, items: capped, actions, losses }
    }

    case "Stats":
    case "Gauges": {
      type Item = StatsItem | GaugesItem
      const items: Array<Item> = []
      const pendingNotes: Array<string> = []
      const note = (text: string) => {
        const last = items[items.length - 1]
        if (last) items[items.length - 1] = { ...last, tooltip: last.tooltip ? `${last.tooltip} · ${text}` : text }
        else pendingNotes.push(text)
      }
      const push = (item: Item) => {
        items.push(pendingNotes.length ? { ...item, tooltip: [...pendingNotes, item.tooltip].filter(Boolean).join(" · ") } : item)
        pendingNotes.length = 0
      }
      for (const e of content) {
        switch (e.kind) {
          case "stat":
            push(template === "Stats"
              ? { id: id(e.label), title: e.label, value: e.value, ...tooltip(...e.notes, staleNote), ...stale }
              : { id: id(e.label), title: e.label, value: e.value, ...withKey("subtitle", e.notes.join(" · ")), ...tooltip(staleNote), ...stale })
            if (template === "Stats" && e.tone && e.tone !== "default") losses.push(`tone of "${e.label}" dropped (stats only colour rings)`)
            break
          case "gauge": {
            const title = e.node.label ?? widget.title
            if (e.node.variant === "bar" && template === "Gauges") losses.push(`bar gauge "${title}" drawn as a ring`)
            push({
              id: id(title),
              title,
              value: percent(e.node.value),
              fraction: e.node.value,
              ...withKey("color", color(e.node.tone)),
              ...tooltip(staleNote),
              ...stale
            })
            break
          }
          case "range": {
            const label = rangeLabel(e.node)
            const title = template === "Gauges" ? widget.title : (label ?? widget.title)
            const f = rangeFraction(e.node)
            push({
              id: id(title),
              title,
              value: percent(f),
              fraction: f,
              ...(template === "Gauges" ? withKey("subtitle", label) : {}),
              ...tooltip(staleNote),
              ...stale
            })
            break
          }
          case "text":
            note(lineText(e.lines))
            break
          case "chart":
          case "list":
            losses.push(`${e.kind} dropped (no room in a ${template} card)`)
            break
        }
      }
      if (pendingNotes.length) losses.push(`text "${pendingNotes.join(" · ")}" dropped`)
      const capped = cap(items)
      return template === "Stats"
        ? { template, emptyState, items: capped as Array<StatsItem>, actions, losses }
        : { template, variant: "ring", emptyState, items: capped as Array<GaugesItem>, actions, losses }
    }

    case "Charts": {
      const items: Array<ChartsItem> = []
      const pending: Array<RaycastAccessory> = []
      const accessory = (a: RaycastAccessory) => {
        const last = items[items.length - 1]
        if (last) items[items.length - 1] = { ...last, accessories: [...(last.accessories ?? []), a] }
        else pending.push(a)
      }
      for (const e of content) {
        switch (e.kind) {
          case "chart": {
            const c = e.node
            const title = c.label ?? widget.title
            if (c.kind !== "line") losses.push(`${c.kind} chart "${title}" drawn as a line (Raycast charts are line charts)`)
            if (c.xLabels?.length || c.yAxis || c.threshold) {
              losses.push(`axis labels, gridlines and threshold of chart "${title}" dropped (Raycast charts are sparklines)`)
            }
            // Every series is its own chart; a named primary series puts its name after the title.
            const series = [{ name: c.name, points: c.points }, ...(c.series ?? [])]
            series.forEach((s, k) => {
              const t = series.length > 1 ? `${title} · ${s.name ?? `series ${k + 1}`}` : title
              items.push({ id: id(t), title: t, points: s.points, ...(k === 0 && pending.length ? { accessories: pending.splice(0) } : {}) })
            })
            break
          }
          case "stat":
            accessory({ text: colored(e.value, e.tone), tooltip: e.label })
            break
          case "gauge":
            accessory({ text: colored(percent(e.node.value), e.node.tone), ...withKey("tooltip", e.node.label) })
            break
          case "range":
            accessory({ text: percent(rangeFraction(e.node)), ...withKey("tooltip", rangeLabel(e.node)) })
            break
          case "text":
            losses.push(`text "${lineText(e.lines)}" dropped (chart cards only show titles and accessories)`)
            break
          case "list":
            break
        }
      }
      return { template, emptyState, items: cap(items), actions, losses }
    }
  }
}

/** Output adapter: lowers and maps; the card is plain JSON a Raycast extension renders. */
export const RaycastOutput: Adapters.OutputAdapter<RaycastCard> = {
  name: "raycast",
  capabilities,
  render: (widget) => Effect.sync(() => toRaycast(widget))
}
