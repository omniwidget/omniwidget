/**
 * The canonical widget IR. Every input adapter decodes into it and every
 * output adapter renders from it.
 *
 * Fidelity levels:
 *  1. Template nodes (Stack, Text, Stat, Gauge, Chart, List, Image, Badge, Button)
 *     map onto Raycast's Widget API, SwiftUI/WidgetKit and Adaptive Cards.
 *     `Vector` (a safe SVG subset) is drawn natively too.
 *  2. `Html` holds web content only a web view can draw.
 *  3. `Raster` marks a node an output could not draw, to be replaced by an
 *     image snapshot of it (see Fidelity.ts).
 */
import { Schema } from "effect"

export const Tone = Schema.Literals(["default", "muted", "accent", "success", "warning", "danger"])
export type Tone = typeof Tone.Type

// ---------------------------------------------------------------------------
// Widget-local state (see docs/ir.md, "State"). Every variable has a small,
// finite domain, so every surface can implement it: re-render with new values
// (SwiftUI, Raycast, WidgetKit via App Intents) or pre-render each value and
// switch between them (web radio inputs, Adaptive Cards ToggleVisibility).

/** A state variable name: letters, digits, `_`; not starting with a digit. */
export const StateName = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/))
export const StateValue = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])
export type StateValue = typeof StateValue.Type

/** Most values a number variable may take (`max - min + 1`), and most options of a string variable. */
export const MAX_STATE_VALUES = 64

export const NumberState = Schema.Struct({
  name: StateName,
  type: Schema.Literal("number"),
  /** Integers; inclusive bounds. */
  default: Schema.Int,
  min: Schema.Int,
  max: Schema.Int
}).check(Schema.makeFilter((s) =>
  s.min > s.max
    ? `min ${s.min} is above max ${s.max}`
    : s.max - s.min + 1 > MAX_STATE_VALUES
    ? `at most ${MAX_STATE_VALUES} values`
    : s.default < s.min || s.default > s.max
    ? `default ${s.default} is outside ${s.min}…${s.max}`
    : undefined
))
export const StringState = Schema.Struct({
  name: StateName,
  type: Schema.Literal("string"),
  default: Schema.String,
  options: Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_STATE_VALUES), Schema.isUnique())
}).check(Schema.makeFilter((s) => (s.options.includes(s.default) ? undefined : `default "${s.default}" is not an option`)))
export const BooleanState = Schema.Struct({
  name: StateName,
  type: Schema.Literal("boolean"),
  default: Schema.Boolean
})
export const StateVar = Schema.Union([NumberState, StringState, BooleanState])
export type StateVar = typeof StateVar.Type

export const Action = Schema.Union([
  Schema.TaggedStruct("OpenUrl", { url: Schema.String }),
  /** Sends text to the agent as if the user typed it (Claude's sendPrompt). */
  Schema.TaggedStruct("Prompt", { text: Schema.String }),
  Schema.TaggedStruct("Run", { command: Schema.String }),
  /**
   * Changes a widget state variable: `set` to `value`, `inc`/`dec` by one
   * (clamped to the bounds), `toggle` a boolean. Local to the widget: no
   * network, no agent.
   */
  Schema.TaggedStruct("SetState", {
    name: StateName,
    op: Schema.Literals(["set", "inc", "dec", "toggle"]),
    value: Schema.optionalKey(StateValue)
  })
])
export type SetState = Extract<typeof Action.Type, { _tag: "SetState" }>

/** Shown only while state variable `name` equals `equals`. */
export const Condition = Schema.Struct({ name: StateName, equals: StateValue })
export type Condition = typeof Condition.Type

/** Shows items `[value × size, (value + 1) × size)` where `value` is number variable `name`. */
export const Paging = Schema.Struct({ name: StateName, size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) })
export type Paging = typeof Paging.Type
export type Action = typeof Action.Type

export const Text = Schema.TaggedStruct("Text", {
  text: Schema.String,
  style: Schema.optionalKey(Schema.Literals(["display", "title", "headline", "body", "caption", "mono"])),
  tone: Schema.optionalKey(Tone)
})

