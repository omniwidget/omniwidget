import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { VERSION } from "@omniwidget/core"

const ROOT = resolve(import.meta.dir, "../../..")
const PACK_SCRIPT = join(ROOT, "scripts", "pack-npm.ts")
const DIST_NPM = join(ROOT, "dist", "npm")
const BIN_CLI = join(DIST_NPM, "bin", "omniwidget.mjs")
const BIN_MCP = join(DIST_NPM, "bin", "omniwidget-mcp.mjs")

const dataDir = mkdtempSync(join(tmpdir(), "omniwidget-pack-test-"))

beforeAll(() => {
  const res = Bun.spawnSync(["bun", PACK_SCRIPT, "--check"], { cwd: ROOT })
  if (res.exitCode !== 0) {
    throw new Error(`pack-npm.ts --check failed: ${res.stderr.toString()}`)
  }
})

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

test("omniwidget --version, --help, and daemon --help work from dist/npm", () => {
  const v = Bun.spawnSync(["bun", BIN_CLI, "--version"])
  expect(v.exitCode).toBe(0)
  expect(v.stdout.toString().trim()).toBe(VERSION)

  const h = Bun.spawnSync(["bun", BIN_CLI, "--help"])
  expect(h.exitCode).toBe(0)
  expect(h.stdout.toString()).toContain("omniwidget mcp")
  expect(h.stdout.toString()).toContain("omniwidget daemon")

  const dh = Bun.spawnSync(["bun", BIN_CLI, "daemon", "--help"])
  expect(dh.exitCode).toBe(0)
  expect(dh.stdout.toString()).toContain("usage: widgetd")

  const sd = Bun.spawnSync(["bun", BIN_CLI, "setup", "--dry-run"])
  expect(sd.exitCode).toBe(0)
  expect(sd.stdout.toString()).toContain("omniwidget setup will:")
  expect(sd.stdout.toString()).toContain("Dry run: nothing was written.")
})

test("omniwidget-mcp serves initialize, tools/list, and prebuilt preview.html over stdio", async () => {
  const proc = Bun.spawn(["bun", BIN_MCP], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, OMNIWIDGET_DATA_DIR: dataDir }
  })

  const decoder = new TextDecoder()
  const reader = proc.stdout.getReader()
  let buffer = ""
  const pending = new Map<number, (msg: Record<string, unknown>) => void>()

  const pump = (async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        const msg = JSON.parse(line) as Record<string, unknown>
        if (typeof msg.id === "number") {
          const resolveFn = pending.get(msg.id)
          if (resolveFn) {
            pending.delete(msg.id)
            resolveFn(msg)
          }
        }
      }
    }
  })()

  const request = (id: number, method: string, params?: unknown) =>
    new Promise<Record<string, unknown>>((resolveFn, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 10_000)
      pending.set(id, (msg) => {
        clearTimeout(timer)
        resolveFn(msg)
      })
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    })

  const notify = (method: string, params?: unknown) => {
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n")
  }

  try {
    const init = await request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } },
      clientInfo: { name: "pack-test", version: "1.0.0" }
    })
    const initResult = init.result as { serverInfo: { name: string; version: string } }
    expect(initResult.serverInfo.name).toBe("omniwidget")
    expect(initResult.serverInfo.version).toBe(VERSION)

    notify("notifications/initialized")

    const tools = await request(2, "tools/list", {})
    const toolNames = ((tools.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name)
    expect(toolNames).toContain("create_widget")
    expect(toolNames).toContain("widget_guide")

    const preview = await request(3, "resources/read", { uri: "ui://omniwidget/preview.html" })
    const contents = (preview.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }).contents
    expect(contents[0]?.uri).toBe("ui://omniwidget/preview.html")
    expect(contents[0]?.mimeType).toBe("text/html;profile=mcp-app")
    expect(contents[0]?.text).toContain("<!DOCTYPE html>")
    expect(contents[0]?.text).toContain("omniwidget preview")
  } finally {
    proc.stdin.end()
    proc.kill()
    await proc.exited
    await pump.catch(() => {})
  }
})
