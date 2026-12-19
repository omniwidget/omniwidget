/**
 * The omniwidget MCP server: tools, the preview resource, and the stdio
 * transport.
 */
import { Cause, Context, Effect, Layer, Logger, Predicate } from "effect"
import { McpProtocol, McpSchema, McpServer } from "effect/ai"
import { BunFileSystem, BunStdio } from "@effect/platform-bun"
import { Files, readSettings, type ResolvedSettings } from "@omniwidget/daemon"
import { Preview, PREVIEW_MIME_TYPE, PREVIEW_URI } from "./Preview.ts"
import { VERSION as CORE_VERSION } from "@omniwidget/core"
import { ToolDeps, WidgetToolkit, WidgetToolkitLayer } from "./Tools.ts"
import { DataDir, WidgetStore } from "./Widgets.ts"

export const NAME = "omniwidget"
export const VERSION = CORE_VERSION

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

/** The MCP Apps extension id clients advertise in `capabilities.extensions`. */
export const UI_EXTENSION = "io.modelcontextprotocol/ui"

/**
 * Whether the client renders MCP Apps: `capabilities.extensions["io.modelcontextprotocol/ui"].mimeTypes`
 * includes our preview's MIME type (the ext-apps `getUiCapability` check).
 */
export const supportsUi = (capabilities: McpSchema.ClientCapabilities | undefined): boolean => {
  const ui = capabilities?.extensions?.[UI_EXTENSION]
  return Predicate.isObject(ui) && Array.isArray((ui as { mimeTypes?: unknown }).mimeTypes) &&
    ((ui as { mimeTypes: Array<unknown> }).mimeTypes).includes(PREVIEW_MIME_TYPE)
}

/** The tool without `_meta.ui` (and without `_meta` when nothing else is left). */
export const withoutUi = (tool: McpSchema.Tool): McpSchema.Tool => {
  if (!Predicate.isObject(tool._meta) || !("ui" in tool._meta)) return tool
  const { ui: _, ...rest } = tool._meta as Record<string, unknown>
  const { _meta: __, ...fields } = tool
  return new McpSchema.Tool(Object.keys(rest).length > 0 ? { ...fields, _meta: rest } : fields)
}

/**
 * Per-client UI metadata. Effect's McpServer gives each tool one static
 * descriptor, so tools with `_meta.ui` are registered as a per-request tool
 * source instead: `tools/list` reads the client's capabilities and lists the
 * tool with `_meta.ui` only for MCP Apps hosts (plain text everywhere else);
 * calls go to the same handler. Other tools register as usual.
 */
export const UiGate = Layer.effect(
  McpServer.McpServer,
  Effect.map(McpServer.McpServer, (server: McpServer.McpServer["Service"]): McpServer.McpServer["Service"] =>
    Object.assign(Object.create(server) as McpServer.McpServer["Service"], {
      addTool: (options: Parameters<McpServer.McpServer["Service"]["addTool"]>[0]) =>
        Predicate.isObject(options.tool._meta) && "ui" in options.tool._meta
          ? server.addToolSource({
            owns: (name) => name === options.tool.name,
            list: Effect.map(McpServer.clientCapabilities, (caps) => [supportsUi(caps) ? options.tool : withoutUi(options.tool)]),
            call: (name, payload) =>
              name === options.tool.name ? options.handle(payload) : Effect.fail(new Cause.NoSuchElementError()),
            ...(options.services ? { services: options.services } : {})
          })
          : server.addTool(options)
    }))
)

/** `_meta.ui` of the preview resource: no border, and remote image hosts from settings.json's `imageDomains`. */
export const resourceUiMeta = (settings: ResolvedSettings) => ({
  ui: {
    prefersBorder: false,
    ...(settings.imageDomains.length > 0 ? { csp: { resourceDomains: [...settings.imageDomains] } } : {})
  }
})

/**
 * Registers the preview page as an MCP Apps UI resource. Its `_meta.ui` is
 * on the `resources/list` entry too (so hosts can review the CSP when they
 * connect) as well as on the content; `resources/read` re-reads settings.json.
 */
export const PreviewResource = Layer.effectDiscard(Effect.gen(function*() {
  const { html } = yield* Preview
  const files = yield* Files
  const dataDir = yield* DataDir
  const registry = yield* McpServer.McpServer
  const atStart = yield* readSettings(files, dataDir)
  yield* registry.addResource({
    resource: new McpSchema.Resource({
      uri: PREVIEW_URI,
      name: "omniwidget preview",
      description: "Live preview of the widget an omniwidget tool call creates, updates or reads.",
      mimeType: PREVIEW_MIME_TYPE,
      _meta: resourceUiMeta(atStart)
    }),
    annotations: Context.empty(),
    handle: Effect.map(readSettings(files, dataDir), (settings) => ({
      contents: [{ uri: PREVIEW_URI, mimeType: PREVIEW_MIME_TYPE, text: html, _meta: resourceUiMeta(settings) }]
    }))
  })
}))

/** Everything the server registers, with the store and preview it needs. */
export const Registrations = Layer.mergeAll(McpServer.toolkit(WidgetToolkit).pipe(Layer.provide(UiGate)), PreviewResource).pipe(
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