export const Stat = Schema.TaggedStruct("Stat", {
  label: Schema.String,
  value: Schema.String,
  delta: Schema.optionalKey(Schema.String),
  tone: Schema.optionalKey(Tone)
})

export const Gauge = Schema.TaggedStruct("Gauge", {
  label: Schema.optionalKey(Schema.String),
  /** Fraction from 0 to 1. */
  value: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  variant: Schema.optionalKey(Schema.Literals(["ring", "bar"])),
  tone: Schema.optionalKey(Tone)
})

const Points = Schema.Array(Schema.NullOr(Schema.Finite))

/** One more data series of a chart, drawn after the primary `points`. */
export const ChartSeries = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  points: Points,
  tone: Schema.optionalKey(Tone)
})

/**
 * A small chart. `points` is the primary series (`null` = a gap); `series`
 * adds more (several lines or areas; grouped bars). A line or area is scaled
 * between its lowest and highest value, bars stand on zero; `min`/`max`
 * widen that range. Everything but `kind` and `points` is optional, so older
 * charts are still valid.
 */
export const Chart = Schema.TaggedStruct("Chart", {
  kind: Schema.Literals(["line", "bar", "area"]),
  label: Schema.optionalKey(Schema.String),
  points: Points,
  /** Legend name of the primary series. */
  name: Schema.optionalKey(Schema.String),
  /** Colour of the primary series (default: the foreground). */
  tone: Schema.optionalKey(Tone),
  series: Schema.optionalKey(Schema.Array(ChartSeries).check(Schema.isMaxLength(7))),
  /** Labels along the x axis, one per point; empty strings are skipped. */
  xLabels: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Show gridlines and value labels (lowest, middle, highest) on the y axis. */
  yAxis: Schema.optionalKey(Schema.Boolean),
  /** A horizontal rule at `value`, e.g. a goal or a limit. */
  threshold: Schema.optionalKey(Schema.Struct({
    value: Schema.Finite,
    label: Schema.optionalKey(Schema.String),
    tone: Schema.optionalKey(Tone)
  })),
  min: Schema.optionalKey(Schema.Finite),
  max: Schema.optionalKey(Schema.Finite)
})
export type Chart = typeof Chart.Type

export const ListItem = Schema.Struct({
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
  accessory: Schema.optionalKey(Schema.String),
  icon: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(Action)
})
export const List = Schema.TaggedStruct("List", {
  items: Schema.Array(ListItem),
  page: Schema.optionalKey(Paging)
})

export const Image = Schema.TaggedStruct("Image", {
  src: Schema.String,
  alt: Schema.optionalKey(Schema.String)
})

export const Badge = Schema.TaggedStruct("Badge", {
  label: Schema.String,
  tone: Schema.optionalKey(Tone)
})

export const Button = Schema.TaggedStruct("Button", {
  label: Schema.String,
  action: Action
})

export const Html = Schema.TaggedStruct("Html", { html: Schema.String })

// ---------------------------------------------------------------------------
// Vector graphics: a safe, normalized SVG subset every renderer draws natively
// (SwiftUI Canvas, web SVG). The HTML dialect converts an <svg> into this when
// everything in it is inside the subset (Svg.ts); no markup survives.

/** A colour a vector shape is painted with: a literal sRGB colour or one that follows the widget. */
export const VectorColor = Schema.Union([
  /** `#rrggbb` or `#rrggbbaa`, lowercase. */
  Schema.TaggedStruct("Color", { color: Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}([0-9a-f]{2})?$/)) }),
  /** A widget colour: a tone (`default` is the foreground, i.e. `currentColor`) or the background. */
  Schema.TaggedStruct("Tone", { tone: Schema.Literals(["default", "muted", "accent", "success", "warning", "danger", "background"]) })
])
export type VectorColor = typeof VectorColor.Type

