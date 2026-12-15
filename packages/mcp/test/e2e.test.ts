/**
 * Chat → desktop, end to end: an agent calls create_widget over MCP with a
 * declarative widget; the instance appears in instances.json; widgetd builds
 * the IR with live data (http right away, shell/mcp only after the user
 * approves), writes pending.json, and picks up approvals and hides.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConfigProvider, Effect, Layer, Logger, Schema } from "effect"
import { McpTest } from "effect/ai"
import { BunFileSystem } from "@effect/platform-bun"
import { Ir, Platform } from "@omniwidget/core"
import { approve, Daemon, DataDir, Files, McpServers, paths, PendingFile, Sources, sources, Watcher } from "@omniwidget/daemon"
import { PROTOCOLS, Registrations } from "../src/Server.ts"
import { approveCommand, WidgetResult } from "../src/Tools.ts"

const FAKE_MCP = new URL("../../daemon/test/fixtures/fake-mcp-server.ts", import.meta.url).pathname
const dataDir = mkdtempSync(join(tmpdir(), "omniwidget-e2e-"))
/** Explicit: the default provider snapshots the environment once per process. */
const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { OMNIWIDGET_DATA_DIR: dataDir } }))
const previous = process.env.OMNIWIDGET_DATA_DIR
let api: ReturnType<typeof Bun.serve>

beforeAll(async () => {
  process.env.OMNIWIDGET_DATA_DIR = dataDir
  api = Bun.serve({ port: 0, routes: { "/wx": Response.json({ current: { temperature_2m: 21.6 } }) } })
  await Bun.write(join(dataDir, "mcp.json"), JSON.stringify({ mcpServers: { calendar: { command: "bun", args: [FAKE_MCP] } } }))
})
afterAll(() => {
  api.stop(true)
  if (previous === undefined) delete process.env.OMNIWIDGET_DATA_DIR
  else process.env.OMNIWIDGET_DATA_DIR = previous
  rmSync(dataDir, { recursive: true, force: true })
})

const html = () => `<ow-widget title="Desk" refresh="300">
  <ow-data name="wx" source="http" url="${api.url.origin}/wx" select="current" sample='{"temperature_2m": 18}'></ow-data>
  <ow-data name="events" source="mcp" server="calendar" tool="list_events" args='{"max":2}' select="items"
           sample='[{"title":"Sample meeting","start":"2026-12-15T09:00:00Z"}]'></ow-data>
  <h2>{{wx.temperature_2m | number:0}}°</h2>
  <ul><li data-each="events" data-href="{{url}}">{{title}}<small>{{start | time}}</small></li></ul>
</ow-widget>`

