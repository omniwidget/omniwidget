/**
 * Browser side of the official-host test: an MCP Apps host built on the
 * official `AppBridge` and `PostMessageTransport` from
 * `@modelcontextprotocol/ext-apps/app-bridge`, wired the way the ext-apps
 * basic host wires them (examples/basic-host/src/implementation.ts:
 * `newAppBridge`, `loadSandboxProxy`, `initializeApp`).
 *
 * The test process does the MCP client half (it talks to the real server over
 * stdio) and hands this page the UI resource it read. The page loads it
 * through the vendored sandbox proxy on another origin, then exposes
 * `window.harness` so the test can drive the bridge step by step and read
 * what the View sent back.
 */
import {
  AppBridge,
  buildAllowAttribute,
  type McpUiHostContext,
  type McpUiResourceCsp,
  type McpUiResourcePermissions,
  PostMessageTransport
} from "@modelcontextprotocol/ext-apps/app-bridge"

export interface HostConfig {
  readonly sandboxUrl: string
  readonly html: string
  readonly csp?: McpUiResourceCsp
  readonly permissions?: McpUiResourcePermissions
  readonly hostContext: McpUiHostContext
}

export interface HostLog {
  initialized: boolean
  appInfo: unknown
  appCapabilities: unknown
  messages: Array<unknown>
  links: Array<string>
  sizes: Array<{ width?: number; height?: number }>
  modelContext: Array<unknown>
  displayModeRequests: Array<string>
  logging: Array<unknown>
  errors: Array<string>
}

const IMPLEMENTATION = { name: "omniwidget official-host test", version: "1.0.0" }

const log: HostLog = {
  initialized: false,
  appInfo: undefined,
  appCapabilities: undefined,
  messages: [],
  links: [],
  sizes: [],
  modelContext: [],
  displayModeRequests: [],
  logging: [],
  errors: []
}

/** basic-host `newAppBridge`, minus the React callbacks and theme toggle. */
const newAppBridge = (iframe: HTMLIFrameElement, hostContext: McpUiHostContext) => {
  const bridge = new AppBridge(null, IMPLEMENTATION, {
    openLinks: {},
    logging: {},
    updateModelContext: { text: {} },
    message: { text: {} }
  }, { hostContext })

  bridge.onmessage = async (params) => {
    log.messages.push(params)
    return {}
  }
  bridge.onopenlink = async (params) => {
    log.links.push(params.url)
    return {}
  }
  bridge.onloggingmessage = (params) => {
    log.logging.push(params)
  }
  bridge.onupdatemodelcontext = async (params) => {
    log.modelContext.push(params)
    return {}
  }
  bridge.onsizechange = ({ width, height }) => {
    log.sizes.push({ ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) })
    // As basic-host does: honour the width as a floor, the height exactly.
    if (width !== undefined) iframe.style.minWidth = `min(${width}px, 100%)`
    if (height !== undefined) iframe.style.height = `${height}px`
  }
  bridge.onrequestdisplaymode = async (params) => {
    log.displayModeRequests.push(params.mode)
    const mode = params.mode === "fullscreen" ? "fullscreen" : "inline"
    bridge.sendHostContextChange({ displayMode: mode })
    return { mode }
  }
  return bridge
}

/** basic-host `loadSandboxProxy`. */
const loadSandboxProxy = (iframe: HTMLIFrameElement, sandboxUrl: string, csp?: McpUiResourceCsp, permissions?: McpUiResourcePermissions) => {
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms")
  const allow = buildAllowAttribute(permissions)
  if (allow) iframe.setAttribute("allow", allow)
  const ready = new Promise<void>((resolve) => {
    const listener = ({ source, data }: MessageEvent) => {
      if (source === iframe.contentWindow && data?.method === "ui/notifications/sandbox-proxy-ready") {
        window.removeEventListener("message", listener)
        resolve()
      }
    }
    window.addEventListener("message", listener)
  })
  const url = new URL(sandboxUrl)
  if (csp) url.searchParams.set("csp", JSON.stringify(csp))
  iframe.src = url.href
  return ready
}

/** basic-host `initializeApp`, up to the View's `initialized` notification. */
const load = async (config: HostConfig) => {
  const iframe = document.createElement("iframe")
  iframe.id = "app"
  iframe.style.border = "0"
  iframe.style.width = "100%"
  iframe.style.display = "block"
  document.getElementById("container")!.appendChild(iframe)

  const bridge = newAppBridge(iframe, config.hostContext)
  const initialized = new Promise<void>((resolve) => {
    bridge.oninitialized = () => {
      log.initialized = true
      log.appInfo = bridge.getAppVersion()
      log.appCapabilities = bridge.getAppCapabilities()
      resolve()
    }
  })
  await loadSandboxProxy(iframe, config.sandboxUrl, config.csp, config.permissions)
  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!))
  await bridge.sendSandboxResourceReady({
    html: config.html,
    ...(config.csp ? { csp: config.csp } : {}),
    ...(config.permissions ? { permissions: config.permissions } : {})
  })
  await initialized
  return bridge
}

let bridge: AppBridge | undefined

const harness = {
  log,
  load: async (config: HostConfig) => {
    bridge = await load(config)
    return true
  },
  get bridge(): AppBridge {
    if (!bridge) throw new Error("Call harness.load first")
    return bridge
  },
  /** Waits until the browser has painted twice (lets ResizeObservers fire). */
  frames: () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))
}

window.addEventListener("error", (e) => log.errors.push(String(e.message)))
window.addEventListener("unhandledrejection", (e) => log.errors.push(String(e.reason)))

declare global {
  interface Window {
    harness: typeof harness
  }
}
window.harness = harness