export const GradientStop = Schema.Struct({
  offset: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  color: VectorColor,
  opacity: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })))
})
const Stops = Schema.Array(GradientStop).check(Schema.isMinLength(1), Schema.isMaxLength(16))

/** How a shape is filled or stroked. Gradient coordinates are in viewBox units. */
export const Paint = Schema.Union([
  ...VectorColor.members,
  Schema.TaggedStruct("Linear", { x1: Schema.Finite, y1: Schema.Finite, x2: Schema.Finite, y2: Schema.Finite, stops: Stops }),
  Schema.TaggedStruct("Radial", { cx: Schema.Finite, cy: Schema.Finite, r: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)), stops: Stops })
])
export type Paint = typeof Paint.Type

/** Most drawing commands in one Vector; bigger drawings stay `Html`. */
export const MAX_VECTOR_ITEMS = 400
export const MAX_PATH_LENGTH = 65_536

/**
 * Normalized path data: absolute `M x y`, `L x y`, `Q x1 y1 x y`,
 * `C x1 y1 x2 y2 x y` and `Z`, single spaces, plain decimal numbers.
 * Arcs, shorthands and relative commands are converted when parsing.
 */
export const isPathData = (d: string): boolean => {
  if (d.length > MAX_PATH_LENGTH) return false
  const tokens = d.split(" ")
  const arity: Record<string, number> = { M: 2, L: 2, Q: 4, C: 6, Z: 0 }
  let i = 0
  while (i < tokens.length) {
    const n = arity[tokens[i]!]
    if (n === undefined || (i === 0 && tokens[i] !== "M")) return false
    for (let k = 1; k <= n; k++) if (!/^-?\d+(\.\d+)?$/.test(tokens[i + k] ?? "")) return false
    i += n + 1
  }
  return tokens.length > 0
}
export const PathData = Schema.String.check(Schema.makeFilter((d) => (isPathData(d) ? undefined : "normalized path data (M, L, Q, C, Z)")))

export const VectorPath = Schema.TaggedStruct("Path", {
  d: PathData,
  fill: Schema.optionalKey(Paint),
  fillOpacity: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  fillRule: Schema.optionalKey(Schema.Literals(["nonzero", "evenodd"])),
  stroke: Schema.optionalKey(Paint),
  strokeOpacity: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  strokeWidth: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  lineCap: Schema.optionalKey(Schema.Literals(["butt", "round", "square"])),
  lineJoin: Schema.optionalKey(Schema.Literals(["miter", "round", "bevel"])),
  miterLimit: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1))),
  dash: Schema.optionalKey(Schema.Array(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))).check(Schema.isMaxLength(16))),
  dashOffset: Schema.optionalKey(Schema.Finite)
})

/** A line of text at `x`, `y` (the baseline, or the middle/top per `baseline`), in the system font. */
export const VectorText = Schema.TaggedStruct("Text", {
  text: Schema.String.check(Schema.isMaxLength(200)),
  x: Schema.Finite,
  y: Schema.Finite,
  size: Schema.Finite.check(Schema.isGreaterThan(0)),
  weight: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 900 }))),
  anchor: Schema.optionalKey(Schema.Literals(["start", "middle", "end"])),
  baseline: Schema.optionalKey(Schema.Literals(["alphabetic", "middle", "hanging"])),
  fill: Schema.optionalKey(Paint),
  fillOpacity: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  /** An affine matrix `[a, b, c, d, e, f]` (as in SVG) applied to the text. */
  transform: Schema.optionalKey(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]))
})

export const VectorItem = Schema.Union([VectorPath, VectorText])
export type VectorItem = typeof VectorItem.Type

/**
 * Vector graphics (icons, illustrations, diagrams): `items` drawn in order
 * inside `viewBox` (`[x, y, width, height]`), scaled to fit and centred.
 * `width`/`height` are the size in points; without them it fills the width
 * available, keeping its aspect ratio. Groups and transforms are flattened
 * into the paths when parsing.
 */
