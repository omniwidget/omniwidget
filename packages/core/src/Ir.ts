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

export const Action = Schema.Union([
  Schema.TaggedStruct("OpenUrl", { url: Schema.String }),
  /** Sends text to the agent as if the user typed it (Claude's sendPrompt). */
  Schema.TaggedStruct("Prompt", { text: Schema.String }),
  Schema.TaggedStruct("Run", { command: Schema.String })
])
export type Action = typeof Action.Type

export const Text = Schema.TaggedStruct("Text", {
  text: Schema.String,
  style: Schema.optionalKey(Schema.Literals(["title", "headline", "body", "caption", "mono"])),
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
export const List = Schema.TaggedStruct("List", { items: Schema.Array(ListItem) })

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

export interface Stack {
  readonly _tag: "Stack"
  readonly direction: "vertical" | "horizontal"
  readonly gap?: number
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

export const Node: Schema.Codec<Node> = Schema.Union([
  Schema.TaggedStruct("Stack", {
    direction: Schema.Literals(["vertical", "horizontal"]),
    gap: Schema.optionalKey(Schema.Finite),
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
  Html
])

export type NodeTag = Node["_tag"]

export class Widget extends Schema.Class<Widget>("@omniwidget/core/Widget")({
  id: Schema.NonEmptyString,
  title: Schema.String,
  size: Schema.Literals(["small", "medium", "large", "wide"]),
  /** Seconds between data refreshes; absent means static. */
  refresh: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  root: Node
}) {}

export const decodeWidget = Schema.decodeUnknownEffect(Widget)
