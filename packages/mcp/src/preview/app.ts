/**
 * The MCP Apps view for omniwidget tools (browser side).
 *
 * Speaks the app side of the MCP Apps protocol (JSON-RPC 2.0 over
 * postMessage, https://github.com/modelcontextprotocol/ext-apps): sends
 * `ui/initialize` and `ui/notifications/initialized`, renders the widget from
 * `tool-input-partial` / `tool-input` (the HTML as the agent streams it) and
 * from `tool-result` (the stored IR), follows `host-context-changed` themes,
 * maps widget actions to `ui/message` / `ui/open-link`, reports
 * `size-changed`, and serves an app-side `screenshot_widget` tool.
 */
import { Schema } from "effect"
import { HtmlDialect, Ir } from "@omniwidget/core"
import { render } from "@omniwidget/web"
import { toPng } from "html-to-image"

const PROTOCOL_VERSION = "2026-01-26"
const APP_INFO = { name: "omniwidget-preview", version: "0.1.0" }

// ---------------------------------------------------------------------------
// Messages we read from the host, decoded rather than trusted.

const ToolArguments = Schema.Struct({
  arguments: Schema.optionalKey(Schema.Struct({
    title: Schema.optionalKey(Schema.Unknown),
    size: Schema.optionalKey(Schema.Unknown),
    html: Schema.optionalKey(Schema.Unknown)
  }))
})
const HostContext = Schema.Struct({
  theme: Schema.optionalKey(Schema.Unknown),
  styles: Schema.optionalKey(Schema.Struct({
    variables: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
  }))
})
const ToolResult = Schema.Struct({
  isError: Schema.optionalKey(Schema.Unknown),
  content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  structuredContent: Schema.optionalKey(Schema.Struct({ widget: Schema.optionalKey(Schema.Unknown) }))
})
const InitializeResult = Schema.Struct({ hostContext: Schema.optionalKey(Schema.Unknown) })
const Message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Unknown),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.optionalKey(Schema.Number), message: Schema.optionalKey(Schema.String) }))
})

const decodeOption = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const decode = Schema.decodeUnknownOption(schema)
  return (u: unknown): S["Type"] | undefined => {
    const o = decode(u)
    return o._tag === "Some" ? o.value : undefined
  }
}
const readArguments = decodeOption(ToolArguments)
const readHostContext = decodeOption(HostContext)
const readToolResult = decodeOption(ToolResult)
const readInitializeResult = decodeOption(InitializeResult)
const readMessage = decodeOption(Message)
const readWidget = decodeOption(Ir.Widget)
const readSize = decodeOption(Ir.Size)

// ---------------------------------------------------------------------------
// JSON-RPC over postMessage.

let nextId = 1
const pending = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

const post = (message: object) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*")

