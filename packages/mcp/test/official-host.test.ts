/**
 * Conformance against the official MCP Apps host code
 * (`@modelcontextprotocol/ext-apps`, see `EXT_APPS_VERSION`).
 *
 * - The MCP side uses the official client (`@modelcontextprotocol/client`)
 *   over real stdio against `bun packages/mcp/src/main.ts`, and the ext-apps
 *   host helpers (`getToolUiResourceUri`, `RESOURCE_MIME_TYPE`) to find and
 *   read the UI resource the way hosts do.
 * - The browser side is the official `AppBridge` + `PostMessageTransport`,
 *   loading the resource through the basic host's double-iframe sandbox proxy
 *   on a second origin, under the spec's default CSP, in headless Chrome
 *   driven over the DevTools protocol.
 *
 * Skipped when Google Chrome isn't installed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { getToolUiResourceUri, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/app-bridge"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EXAMPLES } from "../src/Guide.ts"
import { PREVIEW_URI } from "../src/Preview.ts"
import { type Browser, hasChrome, launch } from "./cdp.ts"
import type { HostConfig, HostLog } from "./official-host/host.ts"
import { type OfficialHost, serveOfficialHost } from "./official-host/serve.ts"

/** The ext-apps release this suite was written and last passed against. */
export const EXT_APPS_VERSION = "2.1.0"

const MAIN = new URL("../src/main.ts", import.meta.url).pathname
const HTML = EXAMPLES[2]!.html

const js = (v: unknown) => JSON.stringify(v)

