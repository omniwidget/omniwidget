/**
 * The slice of the Adaptive Cards schema this package reads and writes.
 *
 * Output is typed loosely (`Element` is a JSON object with a `type`): the
 * official JSON Schema (vendored in test/fixtures) is what checks it. Input
 * is decoded with Effect Schema, one element at a time, so an unknown or
 * malformed element can be dropped (or replaced by its `fallback`) without
 * losing the rest of the card.
 *
 * Spec: https://adaptivecards.io/explorer/ and the versioned JSON schemas in
 * https://github.com/microsoft/AdaptiveCards/tree/main/schemas.
 */
import { Schema } from "effect"

export type Version = "1.5" | "1.6"

export const SCHEMA_URL = "http://adaptivecards.io/schemas/adaptive-card.json"

/** A card element or action as plain JSON. */
export interface Element {
  readonly type: string
  readonly [key: string]: unknown
}

export interface AdaptiveCard {
  readonly type: "AdaptiveCard"
  readonly $schema: string
  readonly version: Version
  readonly body: ReadonlyArray<Element>
  readonly actions?: ReadonlyArray<Element>
  readonly fallbackText?: string
  readonly verticalContentAlignment?: "top" | "center" | "bottom"
  readonly [key: string]: unknown
}

/** `Spacing` values and the points we read them as (default host config). */
export const SPACING_POINTS = {
  none: 0,
  small: 4,
  default: 8,
  medium: 20,
  large: 30,
  extraLarge: 40,
  padding: 16
} as const
export type Spacing = keyof typeof SPACING_POINTS

// ---------------------------------------------------------------------------
// Decoding schemas (input). Enum values are matched case-insensitively by the
// AC renderers, so they are lower-cased before decoding (see Input.ts).
// Children stay `unknown` here and are decoded recursively, element by element.

const Children = Schema.Array(Schema.Unknown)
const common = {
  id: Schema.optionalKey(Schema.String),
  spacing: Schema.optionalKey(Schema.String),
  isVisible: Schema.optionalKey(Schema.Boolean),
  horizontalAlignment: Schema.optionalKey(Schema.String),
  height: Schema.optionalKey(Schema.String),
  fallback: Schema.optionalKey(Schema.Unknown)
}

export const TextBlock = Schema.Struct({
  type: Schema.Literal("TextBlock"),
  text: Schema.String,
  size: Schema.optionalKey(Schema.String),
  weight: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(Schema.String),
  isSubtle: Schema.optionalKey(Schema.Boolean),
  fontType: Schema.optionalKey(Schema.String),
  style: Schema.optionalKey(Schema.String),
  ...common
})

export const RichTextBlock = Schema.Struct({
  type: Schema.Literal("RichTextBlock"),
  inlines: Children,
  ...common
})

export const Container = Schema.Struct({
  type: Schema.Literal("Container"),
  items: Children,
  verticalContentAlignment: Schema.optionalKey(Schema.String),
  selectAction: Schema.optionalKey(Schema.Unknown),
  ...common
})

export const Column = Schema.Struct({
  type: Schema.optionalKey(Schema.Literal("Column")),
  id: Schema.optionalKey(Schema.String),
  items: Schema.optionalKey(Children),
  width: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  style: Schema.optionalKey(Schema.String),
  verticalContentAlignment: Schema.optionalKey(Schema.String),
  minHeight: Schema.optionalKey(Schema.String),
  spacing: Schema.optionalKey(Schema.String),
  isVisible: Schema.optionalKey(Schema.Boolean)
})
export type Column = typeof Column.Type

export const ColumnSet = Schema.Struct({
  type: Schema.Literal("ColumnSet"),
  columns: Schema.optionalKey(Children),
  selectAction: Schema.optionalKey(Schema.Unknown),
  ...common
})

export const FactSet = Schema.Struct({
  type: Schema.Literal("FactSet"),
  facts: Schema.Array(Schema.Struct({ title: Schema.String, value: Schema.String })),
  ...common
})

export const Image = Schema.Struct({
  type: Schema.Literal("Image"),
  url: Schema.String,
  altText: Schema.optionalKey(Schema.String),
  ...common
})

export const ActionSet = Schema.Struct({
  type: Schema.Literal("ActionSet"),
  actions: Children,
  ...common
})

/** Teams-only elements we also read (see docs/adaptive-cards.md). */
export const ProgressBar = Schema.Struct({
  type: Schema.Literal("ProgressBar"),
  value: Schema.optionalKey(Schema.Number),
  max: Schema.optionalKey(Schema.Number),
  color: Schema.optionalKey(Schema.String),
  ...common
})

export const Badge = Schema.Struct({
  type: Schema.Literal("Badge"),
  text: Schema.optionalKey(Schema.String),
  style: Schema.optionalKey(Schema.String),
  ...common
})

const Point = Schema.Struct({ x: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])), y: Schema.Number })
export const ChartLine = Schema.Struct({
  type: Schema.Literal("Chart.Line"),
  title: Schema.optionalKey(Schema.String),
  data: Schema.Array(Schema.Struct({ legend: Schema.optionalKey(Schema.String), values: Schema.Array(Point) })),
  ...common
})
export const ChartVerticalBar = Schema.Struct({
  type: Schema.Literal("Chart.VerticalBar"),
  title: Schema.optionalKey(Schema.String),
  data: Schema.Array(Point),
  ...common
})
export const ChartGauge = Schema.Struct({
  type: Schema.Literal("Chart.Gauge"),
  title: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Number),
  min: Schema.optionalKey(Schema.Number),
  max: Schema.optionalKey(Schema.Number),
  ...common
})

export const KnownElement = Schema.Union([
  TextBlock,
  RichTextBlock,
  Container,
  ColumnSet,
  FactSet,
  Image,
  ActionSet,
  ProgressBar,
  Badge,
  ChartLine,
  ChartVerticalBar,
  ChartGauge
])
export type KnownElement = typeof KnownElement.Type

/** Any element: just a `type`, plus what AC renderers use to skip it. */
export const AnyElement = Schema.Struct({
  type: Schema.String,
  isVisible: Schema.optionalKey(Schema.Boolean),
  fallback: Schema.optionalKey(Schema.Unknown)
})

export const OpenUrl = Schema.Struct({
  type: Schema.Literal("Action.OpenUrl"),
  url: Schema.String,
  title: Schema.optionalKey(Schema.String)
})
export const Submit = Schema.Struct({
  type: Schema.Literals(["Action.Submit", "Action.Execute"]),
  title: Schema.optionalKey(Schema.String),
  verb: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.Unknown)
})
export const KnownAction = Schema.Union([OpenUrl, Submit])
export type KnownAction = typeof KnownAction.Type

export const Card = Schema.Struct({
  type: Schema.Literal("AdaptiveCard"),
  version: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Children),
  actions: Schema.optionalKey(Children),
  fallbackText: Schema.optionalKey(Schema.String),
  verticalContentAlignment: Schema.optionalKey(Schema.String)
})
export type Card = typeof Card.Type

/** `data` we put on Action.Submit / Action.Execute for a Prompt. */
export const PromptData = Schema.Struct({ omniwidget: Schema.Literal("prompt"), text: Schema.String })
