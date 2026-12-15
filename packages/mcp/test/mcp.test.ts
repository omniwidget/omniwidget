import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import { McpTest } from "effect/ai"
import { BunFileSystem } from "@effect/platform-bun"
import { Declarative, HtmlDialect, Ir } from "@omniwidget/core"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DATA_EXAMPLE, ELEMENTS, EXAMPLES, guide, TOPICS } from "../src/Guide.ts"
import { buildPreview, PREVIEW_MIME_TYPE, PREVIEW_URI } from "../src/Preview.ts"
import { PROTOCOLS, Registrations } from "../src/Server.ts"
import { WidgetResult } from "../src/Tools.ts"
import { hostPage } from "./host-harness.ts"

const dataDir = mkdtempSync(join(tmpdir(), "omniwidget-mcp-"))
/** Explicit: the default provider snapshots the environment once per process. */
const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { OMNIWIDGET_DATA_DIR: dataDir } }))
const previousDataDir = process.env.OMNIWIDGET_DATA_DIR
beforeAll(() => {
  process.env.OMNIWIDGET_DATA_DIR = dataDir
})
afterAll(() => {
  if (previousDataDir === undefined) delete process.env.OMNIWIDGET_DATA_DIR
  else process.env.OMNIWIDGET_DATA_DIR = previousDataDir
  rmSync(dataDir, { recursive: true, force: true })
})

/** Runs `f` against a fresh in-memory client of the real server registrations. */
const withClient = <A, E>(f: (client: McpTest.Client) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function*() {
      const client = yield* McpTest.makeClient(Registrations.pipe(Layer.provide(BunFileSystem.layer), Layer.provide(config)), {
        protocols: PROTOCOLS,
        name: "omniwidget",
        version: "test"
      })
      return yield* f(client)
    }).pipe(Effect.scoped)
  )

const decodeResult = Schema.decodeUnknownSync(WidgetResult)
const decodeWidget = Schema.decodeUnknownSync(Ir.Widget)
const textOf = (r: { readonly content: ReadonlyArray<unknown> }) =>
  r.content.map((c) => (c as { text?: string }).text ?? "").join("\n")

const SAMPLE = EXAMPLES[1]!.html