export const Vector = Schema.TaggedStruct("Vector", {
  viewBox: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite.check(Schema.isGreaterThan(0)), Schema.Finite.check(Schema.isGreaterThan(0))]),
  width: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  height: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  /** Accessibility label (from `aria-label` or `<title>`). */
  label: Schema.optionalKey(Schema.String),
  items: Schema.Array(VectorItem).check(Schema.isMaxLength(MAX_VECTOR_ITEMS))
})
export type Vector = typeof Vector.Type

const Fraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

/**
 * A track with highlighted spans, an optional marker and labels, all placed
 * by fractions 0–1 along it. Day bars, timelines, progress through a window.
 */
export const Range = Schema.TaggedStruct("Range", {
  spans: Schema.Array(Schema.Struct({
    from: Fraction,
    to: Fraction,
    emphasis: Schema.Literals(["low", "high"])
  })),
  marker: Schema.optionalKey(Fraction),
  labels: Schema.optionalKey(Schema.Array(Schema.Struct({ at: Fraction, text: Schema.String })))
})

export interface Stack {
  readonly _tag: "Stack"
  readonly direction: "vertical" | "horizontal"
  readonly gap?: number
  /** Cross-axis alignment. */
  readonly align?: "start" | "center" | "end" | "baseline"
  /** "between" spreads children across the main axis. */
  readonly justify?: "start" | "between" | "end"
  /** Drawn only while the condition holds (widget-local state). */
  readonly when?: Condition
  readonly children: ReadonlyArray<Node>
}
export interface Raster {
  readonly _tag: "Raster"
  readonly of: Node
}

export type Node =
  | Stack
  | Raster
  | typeof Text.Type
  | typeof Stat.Type
  | typeof Gauge.Type
  | typeof Chart.Type
  | typeof List.Type
  | typeof Image.Type
  | typeof Badge.Type
  | typeof Button.Type
  | typeof Html.Type
  | typeof Range.Type
  | Vector

export const Node: Schema.Codec<Node> = Schema.Union([
  Schema.TaggedStruct("Stack", {
    direction: Schema.Literals(["vertical", "horizontal"]),
    gap: Schema.optionalKey(Schema.Finite),
    align: Schema.optionalKey(Schema.Literals(["start", "center", "end", "baseline"])),
    justify: Schema.optionalKey(Schema.Literals(["start", "between", "end"])),
    when: Schema.optionalKey(Condition),
    children: Schema.Array(Schema.suspend((): Schema.Codec<Node> => Node))
  }),
  Schema.TaggedStruct("Raster", { of: Schema.suspend((): Schema.Codec<Node> => Node) }),
  Text,
  Stat,
  Gauge,
  Chart,
  List,
  Image,
  Badge,
  Button,
  Html,
  Range,
  Vector
])

export type NodeTag = Node["_tag"]

export const Size = Schema.Literals(["small", "medium", "large", "wide"])
export type Size = typeof Size.Type

export class Widget extends Schema.Class<Widget>("@omniwidget/core/Widget")({
  id: Schema.NonEmptyString,
  title: Schema.String,
  size: Size,
  /** CSS colors; surfaces fall back to their own when absent. */
  appearance: Schema.optionalKey(Schema.Struct({
    background: Schema.optionalKey(Schema.String),
    foreground: Schema.optionalKey(Schema.String)
  })),
  /** Seconds between data refreshes; absent means static. */
  refresh: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  /**
   * How relevant the widget is right now, 0–1 (a countdown near its date, PRs
   * waiting for review). Hosts that rotate widgets (WidgetKit Smart Stacks)
   * use it; others ignore it. Absent means no opinion.
   */
  relevance: Schema.optionalKey(Fraction),
  /** Widget-local state variables, with unique names. */
  state: Schema.optionalKey(Schema.Array(StateVar).check(Schema.makeFilter((vars) =>
    new Set(vars.map((v) => v.name)).size === vars.length ? undefined : "state variable names must be unique"
  ))),
  root: Node
}) {}

export const decodeWidget = Schema.decodeUnknownEffect(Widget)
