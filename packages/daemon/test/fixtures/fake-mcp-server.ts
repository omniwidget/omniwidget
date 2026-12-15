#!/usr/bin/env bun
/**
 * A tiny stdio MCP server for tests: newline-delimited JSON-RPC, no SDK.
 * Speaks only the protocol versions in FAKE_MCP_VERSIONS (default
 * 2025-06-18, so clients have to fall back), and appends every tool call to
 * FAKE_MCP_LOG when set.
 */
import { appendFileSync } from "node:fs"

const versions = (process.env.FAKE_MCP_VERSIONS ?? "2025-06-18").split(",")
const log = process.env.FAKE_MCP_LOG

const tools = [
  { name: "list_events", description: "Upcoming events", inputSchema: { type: "object", properties: { max: { type: "number" } } } },
  { name: "text_json", description: "JSON as text", inputSchema: { type: "object" } },
  { name: "plain", description: "Plain text", inputSchema: { type: "object" } },
  { name: "broken", description: "Always fails", inputSchema: { type: "object" } }
]

const EVENTS = [
  { title: "Standup", start: "2026-12-15T09:30:00Z", url: "https://cal.example/1" },
  { title: "Design review", start: "2026-12-15T13:00:00Z", url: "https://cal.example/2" },
  { title: "1:1", start: "2026-12-15T15:00:00Z" },
  { title: "Retro", start: "2026-12-15T16:00:00Z" }
]

const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + "\n")

const handle = (msg: { id?: number | string; method?: string; params?: any }) => {
  if (msg.id === undefined || msg.method === undefined) return
  switch (msg.method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion
      const protocolVersion = versions.includes(requested) ? requested : versions[0]
      return send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1.0.0" } }
      })
    }
    case "ping":
      return send({ jsonrpc: "2.0", id: msg.id, result: {} })
    case "tools/list":
      return send({ jsonrpc: "2.0", id: msg.id, result: { tools } })
    case "tools/call": {
      const { name, arguments: args = {} } = msg.params ?? {}
      if (log) appendFileSync(log, JSON.stringify({ name, args }) + "\n")
      const result = name === "list_events"
        ? { content: [{ type: "text", text: "events" }], structuredContent: { items: EVENTS.slice(0, args.max ?? 10) } }
        : name === "text_json"
        ? { content: [{ type: "text", text: JSON.stringify({ count: 7 }) }] }
        : name === "plain"
        ? { content: [{ type: "text", text: "just words" }] }
        : { content: [{ type: "text", text: "boom" }], isError: true }
      return send({ jsonrpc: "2.0", id: msg.id, result })
    }
    default:
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unknown method ${msg.method}` } })
  }
}

let buffer = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk: string) => {
  buffer += chunk
  let i: number
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i).trim()
    buffer = buffer.slice(i + 1)
    if (line) handle(JSON.parse(line))
  }
})
process.stdin.on("end", () => process.exit(0))
