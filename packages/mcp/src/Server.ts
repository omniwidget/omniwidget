/**
 * The omniwidget MCP server: tools, the preview resource, and the stdio
 * transport.
 */
import { Effect, Layer, Logger } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { BunFileSystem, BunStdio } from "@effect/platform-bun"
import { Preview, PREVIEW_MIME_TYPE, PREVIEW_URI } from "./Preview.ts"
import { ToolDeps, WidgetToolkit, WidgetToolkitLayer } from "./Tools.ts"
import { WidgetStore } from "./Widgets.ts"

export const NAME = "omniwidget"
export const VERSION = "0.1.0"

export const INSTRUCTIONS =
  "omniwidget turns semantic HTML into native widgets (macOS WidgetKit, Raycast, the desktop companion app, chat previews). " +
  "Call widget_guide once before your first create_widget, then create_widget with a title, size and the HTML; " +
  "it goes on the user's desktop and stays live. For live data use <ow-data> sources and {{…}} placeholders with samples. " +
  "Use update_widget to iterate on a widget instead of creating a new one. Shell and MCP data sources need the user's " +
  "approval: relay the instructions create_widget returns; you can't approve them yourself."

export const PROTOCOLS = [
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05
] as const

/** Registers the preview page as an MCP Apps UI resource. */
export const PreviewResource = Layer.unwrap(Effect.gen(function*() {
  const { html } = yield* Preview
  return McpServer.resource({
    uri: PREVIEW_URI,
    name: "omniwidget preview",
    description: "Live preview of the widget an omniwidget tool call creates, updates or reads.",
    mimeType: PREVIEW_MIME_TYPE,
    content: Effect.succeed({
      contents: [{
        uri: PREVIEW_URI,
        mimeType: PREVIEW_MIME_TYPE,
        text: html,
        _meta: { ui: { prefersBorder: false } }
      }]
    })
  })
}))

/** Everything the server registers, with the store and preview it needs. */
export const Registrations = Layer.mergeAll(McpServer.toolkit(WidgetToolkit), PreviewResource).pipe(
  Layer.provide(WidgetToolkitLayer),
  Layer.provide(Layer.mergeAll(WidgetStore.layer, Preview.layer, ToolDeps))
)

/** Logs go to stderr: stdout carries the protocol. */
export const StderrLogger = Logger.layer([Logger.withConsoleError(Logger.formatSimple)])

export const StdioServer = McpServer.layerStdio({
  name: NAME,
  version: VERSION,
  instructions: INSTRUCTIONS,
  protocols: PROTOCOLS,
  registrations: Registrations,
  onStdinEnd: "interrupt"
}).pipe(
  Layer.provide(Layer.mergeAll(BunStdio.layer, BunFileSystem.layer)),
  Layer.provide(StderrLogger)
)
