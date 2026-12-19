/**
 * The MCP Apps view for omniwidget tools (browser side).
 *
 * Speaks the app side of the MCP Apps protocol (JSON-RPC 2.0 over
 * postMessage, https://github.com/modelcontextprotocol/ext-apps): sends
 * `ui/initialize` and `ui/notifications/initialized`, renders the widget from
 * `tool-input-partial` / `tool-input` (the HTML as the agent streams it) and
 * from `tool-result` (the stored IR), follows `host-context-changed` themes,
 * maps widget actions to `ui/message` / `ui/open-link`, reports
 * `size-changed`, tells the model what it shows with
 * `ui/update-model-context`, and serves an app-side `screenshot_widget` tool.
 *
 * Checked against the official host code (ext-apps `AppBridge` and the basic
 * host's sandbox proxy) in `test/official-host.test.ts`.
 */
import { Schema } from "effect"
import { Declarative, Ir, VERSION } from "@omniwidget/core"
import { render } from "@omniwidget/web"
import { toPng } from "html-to-image"
import { summarize } from "./summary.ts"

const PROTOCOL_VERSION = "2026-01-26"
const APP_INFO = { name: "omniwidget-preview", version: VERSION }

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
    variables: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    css: Schema.optionalKey(Schema.Struct({ fonts: Schema.optionalKey(Schema.Unknown) }))
  })),
  containerDimensions: Schema.optionalKey(Schema.Struct({
    width: Schema.optionalKey(Schema.Unknown),
    maxWidth: Schema.optionalKey(Schema.Unknown)
  }))
})
const Cancelled = Schema.Struct({ reason: Schema.optionalKey(Schema.Unknown) })
const ToolResult = Schema.Struct({
  isError: Schema.optionalKey(Schema.Unknown),
  content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  structuredContent: Schema.optionalKey(Schema.Struct({ widget: Schema.optionalKey(Schema.Unknown) }))
})
const InitializeResult = Schema.Struct({
  hostContext: Schema.optionalKey(Schema.Unknown),
  hostCapabilities: Schema.optionalKey(Schema.Struct({
    openLinks: Schema.optionalKey(Schema.Unknown),
    logging: Schema.optionalKey(Schema.Unknown),
    updateModelContext: Schema.optionalKey(Schema.Unknown)
  }))
})
/** `ui/message` and `ui/open-link` report a refusal as `{ isError: true }`. */
const OptionalError = Schema.Struct({ isError: Schema.optionalKey(Schema.Unknown) })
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
const readCancelled = decodeOption(Cancelled)
const readOptionalError = decodeOption(OptionalError)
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
// What the host told us in `ui/initialize`.

type HostCapabilities = NonNullable<NonNullable<ReturnType<typeof readInitializeResult>>["hostCapabilities"]>
let hostCapabilities: HostCapabilities = {}
let initialized = false

/** `notifications/message` to the host's log, when it accepts logs. */
const logToHost = (level: "info" | "warning" | "error", data: string) => {
  if (initialized && hostCapabilities.logging !== undefined) notify("notifications/message", { level, logger: APP_INFO.name, data })
}

// ---------------------------------------------------------------------------
// Rendering.

const app = document.getElementById("app")!
const stage = document.getElementById("stage")!
const status = document.getElementById("status")!

let lastMarkup = ""
let fromResult = false
let lastContext = ""

const show = (widget: Ir.Widget) => {
  const markup = render(widget)
  if (markup !== lastMarkup) {
    stage.innerHTML = markup
    lastMarkup = markup
    fit()
  }
}
const setStatus = (text: string, kind: "info" | "error" = "info") => {
  status.textContent = text
  status.dataset.kind = kind
}

/**
 * Tells the model what the preview shows (`ui/update-model-context`), once
 * the widget is complete. Each update replaces the previous one on the host,
 * so identical summaries aren't sent twice.
 */
const updateModelContext = (widget: Ir.Widget) => {
  if (!initialized || hostCapabilities.updateModelContext === undefined) return
  const text = summarize(widget)
  if (text === lastContext) return
  lastContext = text
  request("ui/update-model-context", { content: [{ type: "text", text }] }).catch((e: Error) =>
    logToHost("warning", `ui/update-model-context failed: ${e.message}`)
  )
}