const decodeResult = Schema.decodeUnknownSync(WidgetResult)
const textOf = (r: { readonly content: ReadonlyArray<unknown> }) => r.content.map((c) => (c as { text?: string }).text ?? "").join("\n")
const readJson = async (path: string) => {
  const f = Bun.file(path)
  return (await f.exists()) ? JSON.parse(await f.text()) : undefined
}
const waitFor = async <A>(what: string, read: () => Promise<A>, ok: (a: A) => boolean) => {
  for (let i = 0; i < 300; i++) {
    const a = await read()
    if (ok(a)) return a
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for ${what}: ${JSON.stringify(await read())}`)
}

const daemonLayer = Watcher.pipe(
  Layer.provideMerge(Daemon.layerNoDeps),
  Layer.provide(McpServers.layerAt(dataDir).pipe(Layer.provide(Layer.merge(Files.layer, Platform.layer)))),
  Layer.provideMerge(Layer.mergeAll(Files.layer, Sources.layerWith(sources), DataDir.layerWith(dataDir), Platform.layer)),
  Layer.provide(Logger.layer([]))
)

test("create_widget → instance → widgetd builds IR with data; approval unlocks mcp", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const client = yield* McpTest.makeClient(Registrations.pipe(Layer.provide(BunFileSystem.layer), Layer.provide(config)), {
      protocols: PROTOCOLS,
      name: "e2e",
      version: "test"
    })

    // 1. The agent creates the widget.
    const created = yield* client.callTool({ name: "create_widget", arguments: { title: "Desk", size: "medium", html: html() } })
    expect(created.isError).toBe(false)
    const result = decodeResult(created.structuredContent)
    const text = textOf(created)
    // The first load ran http for real; the unapproved mcp source fell back to its sample.
    expect(result.data?.mode).toBe("mixed")
    expect(result.data?.status).toEqual({ wx: { state: "ok" }, events: { state: "needs-approval" } })
    expect(JSON.stringify(result.widget.root)).toContain(`"text":"22°"`)
    expect(JSON.stringify(result.widget.root)).toContain("Sample meeting")
    expect(result.approval?.needed).toBe(true)
    expect(result.approval?.pending).toEqual([`MCP calendar → list_events({"max":2})`])
    expect(result.instance).toEqual({ id: result.id, size: "medium", hidden: false })
    expect(text).toContain(`On the desktop as instance ${result.id} (medium)`)
    expect(text).toContain(approveCommand(result.id))
    expect(text).toContain("You can't approve it yourself")

    // 2. The instance and the declarative source are in the shared data dir.
    const instances = yield* Effect.promise(() => readJson(paths(dataDir).instancesFile))
    expect(instances.instances).toEqual([{ id: result.id, widget: result.id, size: "medium", position: { x: 40, y: 60 } }])
    const saved = yield* Effect.promise(() => readJson(join(dataDir, "widgets", `${result.id}.json`)))
    expect(saved.html).toBe(html())

    // 3. widgetd builds it: http data, and "Needs approval" for the mcp source, listed in pending.json.
    yield* Effect.gen(function*() {
      const daemon = yield* Daemon
      expect(yield* daemon.running).toEqual([result.id])
      const p = paths(dataDir)
      const first = yield* Effect.promise(() =>
        waitFor("the first build", () => readJson(p.json(result.id)), (w) => w !== undefined)
      )
      const widget = Schema.decodeUnknownSync(Ir.Widget)(first)
      expect(widget.title).toBe("Desk")
      expect(JSON.stringify(widget.root)).toContain("Needs approval")
      expect(JSON.stringify(widget.root)).toContain(`MCP calendar → list_events({\\"max\\":2})`)
      const pending = Schema.decodeUnknownSync(PendingFile)(yield* Effect.promise(() => readJson(join(dataDir, "pending.json"))))
      expect(pending.pending).toMatchObject([{ instance: result.id, widget: result.id, name: "events", source: "mcp" }])

      const status = yield* client.callTool({ name: "approval_status", arguments: { id: result.id } })
      expect(textOf(status)).toContain("waiting for approval")

      // 4. The user approves (CLI); widgetd notices approvals.json and rebuilds with the MCP data.
      const approved = yield* approve(yield* Files, dataDir, result.id)
      expect(approved.approved).toEqual([`MCP calendar → list_events({"max":2})`])
      const live = yield* Effect.promise(() =>
        waitFor("the approved build", () => readJson(p.json(result.id)), (w) => JSON.stringify(w ?? "").includes("Design review"))
      )
      const root = JSON.stringify(Schema.decodeUnknownSync(Ir.Widget)(live).root)
      expect(root).toContain(`"text":"22°"`)
      expect(root).toContain(`{"title":"Standup","subtitle":"9:30 AM","action":{"_tag":"OpenUrl","url":"https://cal.example/1"}}`)
      expect(root).not.toContain("Needs approval")
      yield* Effect.promise(() =>
        waitFor("pending.json to clear", () => readJson(join(dataDir, "pending.json")), (f) => f?.pending?.length === 0)
      )

      // 5. Now approved, get_widget doesn't hand the agent the MCP data by default: same shape, redacted.
      const redacted = yield* client.callTool({ name: "get_widget", arguments: { id: result.id } })
      const got = decodeResult(redacted.structuredContent)
      expect(got.data?.mode).toBe("live")
      expect(got.data?.redacted).toEqual(["events"])
      expect(got.data?.values.events).toEqual([
        { title: "‹redacted›", start: "‹redacted›", url: "‹redacted›" },
        { title: "‹redacted›", start: "‹redacted›", url: "‹redacted›" }
      ])
      expect(got.data?.values.wx).toEqual({ temperature_2m: 21.6 }) // http data isn't redacted
      expect(JSON.stringify(got.widget.root)).not.toContain("Design review")
      expect(JSON.stringify(got.widget.root)).toContain("‹redacted›")
      expect(JSON.stringify(redacted)).not.toContain("Standup")
      expect(got.approval?.needed).toBe(false)

      // The user opts in (settings.json): get_widget shows widgetd's live build.
      yield* Effect.promise(() => Bun.write(join(dataDir, "settings.json"), JSON.stringify({ shareDataWithAgent: true })))
      const shared = decodeResult((yield* client.callTool({ name: "get_widget", arguments: { id: result.id } })).structuredContent)
      expect(shared.data?.mode).toBe("desktop")
      expect(JSON.stringify(shared.widget.root)).toContain("Design review")

      // A per-instance setting wins over the global one.
      const file = yield* Effect.promise(() => readJson(p.instancesFile))
      file.instances[0].shareDataWithAgent = false
      yield* Effect.promise(() => Bun.write(p.instancesFile, JSON.stringify(file)))
      const perInstance = decodeResult((yield* client.callTool({ name: "get_widget", arguments: { id: result.id } })).structuredContent)
      expect(perInstance.data?.redacted).toEqual(["events"])
      expect(JSON.stringify(perInstance.widget.root)).not.toContain("Design review")
      delete file.instances[0].shareDataWithAgent
      yield* Effect.promise(() => Bun.write(p.instancesFile, JSON.stringify(file)))
      yield* Effect.promise(() => Bun.write(join(dataDir, "settings.json"), "{}"))

      // 6. hide, show at another size, delete.
      yield* client.callTool({ name: "hide_widget", arguments: { id: result.id } })
      expect((yield* Effect.promise(() => readJson(p.instancesFile))).instances[0].hidden).toBe(true)
      const shown = yield* client.callTool({ name: "show_widget", arguments: { id: result.id, size: "large" } })
      expect(shown.structuredContent).toEqual({ id: result.id, instance: { id: result.id, size: "large", hidden: false } })
      expect((yield* Effect.promise(() => readJson(p.instancesFile))).instances[0]).toEqual({
        id: result.id,
        widget: result.id,
        size: "large",
        position: { x: 40, y: 60 }
      })
      yield* Effect.promise(() =>
        waitFor("the large build", () => readJson(p.json(result.id)), (w) => w?.size === "large")
      )
      yield* client.callTool({ name: "delete_widget", arguments: { id: result.id } })
      expect((yield* Effect.promise(() => readJson(p.instancesFile))).instances).toEqual([])
      yield* Effect.promise(() => waitFor("the files to go", () => readJson(p.json(result.id)), (w) => w === undefined))
    }).pipe(Effect.provide(daemonLayer))

    // A second widget with show: false stays off the desktop.
    const hidden = decodeResult(
      (yield* client.callTool({ name: "create_widget", arguments: { title: "Later", html: "<p>Hi</p>", show: false } })).structuredContent
    )
    expect(hidden.instance).toBeUndefined()
    expect(hidden.data).toBeUndefined()
    expect((yield* Effect.promise(() => readJson(paths(dataDir).instancesFile))).instances).toEqual([])
  }).pipe(Effect.scoped))
}, 30_000)

test("the MCP server keeps unknown instance keys and refuses to touch what it doesn't own", async () => {
  await Bun.write(
    paths(dataDir).instancesFile,
    JSON.stringify({ panelLevel: "floating", future: 1, instances: [{ id: "sun-small", widget: "sunrise-sunset", size: "small", custom: "x" }] })
  )
  await Effect.runPromise(Effect.gen(function*() {
    const client = yield* McpTest.makeClient(Registrations.pipe(Layer.provide(BunFileSystem.layer), Layer.provide(config)), { protocols: PROTOCOLS, name: "e2e", version: "test" })
    const created = decodeResult((yield* client.callTool({ name: "create_widget", arguments: { title: "Note", html: "<p>Hi</p>" } })).structuredContent)
    const file = yield* Effect.promise(() => readJson(paths(dataDir).instancesFile))
    expect(file.panelLevel).toBe("floating")
    expect(file.future).toBe(1)
    expect(file.instances[0]).toEqual({ id: "sun-small", widget: "sunrise-sunset", size: "small", custom: "x" })
    expect(file.instances[1]).toMatchObject({ id: created.id, widget: created.id, size: "medium" })
    const hide = yield* client.callTool({ name: "hide_widget", arguments: { id: "sun-small" } })
    expect(hide.isError).toBe(true)

    const unknown = decodeResult((yield* client.callTool({
      name: "create_widget",
      arguments: {
        title: "Mail",
        show: false,
        html: `<ow-data name="m" source="mcp" server="mail" tool="unread"></ow-data><p>{{m.count | shout}}</p>`
      }
    })).structuredContent)
    const warnings = unknown.warnings.join("\n")
    expect(warnings).toContain(`MCP server(s) "mail" aren't in`)
    expect(warnings).toContain("configured: calendar")
    expect(warnings).toContain(`Unknown formatter "shout"`)
    expect(warnings).toContain("No sample for m")
  }).pipe(Effect.scoped))
})