describe.skipIf(!hasChrome)("official MCP Apps host (ext-apps AppBridge + basic-host sandbox)", () => {
  let dataDir: string
  let client: Client
  let host: OfficialHost
  let browser: Browser
  let sandboxOrigin: string

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "omniwidget-official-host-"))
    client = new Client({ name: "official-host-test", version: "1.0.0" }, {
      capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } } }
    })
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [MAIN],
      env: { ...process.env as Record<string, string>, OMNIWIDGET_DATA_DIR: dataDir },
      stderr: "ignore"
    }))
    host = await serveOfficialHost()
    sandboxOrigin = new URL(host.sandboxUrl).origin
    browser = await launch()
    await browser.viewport(760, 900)
    await browser.goto(host.hostUrl)
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
    await host?.stop()
    await client?.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  /** Reads from the View's document (inside the sandbox proxy's inner iframe). */
  const inView = <A>(expression: string) =>
    browser.evaluateInFrame<A>(sandboxOrigin, `(() => { const document = window.document.querySelector("iframe").contentDocument; return (${expression}) })()`)
  const hostLog = () => browser.evaluate<HostLog>("window.harness.log")
  const frames = () => browser.evaluate("window.harness.frames()")
  const stageMarkup = () => inView<string>(`document.getElementById("stage").innerHTML`)

  test("the installed ext-apps is the version this suite targets", async () => {
    const entry = Bun.resolveSync("@modelcontextprotocol/ext-apps/app-bridge", import.meta.dir)
    const pkg = await Bun.file(join(entry, "../../../package.json")).json()
    expect(pkg.name).toBe("@modelcontextprotocol/ext-apps")
    expect(pkg.version).toBe(EXT_APPS_VERSION)
  })

  test("full lifecycle: discover, load, stream, result, theme, actions, resize, app tools, teardown", async () => {
    // --- MCP side, as a host does it -------------------------------------
    const { tools } = await client.listTools()
    const byName = new Map(tools.map((t) => [t.name, t]))
    for (const name of ["create_widget", "update_widget", "get_widget"]) {
      expect(getToolUiResourceUri(byName.get(name)!)).toBe(PREVIEW_URI)
    }
    expect(getToolUiResourceUri(byName.get("list_widgets")!)).toBeUndefined()
    const { resources } = await client.listResources()
    expect(resources.find((r) => r.uri === PREVIEW_URI)?.mimeType).toBe(RESOURCE_MIME_TYPE)
    const read = await client.readResource({ uri: PREVIEW_URI })
    expect(read.contents.length).toBe(1)
    const content = read.contents[0]!
    expect(content.mimeType).toBe(RESOURCE_MIME_TYPE)
    expect("text" in content).toBe(true)
    const html = "text" in content ? content.text : ""
    const ui = (content._meta as { ui?: HostConfig } | undefined)?.ui

    const args = { title: "Today", size: "large", html: HTML }
    const result = await client.callTool({ name: "create_widget", arguments: args })
    expect(result.isError).toBeFalsy()
    // Tools MUST return a meaningful content array even when UI is available.
    expect((result.content as Array<{ type: string }>)[0]?.type).toBe("text")

    // --- Browser side: the official AppBridge loads the View -------------
    const config: HostConfig = {
      sandboxUrl: host.sandboxUrl,
      html,
      ...(ui?.csp ? { csp: ui.csp } : {}),
      ...(ui?.permissions ? { permissions: ui.permissions } : {}),
      hostContext: {
        theme: "dark",
        platform: "web",
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { maxHeight: 6000 },
        locale: "en-US",
        styles: { variables: { "--font-sans": "Helvetica, sans-serif" } as never }
      }
    }
    await browser.evaluate(`window.harness.load(${js(config)})`)
    let log = await hostLog()
    expect(log.initialized).toBe(true)
    expect(log.appInfo).toMatchObject({ name: "omniwidget-preview" })
    expect(log.appCapabilities).toMatchObject({ tools: {}, availableDisplayModes: ["inline"] })
    expect(await inView(`document.documentElement.dataset.theme`)).toBe("dark")
    expect(await inView(`document.documentElement.style.getPropertyValue("--font-sans")`)).toBe("Helvetica, sans-serif")

    // --- Streaming: the widget grows as the HTML arrives -----------------
    const sizes: Array<number> = []
    const step = Math.ceil(HTML.length / 10)
    for (let n = step; n < HTML.length; n += step) {
      await browser.evaluate(`window.harness.bridge.sendToolInputPartial({ arguments: ${js({ ...args, html: HTML.slice(0, n) })} })`)
      await frames()
      sizes.push(await inView<number>(`document.querySelectorAll("#stage *").length`))
    }
    expect(sizes.filter((n) => n > 0).length).toBeGreaterThan(5)
    expect(sizes.at(-1)!).toBeGreaterThan(sizes.find((n) => n > 0)!)
    expect(await inView(`document.getElementById("status").textContent`)).toBe("Writing…")

    await browser.evaluate(`window.harness.bridge.sendToolInput({ arguments: ${js(args)} })`)
    await frames()
    expect(await inView(`document.getElementById("status").textContent`)).toBe("")

    await browser.evaluate(`window.harness.bridge.sendToolResult(${js(result)})`)
    await frames()
    const final = await stageMarkup()
    expect(final).toContain("ow-size-large")
    expect(final).toContain("Design review")

    // --- Model context: a short text summary of what's rendered ----------
    log = await hostLog()
    const context = log.modelContext.at(-1) as { content: Array<{ type: string; text: string }> }
    expect(context.content[0]?.type).toBe("text")
    expect(context.content[0]?.text).toContain("Today")
    expect(context.content[0]?.text).toContain("Design review")

    // --- Theme changes through host-context-changed ----------------------
    await browser.evaluate(`window.harness.bridge.setHostContext({ ...${js(config.hostContext)}, theme: "light" })`)
    await frames()
    expect(await inView(`document.documentElement.dataset.theme`)).toBe("light")

    // --- A narrow container scales the widget down; a wide one restores it --
    await browser.evaluate(`window.harness.bridge.sendHostContextChange({ containerDimensions: { width: 300, maxHeight: 6000 } })`)
    await frames()
    const zoom = Number(await inView<string>(`document.getElementById("stage").style.zoom`))
    expect(zoom).toBeGreaterThan(0.7)
    expect(zoom).toBeLessThan(0.8)
    expect((await hostLog()).sizes.at(-1)!.width).toBeLessThanOrEqual(300)
    await browser.evaluate(`window.harness.bridge.sendHostContextChange({ containerDimensions: { width: 720, maxHeight: 6000 } })`)
    await frames()
    expect(await inView(`document.getElementById("stage").style.zoom`)).toBe("")

    // --- Clicks become ui/message and ui/open-link -----------------------
    await inView(`(document.querySelector("[data-ow-prompt]").click(), document.querySelector("[data-ow-open]").click(), true)`)
    await frames()
    log = await hostLog()
    expect(log.messages).toEqual([{ role: "user", content: [{ type: "text", text: "Summarize the standup notes" }] }])
    expect(log.links).toEqual(["https://calendar.example.com/e/42"])

    // --- size-changed drives the host iframe ----------------------------
    expect(log.sizes.length).toBeGreaterThan(0)
    const last = log.sizes.at(-1)!
    expect(last.width).toBeGreaterThanOrEqual(364)
    expect(last.height).toBeGreaterThan(300)
    expect(await browser.evaluate(`document.getElementById("app").getBoundingClientRect().height`)).toBe(last.height!)

    // --- App-side tools through AppBridge.listTools / callTool ------------
    const listed = await browser.evaluate<{ tools: Array<{ name: string }> }>(`window.harness.bridge.listTools({})`)
    expect(listed.tools.map((t) => t.name)).toEqual(["screenshot_widget"])
    const shot = await browser.evaluate<{ content: Array<{ type: string; data: string; mimeType: string }> }>(
      `window.harness.bridge.callTool({ name: "screenshot_widget", arguments: {} })`
    )
    expect(shot.content[0]).toMatchObject({ type: "image", mimeType: "image/png" })
    expect(shot.content[0]!.data.startsWith("iVBORw0KGgo")).toBe(true)
    expect(shot.content[0]!.data.length).toBeGreaterThan(5000)
    if (process.env.OMNIWIDGET_SCREENSHOT) {
      await Bun.write(process.env.OMNIWIDGET_SCREENSHOT, Buffer.from(shot.content[0]!.data, "base64"))
      await Bun.write(process.env.OMNIWIDGET_SCREENSHOT.replace(/\.png$/, "-host.png"), await browser.screenshot())
    }

    // --- Cancellation shows its reason -----------------------------------
    await browser.evaluate(`window.harness.bridge.sendToolCancelled({ reason: "user action" })`)
    await frames()
    expect(await inView(`document.getElementById("status").textContent`)).toBe("Cancelled: user action")

    // --- A failed call shows the server's error message ------------------
    const failed = await client.callTool({ name: "update_widget", arguments: { id: "no-such-widget", title: "x" } })
    expect(failed.isError).toBe(true)
    await browser.evaluate(`window.harness.bridge.sendToolResult(${js(failed)})`)
    await frames()
    expect(await inView(`document.getElementById("status").dataset.kind`)).toBe("error")
    expect(await inView<string>(`document.getElementById("status").textContent`)).toContain("no-such-widget")

    // --- Teardown ---------------------------------------------------------
    expect(await browser.evaluate(`window.harness.bridge.teardownResource({})`)).toEqual({})

    log = await hostLog()
    expect(log.errors).toEqual([])
    expect(browser.logs.filter((l) => /exception|error|Content Security Policy|Refused/i.test(l))).toEqual([])
  }, 60_000)
})