/** Renders from (possibly partial) tool arguments. */
const renderArguments = (params: unknown, complete: boolean) => {
  if (fromResult) return
  const args = readArguments(params)?.arguments
  if (args === undefined || typeof args.html !== "string") return
  try {
    // Templates render with each <ow-data>'s sample while the agent streams; safe at every prefix.
    const parsed = Declarative.preview(args.html, "preview")
    const size = readSize(args.size)
    const widget = new Ir.Widget({
      ...parsed,
      title: typeof args.title === "string" ? args.title : parsed.title,
      size: size ?? parsed.size
    })
    show(widget)
    setStatus(complete ? "" : "Writing…")
    if (complete) updateModelContext(widget)
  } catch (e) {
    // Partial input can be momentarily invalid; keep the last good frame.
    if (complete) {
      const message = `Could not render: ${e instanceof Error ? e.message : String(e)}`
      setStatus(message, "error")
      logToHost("error", message)
    }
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
  updateModelContext(widget)
}

// ---------------------------------------------------------------------------
// Host context: theme, style variables, fonts, container width. Updates are
// partial (spec: merge), so each field is applied only when present.

let containerWidth: number | undefined

const applyHostContext = (context: unknown) => {
  const ctx = readHostContext(context)
  if (ctx === undefined) return
  const root = document.documentElement
  if (ctx.theme === "light" || ctx.theme === "dark") {
    root.dataset.theme = ctx.theme
    root.style.colorScheme = ctx.theme
  }
  for (const [key, value] of Object.entries(ctx.styles?.variables ?? {})) {
    if (key.startsWith("--") && typeof value === "string") root.style.setProperty(key, value)
  }
  const fonts = ctx.styles?.css?.fonts
  if (typeof fonts === "string" && !document.getElementById("host-fonts")) {
    const style = document.createElement("style")
    style.id = "host-fonts"
    style.textContent = fonts
    document.head.appendChild(style)
  }
  const dims = ctx.containerDimensions
  if (dims !== undefined) {
    const width = typeof dims.width === "number" ? dims.width : typeof dims.maxWidth === "number" ? dims.maxWidth : undefined
    containerWidth = width !== undefined && width > 0 ? width : undefined
    fit()
  }
}

/** Scales the widget down (never up) when the host's container is narrower than it. */
const fit = () => {
  const widget = stage.firstElementChild
  if (!(widget instanceof HTMLElement)) return
  const room = containerWidth === undefined ? Infinity : containerWidth - 16 // #app padding
  const scale = widget.offsetWidth > room ? Math.max(0.1, room / widget.offsetWidth) : 1
  stage.style.zoom = scale === 1 ? "" : String(Math.floor(scale * 1000) / 1000)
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
  const send = (method: string, params: object, what: string) =>
    request(method, params).then(
      (result) => {
        if (readOptionalError(result)?.isError === true) setStatus(`${what}: the host declined.`, "error")
      },
      (e: unknown) => setStatus(`${what}: ${e instanceof Error ? e.message : String(e)}`, "error")
    )
  if (owPrompt !== undefined) {
    void send("ui/message", { role: "user", content: [{ type: "text", text: owPrompt }] }, "Could not send the prompt")
  } else if (owOpen !== undefined) {
    if (initialized && hostCapabilities.openLinks === undefined) setStatus(`This host can't open links: ${owOpen}`)
    else void send("ui/open-link", { url: owOpen }, "Could not open the link")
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
    case "ui/notifications/tool-cancelled": {
      const reason = readCancelled(params)?.reason
      return setStatus(typeof reason === "string" && reason !== "" ? `Cancelled: ${reason}` : "Cancelled.")
    }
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
// The handshake, then size reporting (nothing but `ui/initialize` goes to the
// host before `ui/notifications/initialized`).

let lastSize = ""
const reportSize = () => {
  const rect = app.getBoundingClientRect()
  const width = Math.ceil(rect.width)
  const height = Math.ceil(rect.height)
  const key = `${width}x${height}`
  if (key === lastSize) return
  lastSize = key
  notify("ui/notifications/size-changed", { width, height })
}

request("ui/initialize", {
  protocolVersion: PROTOCOL_VERSION,
  appInfo: APP_INFO,
  appCapabilities: { tools: { listChanged: false }, availableDisplayModes: ["inline"] }
}).then(
  (result) => {
    const init = readInitializeResult(result)
    hostCapabilities = init?.hostCapabilities ?? {}
    applyHostContext(init?.hostContext)
    notify("ui/notifications/initialized")
    initialized = true
    reportSize()
    new ResizeObserver(reportSize).observe(app)
  },
  (e: Error) => setStatus(`The host did not initialize the preview: ${e.message}`, "error")
)