describe("tools", () => {
  test("lists every tool, with the preview linked from the widget tools", async () => {
    const tools = await withClient((c) => c.listTools())
    const byName = new Map(tools.tools.map((t) => [t.name, t]))
    expect([...byName.keys()].sort()).toEqual(
      [
        "approval_status",
        "create_widget",
        "delete_widget",
        "get_widget",
        "hide_widget",
        "list_widgets",
        "show_widget",
        "update_widget",
        "widget_guide"
      ]
    )
    for (const name of ["create_widget", "update_widget", "get_widget"]) {
      expect(byName.get(name)?._meta).toEqual({ ui: { resourceUri: PREVIEW_URI } })
    }
    const create = byName.get("create_widget")!
    expect(create.inputSchema.required).toEqual(["title", "html"])
    expect(byName.get("delete_widget")?.annotations?.destructiveHint).toBe(true)
    expect(byName.get("list_widgets")?.annotations?.readOnlyHint).toBe(true)
  })

  test("create → get → update → list → delete, end to end", async () => {
    await withClient((c) =>
      Effect.gen(function*() {
        const created = yield* c.callTool({
          name: "create_widget",
          arguments: { title: "Traffic", size: "wide", html: SAMPLE }
        })
        expect(created.isError).toBe(false)
        const result = decodeResult(created.structuredContent)
        // The IR decodes as a Widget, with the tool's title and size winning.
        const widget = decodeWidget(result.widget)
        expect(widget.id).toBe(result.id)
        expect(widget.title).toBe("Traffic")
        expect(widget.size).toBe("wide")
        expect(widget.appearance).toEqual({ background: "#0F172A", foreground: "#E2E8F0" })
        expect(result.nodes).toEqual({ Stack: 1, Stat: 2, Chart: 1 })
        expect(result.warnings).toEqual([])
        expect(result.id).toMatch(/^traffic-[a-z0-9]{6}$/)
        // The model gets a short summary, not the IR.
        expect(textOf(created)).toContain(`Created widget "Traffic" (id ${result.id}, wide): Stack×1, Stat×2, Chart×1.`)
        expect(textOf(created)).not.toContain("_tag")

        // One JSON file per widget, decoding back to the same IR.
        const file = JSON.parse(readFileSync(join(dataDir, "widgets", `${result.id}.json`), "utf8"))
        expect(decodeWidget(file.widget)).toEqual(widget)
        expect(file.html).toBe(SAMPLE)

        const got = yield* c.callTool({ name: "get_widget", arguments: { id: result.id } })
        const gotResult = decodeResult(got.structuredContent)
        expect(decodeWidget(gotResult.widget)).toEqual(widget)
        expect(gotResult.html).toBe(SAMPLE)

        const updated = yield* c.callTool({
          name: "update_widget",
          arguments: { id: result.id, size: "medium", html: "<ow-widget><h2>Down</h2><svg></svg></ow-widget>" }
        })
        const up = decodeResult(updated.structuredContent)
        expect(up.title).toBe("Traffic")
        expect(up.size).toBe("medium")
        expect(up.nodes).toEqual({ Stack: 1, Text: 1, Html: 1 })
        expect(up.warnings[0]).toContain("<svg>")
        expect(textOf(updated)).toContain("Updated widget")

        const retitled = decodeResult(
          (yield* c.callTool({ name: "update_widget", arguments: { id: result.id, title: "Status" } })).structuredContent
        )
        expect(retitled.title).toBe("Status")
        expect(retitled.size).toBe("medium")
        expect(retitled.html).toBe("<ow-widget><h2>Down</h2><svg></svg></ow-widget>")

        const listed = yield* c.callTool({ name: "list_widgets", arguments: {} })
        const widgets = (listed.structuredContent as { widgets: Array<{ id: string; title: string; size: string }> }).widgets
        expect(widgets.find((w) => w.id === result.id)).toMatchObject({ title: "Status", size: "medium" })

        const deleted = yield* c.callTool({ name: "delete_widget", arguments: { id: result.id } })
        expect(deleted.structuredContent).toEqual({ id: result.id, deleted: true })
        expect(existsSync(join(dataDir, "widgets", `${result.id}.json`))).toBe(false)

        const missing = yield* c.callTool({ name: "get_widget", arguments: { id: result.id } })
        expect(missing.isError).toBe(true)
        expect(textOf(missing)).toContain("No widget with id")
      })
    )
  })

  test("widgets persist across server restarts", async () => {
    const id = await withClient((c) =>
      Effect.map(
        c.callTool({ name: "create_widget", arguments: { title: "Kept", html: "<p>Hello</p>" } }),
        (r) => decodeResult(r.structuredContent).id
      )
    )
    const again = await withClient((c) => c.callTool({ name: "get_widget", arguments: { id } }))
    expect(decodeResult(again.structuredContent).widget.root).toEqual({ _tag: "Text", text: "Hello", style: "body" })
    expect(readdirSync(join(dataDir, "widgets"))).toContain(`${id}.json`)
  })

  test("warns about empty widgets and rejects bad ids", async () => {
    await withClient((c) =>
      Effect.gen(function*() {
        const empty = decodeResult(
          (yield* c.callTool({ name: "create_widget", arguments: { title: "", html: "" } })).structuredContent
        )
        expect(empty.warnings.join(" ")).toContain("empty")
        expect(empty.warnings.join(" ")).toContain("no title")
        expect(empty.id).toMatch(/^widget-/)

        const traversal = yield* c.callTool({ name: "get_widget", arguments: { id: "../../etc/passwd" } })
        expect(traversal.isError).toBe(true)
        expect(textOf(traversal)).toContain("Invalid parameters")
      })
    )
  })

  test("widget_guide returns all topics, or the ones asked for", async () => {
    await withClient((c) =>
      Effect.gen(function*() {
        const all = textOf(yield* c.callTool({ name: "widget_guide", arguments: {} }))
        expect(all).toBe(guide())
        for (const heading of ["## Elements", "## Layout", "## Root and sizes", "## Colors", "## Actions", "## Live data", "## Examples"]) {
          expect(all).toContain(heading)
        }
        const some = textOf(yield* c.callTool({ name: "widget_guide", arguments: { topics: ["sizes"] } }))
        expect(some).toContain("364×170")
        expect(some).not.toContain("## Examples")
      })
    )
  })
})

describe("guide", () => {
  test("every element row parses to the node it claims", () => {
    for (const row of ELEMENTS) {
      const root = HtmlDialect.parse(row.markup).root
      expect(`${row.markup} → ${root._tag}`).toBe(`${row.markup} → ${row.node}`)
    }
  })

  test("every example parses to a widget with no raw HTML", () => {
    for (const example of EXAMPLES) {
      const widget = HtmlDialect.parse(example.html)
      expect(JSON.stringify(widget)).not.toContain(`"_tag":"Html"`)
      expect(widget.title).not.toBe("")
    }
  })

  test("covers the elements in docs/html-dialect.md", () => {
    const doc = readFileSync(new URL("../../../docs/html-dialect.md", import.meta.url), "utf8")
    const text = guide()
    const tags = new Set([...doc.matchAll(/`<([a-z][a-z0-9-]*)/g)].map((m) => m[1]!))
    for (const tag of tags) expect(`${tag}: ${text.includes(`<${tag}`)}`).toBe(`${tag}: true`)
    for (const attr of new Set([...doc.matchAll(/`(data-[a-z-]+)/g)].map((m) => m[1]!))) {
      expect(`${attr}: ${text.includes(attr)}`).toBe(`${attr}: true`)
    }
    expect(TOPICS.length).toBe(7)
  })

  test("the live data example defines its sources, has samples and no template warnings", () => {
    const def = Declarative.define(DATA_EXAMPLE)
    expect(def.errors).toEqual([])
    expect(def.warnings).toEqual([])
    expect(def.specs.map((s) => s.source)).toEqual(["http", "mcp"])
    expect(def.specs.every((s) => s.sample !== undefined)).toBe(true)
    const preview = JSON.stringify(Declarative.preview(DATA_EXAMPLE).root)
    expect(preview).toContain(`"text":"18°"`)
    expect(preview).toContain(`"title":"Standup"`)
    expect(preview).not.toContain("{{")
    expect(guide(["data"])).toContain("## Live data")
  })
})

