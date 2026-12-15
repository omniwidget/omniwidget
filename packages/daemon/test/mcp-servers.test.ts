import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Duration, Effect, Layer } from "effect"
import { Platform } from "@omniwidget/core"
import { Files, McpServers, resultToJson } from "../src/index.ts"

const FAKE = new URL("./fixtures/fake-mcp-server.ts", import.meta.url).pathname
let dir = ""
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "widgetd-mcp-"))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

const writeConfig = (servers: Record<string, unknown>) => Bun.write(join(dir, "mcp.json"), JSON.stringify({ mcpServers: servers }))

const withServers = <A, E>(f: (s: McpServers["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function*() {
      return yield* f(yield* McpServers)
    }).pipe(
      Effect.provide(McpServers.layerAt(dir).pipe(Layer.provide(Layer.merge(Files.layer, Platform.layer)))),
      Effect.scoped
    )
  )

const call = (server: string, tool: string, args: Record<string, unknown> = {}) => (s: McpServers["Service"]) =>
  s.call({ server, tool, args, timeout: Duration.seconds(10) })

test("calls tools on a stdio server from mcp.json (with protocol fallback) and converts results to JSON", async () => {
  const log = join(dir, "calls.log")
  await writeConfig({ fake: { command: "bun", args: [FAKE], env: { FAKE_MCP_LOG: log } } })
  const out = await withServers((s) =>
    Effect.all([
      call("fake", "list_events", { max: 2 })(s),
      call("fake", "text_json")(s),
      call("fake", "plain")(s),
      s.names
    ])
  )
  expect(out[0]).toEqual({
    items: [
      { title: "Standup", start: "2026-12-15T09:30:00Z", url: "https://cal.example/1" },
      { title: "Design review", start: "2026-12-15T13:00:00Z", url: "https://cal.example/2" }
    ]
  })
  expect(out[1]).toEqual({ count: 7 })
  expect(out[2]).toBe("just words")
  expect(out[3]).toEqual(["fake"])
  const calls = (await Bun.file(log).text()).trim().split("\n").map((l) => JSON.parse(l))
  expect(calls).toEqual([
    { name: "list_events", args: { max: 2 } },
    { name: "text_json", args: {} },
    { name: "plain", args: {} }
  ])
}, 20_000)

test("tool errors, unknown tools, unknown servers and a missing config fail with clear messages", async () => {
  await writeConfig({ fake: { command: "bun", args: [FAKE], env: { FAKE_MCP_VERSIONS: "2025-11-25" } } })
  const messages = await withServers((s) =>
    Effect.all([
      call("fake", "broken")(s),
      call("fake", "nope")(s),
      call("other", "x")(s)
    ].map((e) => Effect.flip(e).pipe(Effect.map((err) => err.message))))
  )
  expect(messages[0]).toContain("broken returned an error: boom")
  expect(messages[1]).toContain(`has no tool "nope"`)
  expect(messages[2]).toContain(`no server "other"`)
  await rm(join(dir, "mcp.json"))
  const missing = await withServers((s) => Effect.flip(call("fake", "plain")(s)))
  expect(missing.message).toContain("mcp.json")
}, 20_000)

test("resultToJson prefers structuredContent, then JSON text, then text", () => {
  expect(resultToJson({ content: [], structuredContent: { a: 1 } })).toEqual({ a: 1 })
  expect(resultToJson({ content: [{ type: "text", text: "[1,2]" }] })).toEqual([1, 2])
  expect(resultToJson({ content: [{ type: "text", text: "hi" }, { type: "image", data: "" }] })).toBe("hi")
})
