/**
 * The canonical widget IR. Every input adapter decodes into it and every
 * output adapter renders from it.
 *
 * Fidelity levels:
 *  1. Template nodes (Stack, Text, Stat, Gauge, Chart, List, Image, Badge, Button)
 *     map onto Raycast's Widget API, SwiftUI/WidgetKit and Adaptive Cards.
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

export const Chart = Schema.TaggedStruct("Chart", {
  kind: Schema.Literals(["line", "bar"]),
  label: Schema.optionalKey(Schema.String),
  points: Schema.Array(Schema.NullOr(Schema.Finite))
})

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
  Range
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
  /** Widget-local state variables, with unique names. */
  state: Schema.optionalKey(Schema.Array(StateVar).check(Schema.makeFilter((vars) =>
    new Set(vars.map((v) => v.name)).size === vars.length ? undefined : "state variable names must be unique"
  ))),
  root: Node
}) {}

export const decodeWidget = Schema.decodeUnknownEffect(Widget)