describe("preview resource", () => {
  test("is served as an MCP App with the protocol handlers inlined", async () => {
    const resources = await withClient((c) => c.listResources())
    expect(resources.resources.find((r) => r.uri === PREVIEW_URI)?.mimeType).toBe(PREVIEW_MIME_TYPE)

    const read = await withClient((c) => c.readResource({ uri: PREVIEW_URI }))
    const content = read.contents[0] as { uri: string; mimeType: string; text: string; _meta?: unknown }
    expect(content.uri).toBe(PREVIEW_URI)
    expect(content.mimeType).toBe("text/html;profile=mcp-app")
    expect(content.text.startsWith("<!DOCTYPE html>")).toBe(true)
    for (
      const method of [
        "ui/initialize",
        "ui/notifications/initialized",
        "ui/notifications/tool-input-partial",
        "ui/notifications/tool-input",
        "ui/notifications/tool-result",
        "ui/notifications/host-context-changed",
        "ui/notifications/size-changed",
        "ui/message",
        "ui/open-link",
        "screenshot_widget",
        "2026-01-26"
      ]
    ) {
      expect(content.text).toContain(method)
    }
    // Self-contained: no external scripts or styles, one inline module.
    expect(content.text).not.toMatch(/<script[^>]+src=/)
    expect(content.text).not.toMatch(/<link[^>]+stylesheet/)
    expect(content.text.match(/<\/script>/g)?.length).toBe(1)
    expect(content.text).toContain(".ow-widget{")
  })
})

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

describe.skipIf(!existsSync(CHROME))("preview in a browser (headless Chrome as a fake MCP Apps host)", () => {
  test("streams, renders, themes, maps actions, resizes and screenshots", async () => {
    const preview = await Effect.runPromise(buildPreview)
    const html = EXAMPLES[2]!.html
    const resultWidget = Schema.encodeSync(Ir.Widget)(HtmlDialect.parse(html, "today-abc123"))
    const dir = mkdtempSync(join(tmpdir(), "omniwidget-host-"))
    const done = Promise.withResolvers<string>()
    const server = Bun.serve({
      port: 0,
      routes: {
        "/": new Response(hostPage(preview, { title: "Today", size: "large", html }, resultWidget), {
          headers: { "content-type": "text/html" }
        }),
        "/done": { POST: async (req) => (done.resolve(await req.text()), new Response("ok")) }
      }
    })
    const chrome = Bun.spawn([
      CHROME,
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      `--user-data-dir=${join(dir, "profile")}`,
      server.url.href
    ], { stdout: "ignore", stderr: "ignore" })
    try {
      const timer = setTimeout(() => done.reject(new Error("The preview did not finish in a browser within 30s")), 30_000)
      const out = JSON.parse(await done.promise.finally(() => clearTimeout(timer)))

      expect(out.received[0]).toBe("ui/initialize")
      expect(out.initialize.protocolVersion).toBe("2026-01-26")
      expect(out.initialize.appCapabilities.tools).toBeDefined()
      expect(out.received).toContain("ui/notifications/initialized")
      expect(out.initialTheme).toBe("dark")
      expect(out.theme).toBe("light")
      // The widget grows as the HTML streams in.
      expect(out.frames.length).toBeGreaterThan(5)
      expect(out.frames.at(-1)).toBeGreaterThan(out.frames.find((n: number) => n > 0))
      expect(out.final).toContain("ow-size-large")
      expect(out.final).toContain("Design review")
      expect(out.messages).toEqual([{ role: "user", content: [{ type: "text", text: "Summarize the standup notes" }] }])
      expect(out.links).toEqual(["https://calendar.example.com/e/42"])
      expect(out.sizes.length).toBeGreaterThan(0)
      expect(out.sizes.at(-1).width).toBeGreaterThanOrEqual(364)
      expect(out.tools.result.tools[0].name).toBe("screenshot_widget")
      expect(out.screenshot).toMatchObject({ mimeType: "image/png", png: true })
      expect(out.screenshot.bytes).toBeGreaterThan(1000)
      if (process.env.OMNIWIDGET_SCREENSHOT) await Bun.write(process.env.OMNIWIDGET_SCREENSHOT, Buffer.from(out.screenshot.data, "base64"))
    } finally {
      chrome.kill()
      await chrome.exited
      await server.stop(true)
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
