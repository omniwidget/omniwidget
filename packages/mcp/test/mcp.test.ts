import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import { McpTest } from "effect/ai"
import { BunFileSystem } from "@effect/platform-bun"
import { Declarative, HtmlDialect, Ir } from "@omniwidget/core"
import { McpSchema } from "effect/ai"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DATA_EXAMPLE, ELEMENTS, EXAMPLES, guide, TOPICS } from "../src/Guide.ts"
import { PREVIEW_MIME_TYPE, PREVIEW_URI } from "../src/Preview.ts"
import { PROTOCOLS, Registrations } from "../src/Server.ts"
import { WidgetResult } from "../src/Tools.ts"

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

/** What an MCP Apps host advertises. */
const UI_CAPABILITIES = new McpSchema.ClientCapabilities({
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [PREVIEW_MIME_TYPE] } }
})

/** Runs `f` against a fresh in-memory client of the real server registrations (an MCP Apps host unless `ui: false`). */
const withClient = <A, E>(f: (client: McpTest.Client) => Effect.Effect<A, E>, options?: { readonly ui?: boolean }) =>
  Effect.runPromise(
    Effect.gen(function*() {
      const client = yield* McpTest.makeClient(Registrations.pipe(Layer.provide(BunFileSystem.layer), Layer.provide(config)), {
        protocols: PROTOCOLS,
        name: "omniwidget",
        version: "test",
        ...(options?.ui === false ? {} : { clientCapabilities: UI_CAPABILITIES })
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
    // Tool visibility (MCP Apps): the preview never calls these.
    expect(byName.get("approval_status")?._meta).toEqual({ ui: { visibility: ["model"] } })
    expect(byName.get("widget_guide")?._meta).toEqual({ ui: { visibility: ["model"] } })
    expect(byName.get("list_widgets")?._meta).toBeUndefined()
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

  test("syncs external file creation, modification, and deletion in widgets/", async () => {
    const extId = "ext-sync-1"
    const extPath = join(dataDir, "widgets", `${extId}.json`)
    const makeStored = (title: string) => ({
      id: extId,
      html: `<ow-widget title="${title}"><p>${title}</p></ow-widget>`,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      widget: HtmlDialect.parse(`<ow-widget id="${extId}" title="${title}"><p>${title}</p></ow-widget>`)
    })

    await withClient((c) =>
      Effect.gen(function*() {
        writeFileSync(extPath, JSON.stringify(makeStored("External v1")))
        const listed1 = textOf(yield* c.callTool({ name: "list_widgets", arguments: {} }))
        expect(listed1).toContain(extId)
        expect(listed1).toContain("External v1")

        const got1 = decodeResult((yield* c.callTool({ name: "get_widget", arguments: { id: extId } })).structuredContent)
        expect(got1.title).toBe("External v1")

        writeFileSync(extPath, JSON.stringify(makeStored("External v2 updated")))
        const listed2 = textOf(yield* c.callTool({ name: "list_widgets", arguments: {} }))
        expect(listed2).toContain("External v2 updated")

        const got2 = decodeResult((yield* c.callTool({ name: "get_widget", arguments: { id: extId } })).structuredContent)
        expect(got2.title).toBe("External v2 updated")

        rmSync(extPath)
        const listed3 = textOf(yield* c.callTool({ name: "list_widgets", arguments: {} }))
        expect(listed3).not.toContain(extId)

        const got3 = yield* c.callTool({ name: "get_widget", arguments: { id: extId } })
        expect(got3.isError).toBe(true)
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

describe("raw HTML warnings", () => {
  test("name the element and say what to use instead", async () => {
    const { analyze } = await import("../src/Widgets.ts")
    const warnings = analyze(HtmlDialect.parse(`<ow-widget title="x">
      <svg viewBox="0 0 10 10"><defs><filter id="f"></filter></defs><rect width="5" height="5" filter="url(#f)"/></svg>
      <canvas></canvas><table><tr><td>1</td></tr></table><figure data-chart="pie" data-points="1,2"></figure>
      <svg viewBox="0 0 10 10"><circle r="4"/></svg>
    </ow-widget>`)).warnings
    expect(warnings).toEqual([
      "<svg>: unsupported SVG element <filter>: use paths and fills only (no blur or shadow effects). Kept as raw HTML: web surfaces draw it, native widgets only show a snapshot (or nothing).",
      "<canvas>: needs a script, and scripts never run in widgets. Use data-chart for charts, or <svg> with paths and fills for drawings. Kept as raw HTML: web surfaces draw it, native widgets only show a snapshot (or nothing).",
      "<table>: use <dl> for label/value pairs, or <ul> with data-accessory for rows. Kept as raw HTML: web surfaces draw it, native widgets only show a snapshot (or nothing).",
      "<figure data-chart=\"pie\">: data-chart must be line, bar or area. Kept as raw HTML: web surfaces draw it, native widgets only show a snapshot (or nothing)."
    ])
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

describe("MCP Apps capability", () => {
  test("clients without the UI extension get the same tools without _meta.ui, and calls still work", async () => {
    const { tools, created } = await withClient((c) =>
      Effect.gen(function*() {
        const tools = yield* c.listTools()
        const created = yield* c.callTool({ name: "create_widget", arguments: { title: "Plain", html: SAMPLE, show: false } })
        return { tools, created }
      }), { ui: false })
    expect(tools.tools.map((t) => t.name).sort()).toEqual(
      ["approval_status", "create_widget", "delete_widget", "get_widget", "hide_widget", "list_widgets", "show_widget", "update_widget", "widget_guide"]
    )
    for (const tool of tools.tools) expect(JSON.stringify(tool._meta ?? {})).not.toContain("ui")
    expect(tools.tools.find((t) => t.name === "create_widget")?.inputSchema.required).toEqual(["title", "html"])
    expect(created.isError).toBeFalsy()
    expect(textOf(created)).toContain(`Created widget "Plain"`)
    // Invalid arguments are still rejected by the tool's schema.
    const bad = await withClient((c) => Effect.exit(c.callTool({ name: "get_widget", arguments: { id: "Not An Id" } })), { ui: false })
    expect(String(bad)).toMatch(/Expected|pattern|isError|InvalidParams/)
  })
})

describe("preview resource", () => {
  test("declares _meta.ui on the resources/list entry and on the content; imageDomains become csp.resourceDomains", async () => {
    const resources = await withClient((c) => c.listResources())
    expect(resources.resources.find((r) => r.uri === PREVIEW_URI)?._meta).toEqual({ ui: { prefersBorder: false } })
    await Bun.write(join(dataDir, "settings.json"), JSON.stringify({ imageDomains: ["https://images.example.com", "javascript:alert(1)"] }))
    try {
      const read = await withClient((c) => c.readResource({ uri: PREVIEW_URI }))
      expect((read.contents[0] as { _meta?: unknown })._meta).toEqual({
        ui: { prefersBorder: false, csp: { resourceDomains: ["https://images.example.com"] } }
      })
      const listed = await withClient((c) => c.listResources())
      expect(listed.resources.find((r) => r.uri === PREVIEW_URI)?._meta).toEqual({
        ui: { prefersBorder: false, csp: { resourceDomains: ["https://images.example.com"] } }
      })
    } finally {
      rmSync(join(dataDir, "settings.json"), { force: true })
    }
  })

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
