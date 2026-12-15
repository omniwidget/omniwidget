/**
 * `instances.json`: which widgets are on the desktop. Shared by widgetd (reads
 * widget/size/settings) and the companion app (reads and writes position,
 * hidden and the panel level). Unknown keys are kept by both sides.
 */
import { Schema } from "effect"
import { Ir } from "@omniwidget/core"

/** Instance ids become file names, so keep them path-safe. */
export const InstanceId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/))

/** Top-left corner of the panel in points, measured from the top-left of the main screen. */
export const Position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

export const Instance = Schema.Struct({
  id: InstanceId,
  /** `WidgetSource.id` of a registered source. */
  widget: Schema.String,
  size: Ir.Size,
  /** Overrides for the source's `defaults`; merged key by key. */
  settings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  position: Schema.optionalKey(Position),
  hidden: Schema.optionalKey(Schema.Boolean),
  /** `auto` draws natively unless the widget contains `Html` nodes. */
  renderer: Schema.optionalKey(Schema.Literals(["auto", "native", "web"]))
})
export type Instance = typeof Instance.Type

export const InstancesFile = Schema.Struct({
  /** `desktop` sits just above the desktop icons; `floating` stays above windows. */
  panelLevel: Schema.optionalKey(Schema.Literals(["desktop", "floating"])),
  instances: Schema.Array(Instance)
})
export type InstancesFile = typeof InstancesFile.Type

export const InstancesJson = Schema.fromJsonString(InstancesFile)

/** Written when `instances.json` is missing: the sun widget in three sizes. */
export const defaultInstances: InstancesFile = {
  panelLevel: "desktop",
  instances: [
    { id: "sun-small", widget: "sunrise-sunset", size: "small", position: { x: 40, y: 60 } },
    { id: "sun-medium", widget: "sunrise-sunset", size: "medium", position: { x: 230, y: 60 } },
    { id: "sun-large", widget: "sunrise-sunset", size: "large", position: { x: 40, y: 250 } }
  ]
}
