/**
 * The MCP tools: create, update, list, get and delete widgets, and the
 * authoring guide agents read first.
 */
import { Effect, Schema } from "effect"
import { Prompt, Tool, Toolkit } from "effect/ai"
import { Ir } from "@omniwidget/core"
import { guide, Topic } from "./Guide.ts"
import { PREVIEW_URI } from "./Preview.ts"
import { analyze, type StoredWidget, summarize, WidgetError, WidgetId, WidgetStore } from "./Widgets.ts"

const previewMeta = { ui: { resourceUri: PREVIEW_URI } }

const Title = Schema.String.annotate({ description: "Shown by hosts in galleries and settings, e.g. \"Sunrise & Sunset\"" })
const Size = Ir.Size.annotate({
  description: "small 170×170, medium 364×170, large 364×382, wide 540×170 (points). Overrides the size attribute of <ow-widget>."
})
const Html = Schema.String.annotate({
  description: "The widget as omniwidget semantic HTML, usually one <ow-widget> element. Call widget_guide first for the elements."
})

/** What create/update/get return: a summary for the model, the IR for apps. */
export const WidgetResult = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  size: Ir.Size,
  nodes: Schema.Record(Schema.String, Schema.Number),
  warnings: Schema.Array(Schema.String),
  html: Schema.String,
  widget: Ir.Widget
})
export type WidgetResult = typeof WidgetResult.Type

const toResult = (stored: StoredWidget): WidgetResult => {
  const { nodes, warnings } = analyze(stored.widget)
  return {
    id: stored.id,
    title: stored.widget.title,
    size: stored.widget.size,
    nodes,
    warnings,
    html: stored.html,
    widget: stored.widget
  }
}

const summaryOutput = (verb: string) => (r: WidgetResult) => [
  Prompt.textPart({ text: `${verb} ${summarize(r.widget, r)}` })
]

export const CreateWidget = Tool.make("create_widget", {
  description:
    "Create a widget from omniwidget semantic HTML. The HTML is parsed into native widget nodes, validated and saved; " +
    "returns its id, a summary of the parsed nodes and warnings. Hosts that support MCP Apps show a live preview. " +
    "Call widget_guide before your first widget.",
  parameters: Schema.Struct({ title: Title, size: Schema.optionalKey(Size), html: Html }),
  success: WidgetResult,
  failure: WidgetError,
  toModelOutput: summaryOutput("Created")
}).annotate(Tool.Title, "Create widget").annotate(Tool.Meta, previewMeta).annotate(Tool.Destructive, false)

export const UpdateWidget = Tool.make("update_widget", {
  description:
    "Change a widget: replace its HTML and/or its title or size. Omitted fields keep their current values. " +
    "Returns the same summary as create_widget.",
  parameters: Schema.Struct({
    id: WidgetId,
    html: Schema.optionalKey(Html),
    title: Schema.optionalKey(Title),
    size: Schema.optionalKey(Size)
  }),
  success: WidgetResult,
  failure: WidgetError,
  toModelOutput: summaryOutput("Updated")
}).annotate(Tool.Title, "Update widget").annotate(Tool.Meta, previewMeta).annotate(Tool.Idempotent, true)

export const ListWidgets = Tool.make("list_widgets", {
  description: "List saved widgets, most recently changed first.",
  success: Schema.Struct({
    widgets: Schema.Array(Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      size: Ir.Size,
      updatedAt: Schema.String
    }))
  })
}).annotate(Tool.Title, "List widgets").annotate(Tool.Readonly, true)

export const GetWidget = Tool.make("get_widget", {
  description: "Get one widget: its HTML source and its IR (the typed node tree every surface renders).",
  parameters: Schema.Struct({ id: WidgetId }),
  success: WidgetResult,
  failure: WidgetError
}).annotate(Tool.Title, "Get widget").annotate(Tool.Meta, previewMeta).annotate(Tool.Readonly, true)

export const DeleteWidget = Tool.make("delete_widget", {
  description: "Delete a widget and its saved file.",
  parameters: Schema.Struct({ id: WidgetId }),
  success: Schema.Struct({ id: Schema.String, deleted: Schema.Boolean }),
  failure: WidgetError
}).annotate(Tool.Title, "Delete widget").annotate(Tool.Destructive, true).annotate(Tool.Idempotent, false)

export const WidgetGuide = Tool.make("widget_guide", {
  description:
    "How to write omniwidget widgets: the HTML elements and what they become, layout, sizes, colors, actions and examples. " +
    "Read it before your first create_widget. Pass topics to get only some sections.",
  parameters: Schema.Struct({
    topics: Schema.optionalKey(Schema.Array(Topic).annotate({ description: "Sections to include; all when omitted." }))
  }),
  success: Schema.String
}).annotate(Tool.Title, "Widget authoring guide").annotate(Tool.Readonly, true)

export const WidgetToolkit = Toolkit.make(CreateWidget, UpdateWidget, ListWidgets, GetWidget, DeleteWidget, WidgetGuide)

export const WidgetToolkitLayer = WidgetToolkit.toLayer(Effect.gen(function*() {
  const store = yield* WidgetStore
  return WidgetToolkit.of({
    create_widget: (input) => Effect.map(store.create(input), toResult),
    update_widget: (input) => Effect.map(store.update(input), toResult),
    list_widgets: () =>
      Effect.map(store.list, (all) => ({
        widgets: all.map((s) => ({ id: s.id, title: s.widget.title, size: s.widget.size, updatedAt: s.updatedAt }))
      })),
    get_widget: ({ id }) => Effect.map(store.get(id), toResult),
    delete_widget: ({ id }) => Effect.as(store.remove(id), { id, deleted: true }),
    widget_guide: ({ topics }) => Effect.succeed(guide(topics))
  })
}))