const request = (method: string, params: object): Promise<unknown> => {
  const id = nextId++
  post({ id, method, params })
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const notify = (method: string, params: object = {}) => post({ method, params })

// ---------------------------------------------------------------------------
// Rendering.

const app = document.getElementById("app")!
const stage = document.getElementById("stage")!
const status = document.getElementById("status")!

let lastMarkup = ""
let fromResult = false

const show = (widget: Ir.Widget) => {
  const markup = render(widget)
  if (markup !== lastMarkup) {
    stage.innerHTML = markup
    lastMarkup = markup
  }
}
const setStatus = (text: string, kind: "info" | "error" = "info") => {
  status.textContent = text
  status.dataset.kind = kind
}

/** Renders from (possibly partial) tool arguments. */
const renderArguments = (params: unknown, complete: boolean) => {
  if (fromResult) return
  const args = readArguments(params)?.arguments
  if (args === undefined || typeof args.html !== "string") return
  try {
    const parsed = HtmlDialect.parse(args.html, "preview")
    const size = readSize(args.size)
    show(new Ir.Widget({
      ...parsed,
      title: typeof args.title === "string" ? args.title : parsed.title,
      size: size ?? parsed.size
    }))
    setStatus(complete ? "" : "Writing…")
  } catch (e) {
    // Partial input can be momentarily invalid; keep the last good frame.
    if (complete) setStatus(`Could not render: ${e instanceof Error ? e.message : String(e)}`, "error")
  }
}

const renderResult = (params: unknown) => {
  const result = readToolResult(params)
  if (result === undefined) return
  if (result.isError === true) {
    const text = (result.content ?? []).map((c) =>
      typeof c === "object" && c !== null && "text" in c && typeof c.text === "string" ? c.text : ""
    ).join("\n")
    setStatus(text || "The tool failed.", "error")
    return
  }
  const widget = readWidget(result.structuredContent?.widget)
  if (widget === undefined) return
  fromResult = true
  show(widget)
  setStatus("")
}

const applyHostContext = (context: unknown) => {
  const ctx = readHostContext(context)
  if (ctx === undefined) return
  if (ctx.theme === "light" || ctx.theme === "dark") {
    document.documentElement.dataset.theme = ctx.theme
    document.documentElement.style.colorScheme = ctx.theme
  }
  for (const [key, value] of Object.entries(ctx.styles?.variables ?? {})) {
    if (key.startsWith("--") && typeof value === "string") document.documentElement.style.setProperty(key, value)
  }
}

// ---------------------------------------------------------------------------
// Widget actions → host requests.

stage.addEventListener("click", (event) => {
  const target = event.target instanceof Element
    ? event.target.closest<HTMLElement>("[data-ow-prompt],[data-ow-open],[data-ow-run]")
    : null
  if (!target) return
  event.preventDefault()
  const { owPrompt, owOpen, owRun } = target.dataset
  const failed = (what: string) => (e: unknown) => setStatus(`${what}: ${e instanceof Error ? e.message : String(e)}`, "error")
  if (owPrompt !== undefined) {
    request("ui/message", { role: "user", content: [{ type: "text", text: owPrompt }] }).catch(failed("Could not send the prompt"))
  } else if (owOpen !== undefined) {
    request("ui/open-link", { url: owOpen }).catch(failed("Could not open the link"))
  } else if (owRun !== undefined) {
    setStatus(`This widget runs "${owRun}" — commands only run in the omniwidget app.`)
  }
})

// ---------------------------------------------------------------------------
// App-side tools the host (and its agent) can call.

const TOOLS = [{
  name: "screenshot_widget",
  title: "Screenshot widget",
  description: "Returns a PNG of the widget as currently rendered in this preview.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true }
}]

const screenshot = async () => {
  const node = stage.firstElementChild
  if (!(node instanceof HTMLElement)) {
    return { isError: true, content: [{ type: "text", text: "Nothing is rendered yet." }] }
  }
  const url = await toPng(node, { pixelRatio: 2, skipFonts: true, cacheBust: false })
  return { content: [{ type: "image", data: url.slice(url.indexOf(",") + 1), mimeType: "image/png" }] }
}

const handleRequest = async (method: string, params: unknown): Promise<unknown> => {
  switch (method) {
    case "ping":
    case "ui/resource-teardown":
      return {}
    case "tools/list":
      return { tools: TOOLS }
    case "tools/call": {
      const name = typeof params === "object" && params !== null && "name" in params ? params.name : undefined
      if (name !== "screenshot_widget") throw Object.assign(new Error(`Unknown tool: ${String(name)}`), { code: -32602 })
      try {
        return await screenshot()
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: `Screenshot failed: ${e instanceof Error ? e.message : String(e)}` }] }
      }
    }
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
  }
}

const handleNotification = (method: string, params: unknown) => {
  switch (method) {
    case "ui/notifications/tool-input-partial":
      return renderArguments(params, false)
    case "ui/notifications/tool-input":
      return renderArguments(params, true)
    case "ui/notifications/tool-result":
      return renderResult(params)
    case "ui/notifications/tool-cancelled":
      return setStatus("Cancelled.")
    case "ui/notifications/host-context-changed":
      return applyHostContext(params)
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return
  const message = readMessage(event.data)
  if (message === undefined) return
  if (message.method !== undefined && message.id !== undefined) {
    const id = message.id
    handleRequest(message.method, message.params).then(
      (result) => post({ id, result }),
      (e: Error & { code?: number }) => post({ id, error: { code: e.code ?? -32603, message: e.message } })
    )
  } else if (message.method !== undefined) {
    handleNotification(message.method, message.params)
  } else if (message.id !== undefined) {
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(message.error.message ?? "Request failed"))
    else waiter.resolve(message.result)
  }
})

// ---------------------------------------------------------------------------
// Size reporting and the handshake.

let lastSize = ""
new ResizeObserver(() => {
  const rect = app.getBoundingClientRect()
  const width = Math.ceil(rect.width)
  const height = Math.ceil(rect.height)
  const key = `${width}x${height}`
  if (key === lastSize) return
  lastSize = key
  notify("ui/notifications/size-changed", { width, height })
}).observe(app)

request("ui/initialize", {
  protocolVersion: PROTOCOL_VERSION,
  appInfo: APP_INFO,
  appCapabilities: { tools: { listChanged: false }, availableDisplayModes: ["inline"] }
}).then(
  (result) => {
    applyHostContext(readInitializeResult(result)?.hostContext)
    notify("ui/notifications/initialized")
  },
  (e: Error) => setStatus(`The host did not initialize the preview: ${e.message}`, "error")
)
