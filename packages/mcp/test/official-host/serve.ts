/**
 * The two HTTP servers of the ext-apps basic host (examples/basic-host/serve.ts),
 * on Bun: the host page on 127.0.0.1 and the sandbox proxy on localhost, so
 * they are different origins as the spec requires. The sandbox page is served
 * with a Content-Security-Policy header: the spec's restrictive default when
 * the resource declares no `csp`, otherwise basic-host's `buildCspHeader`.
 */
import type { McpUiResourceCsp } from "@modelcontextprotocol/ext-apps/app-bridge"

/** MCP Apps 2026-01-26, "UI Resource Format" → Host Behavior → Restrictive Default (+ draft's object-src). */
export const DEFAULT_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' data:",
  "connect-src 'none'",
  "object-src 'none'"
].join("; ")

const sanitizeCspDomains = (domains?: ReadonlyArray<string>) =>
  (domains ?? []).filter((d) => typeof d === "string" && !/[;\r\n'" ]/.test(d))

/** basic-host serve.ts `buildCspHeader`, for resources that declare `csp`. */
export const buildCspHeader = (csp: McpUiResourceCsp) => {
  const resourceDomains = sanitizeCspDomains(csp.resourceDomains).join(" ")
  const connectDomains = sanitizeCspDomains(csp.connectDomains).join(" ")
  const frameDomains = sanitizeCspDomains(csp.frameDomains).join(" ") || null
  const baseUriDomains = sanitizeCspDomains(csp.baseUriDomains).join(" ") || null
  return [
    "default-src 'self' 'unsafe-inline'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data: ${resourceDomains}`.trim(),
    `style-src 'self' 'unsafe-inline' blob: data: ${resourceDomains}`.trim(),
    `img-src 'self' data: blob: ${resourceDomains}`.trim(),
    `font-src 'self' data: blob: ${resourceDomains}`.trim(),
    `media-src 'self' data: blob: ${resourceDomains}`.trim(),
    `connect-src 'self' ${connectDomains}`.trim(),
    `worker-src 'self' blob: ${resourceDomains}`.trim(),
    frameDomains ? `frame-src ${frameDomains}` : "frame-src 'none'",
    "object-src 'none'",
    baseUriDomains ? `base-uri ${baseUriDomains}` : "base-uri 'none'"
  ].join("; ")
}

/** basic-host sandbox.html. */
const SANDBOX_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light dark">
    <title>MCP-UI Proxy</title>
    <style>
      html, body { margin: 0; height: 100vh; width: 100vw; background-color: transparent; }
      body { display: flex; flex-direction: column; }
      * { box-sizing: border-box; }
      iframe { background-color: transparent; border: 0px none transparent; padding: 0px; overflow: hidden; flex-grow: 1; color-scheme: inherit; }
    </style>
  </head>
  <body>
    <script type="module" src="/sandbox.js"></script>
  </body>
</html>
`

const HOST_HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>official host</title>
  <style>body{margin:0;padding:16px;font:14px system-ui;background:#f3f3f3}#container{width:720px}</style></head>
  <body><div id="container"></div><script type="module" src="/host.js"></script></body>
</html>
`

const bundle = async (entry: string) => {
  const result = await Bun.build({ entrypoints: [new URL(entry, import.meta.url).pathname], target: "browser", format: "esm" })
  const output = result.outputs[0]
  if (!result.success || output === undefined) throw new Error(result.logs.map((l) => l.message).join("\n"))
  return output.text()
}

export interface OfficialHost {
  readonly hostUrl: string
  readonly sandboxUrl: string
  readonly stop: () => Promise<void>
}

export const serveOfficialHost = async (): Promise<OfficialHost> => {
  const [hostJs, sandboxJs] = await Promise.all([bundle("./host.ts"), bundle("./sandbox.ts")])
  const js = (body: string) => new Response(body, { headers: { "content-type": "text/javascript" } })
  const host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(HOST_HTML, { headers: { "content-type": "text/html" } }),
      "/host.js": js(hostJs)
    },
    fetch: () => new Response("Not found", { status: 404 })
  })
  const sandbox = Bun.serve({
    hostname: "localhost",
    port: 0,
    routes: {
      "/sandbox.html": (req) => {
        const raw = new URL(req.url).searchParams.get("csp")
        let csp: McpUiResourceCsp | undefined
        try {
          csp = raw ? JSON.parse(raw) : undefined
        } catch {
          csp = undefined
        }
        return new Response(SANDBOX_HTML, {
          headers: {
            "content-type": "text/html",
            "content-security-policy": csp ? buildCspHeader(csp) : DEFAULT_CSP,
            "cache-control": "no-cache, no-store, must-revalidate"
          }
        })
      },
      "/sandbox.js": js(sandboxJs)
    },
    fetch: () => new Response("Only sandbox.html is served on this port", { status: 404 })
  })
  return {
    hostUrl: `http://127.0.0.1:${host.port}/`,
    sandboxUrl: `http://localhost:${sandbox.port}/sandbox.html`,
    stop: async () => {
      await Promise.all([host.stop(true), sandbox.stop(true)])
    }
  }
}
