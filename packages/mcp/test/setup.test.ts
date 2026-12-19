import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Declarative, Ir } from "@omniwidget/core"
import { runSetup, runUninstall, SKILL_MD } from "../../../scripts/setup.ts"

const ROOT = resolve(import.meta.dir, "../../..")
const temps: Array<string> = []

const makeTempHome = () => {
  const dir = mkdtempSync(join(tmpdir(), "omniwidget-setup-test-"))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

test("embedded SKILL_MD matches skills/omniwidget/SKILL.md", async () => {
  const fileText = await Bun.file(join(ROOT, "skills", "omniwidget", "SKILL.md")).text()
  expect(SKILL_MD).toBe(fileText)
})

test("SKILL.md HTML reference examples pass Declarative.define and preview with zero Html fallbacks", async () => {
  const text = await Bun.file(join(ROOT, "skills", "omniwidget", "SKILL.md")).text()
  const blocks = [...text.matchAll(/```html\n([\s\S]*?)```/g)].map((m) => m[1]!)
  expect(blocks.length).toBeGreaterThanOrEqual(2)

  const findHtml = (node: Ir.Node): Array<string> => {
    switch (node._tag) {
      case "Html":
        return [node.html]
      case "Stack":
        return node.children.flatMap(findHtml)
      case "Raster":
        return findHtml(node.of)
      default:
        return []
    }
  }

  for (const html of blocks) {
    const def = Declarative.define(html)
    expect(def.errors).toEqual([])
    expect(def.warnings).toEqual([])
    for (const spec of def.specs) expect(spec.sample).toBeDefined()
    const widget = Declarative.preview(html, "skill-example")
    expect(findHtml(widget.root)).toEqual([])
  }
})

test("runSetup installs skills and MCP servers across all detected agents, is idempotent, and runUninstall cleans up", async () => {
  const home = makeTempHome()

  // Seed all 7 agent configs with pre-existing entries that must survive untouched.
  mkdirSync(join(home, "Library", "Application Support", "Claude"), { recursive: true })
  writeFileSync(
    join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
    JSON.stringify({ mcpServers: { existing: { command: "foo", args: ["bar"] } }, preferences: { theme: "dark" } }, null, 2)
  )

  mkdirSync(join(home, ".claude"), { recursive: true })
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({ numStartups: 42, mcpServers: { other: { type: "stdio", command: "other", args: [] } } }, null, 2)
  )

  mkdirSync(join(home, ".codex"), { recursive: true })
  writeFileSync(
    join(home, ".codex", "config.toml"),
    'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other"\nargs = ["mcp"]\n'
  )

  mkdirSync(join(home, ".cursor"), { recursive: true })
  writeFileSync(
    join(home, ".cursor", "mcp.json"),
    JSON.stringify({ mcpServers: { github: { command: "gh-mcp", args: [] } } }, null, 2)
  )

  mkdirSync(join(home, ".config", "opencode"), { recursive: true })
  writeFileSync(
    join(home, ".config", "opencode", "opencode.json"),
    JSON.stringify({ model: "claude", mcp: { timeout: { request: 60 }, servers: { exa: { type: "local", command: ["exa"] } } } }, null, 2)
  )

  mkdirSync(join(home, ".pi", "agent"), { recursive: true })
  writeFileSync(
    join(home, ".pi", "agent", "mcp.json"),
    JSON.stringify({ mcpServers: { alphaxiv: { command: "ax", args: [] } } }, null, 2)
  )

  mkdirSync(join(home, ".gemini", "config"), { recursive: true })
  writeFileSync(
    join(home, ".gemini", "config", "mcp_config.json"),
    JSON.stringify({ mcpServers: { browse: { command: "browse", args: [], disabled: false } } }, null, 2)
  )

  const logs: Array<string> = []
  const opts = {
    homeDir: home,
    platform: "darwin" as const,
    env: {},
    which: (bin: string) => (bin === "omniwidget" ? "/opt/homebrew/bin/omniwidget" : null),
    execPath: "/opt/homebrew/bin/omniwidget",
    mainPath: "/nonexistent/packages/mcp/src/main.ts",
    yes: true,
    log: (line: string) => logs.push(line)
  }

  // Run twice to verify idempotency.
  expect(await runSetup(opts)).toBe(0)
  expect(await runSetup(opts)).toBe(0)

  // Skills written to all 4 dirs.
  for (const rel of [".claude/skills", ".codex/skills", ".gemini/config/skills", ".agents/skills"]) {
    const p = join(home, rel, "omniwidget", "SKILL.md")
    expect(existsSync(p)).toBe(true)
    expect(readFileSync(p, "utf8")).toBe(SKILL_MD)
  }

  // Claude Desktop
  const desktop = JSON.parse(readFileSync(join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"), "utf8"))
  expect(desktop.preferences.theme).toBe("dark")
  expect(desktop.mcpServers.existing).toEqual({ command: "foo", args: ["bar"] })
  expect(desktop.mcpServers.omniwidget).toEqual({ command: "/opt/homebrew/bin/omniwidget", args: ["mcp"] })

  // Claude Code
  const claudeCode = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"))
  expect(claudeCode.numStartups).toBe(42)
  expect(claudeCode.mcpServers.other).toEqual({ type: "stdio", command: "other", args: [] })
  expect(claudeCode.mcpServers.omniwidget).toEqual({ type: "stdio", command: "/opt/homebrew/bin/omniwidget", args: ["mcp"] })

  // Codex TOML (idempotent: only one [mcp_servers.omniwidget] header)
  const codex = readFileSync(join(home, ".codex", "config.toml"), "utf8")
  expect(codex).toContain('model = "gpt-5"')
  expect(codex).toContain('[mcp_servers.other]')
  expect(codex.match(/\[mcp_servers\.omniwidget\]/g)?.length).toBe(1)
  expect(codex).toContain('command = "/opt/homebrew/bin/omniwidget"')
  expect(codex).toContain('args = ["mcp"]')

  // Cursor
  const cursor = JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8"))
  expect(cursor.mcpServers.github).toBeDefined()
  expect(cursor.mcpServers.omniwidget).toEqual({ command: "/opt/homebrew/bin/omniwidget", args: ["mcp"] })

  // OpenCode (preserves mcp.timeout and mcp.servers.exa)
  const opencode = JSON.parse(readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8"))
  expect(opencode.model).toBe("claude")
  expect(opencode.mcp.timeout).toEqual({ request: 60 })
  expect(opencode.mcp.servers.exa).toEqual({ type: "local", command: ["exa"] })
  expect(opencode.mcp.servers.omniwidget).toEqual({ type: "local", command: ["/opt/homebrew/bin/omniwidget", "mcp"] })

  // Pi
  const pi = JSON.parse(readFileSync(join(home, ".pi", "agent", "mcp.json"), "utf8"))
  expect(pi.mcpServers.alphaxiv).toBeDefined()
  expect(pi.mcpServers.omniwidget).toEqual({ command: "/opt/homebrew/bin/omniwidget", args: ["mcp"] })

  // Antigravity
  const gemini = JSON.parse(readFileSync(join(home, ".gemini", "config", "mcp_config.json"), "utf8"))
  expect(gemini.mcpServers.browse).toBeDefined()
  expect(gemini.mcpServers.omniwidget).toEqual({ command: "/opt/homebrew/bin/omniwidget", args: ["mcp"], disabled: false })

  expect(logs.join("\n")).toContain("omniwidget setup will:")
  expect(logs.join("\n")).toContain("Left to do:")

  // Uninstall removes only omniwidget entries and skills.
  expect(await runUninstall({ homeDir: home, platform: "darwin", env: {}, which: opts.which, yes: true, log: () => {} })).toBe(0)

  for (const rel of [".claude/skills", ".codex/skills", ".gemini/config/skills", ".agents/skills"]) {
    expect(existsSync(join(home, rel, "omniwidget"))).toBe(false)
  }
  expect(JSON.parse(readFileSync(join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"), "utf8")).mcpServers.omniwidget).toBeUndefined()
  expect(JSON.parse(readFileSync(join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"), "utf8")).mcpServers.existing).toBeDefined()
  expect(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers.omniwidget).toBeUndefined()
  expect(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers.other).toBeDefined()
  expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).not.toContain("[mcp_servers.omniwidget]")
  expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toContain("[mcp_servers.other]")
  expect(JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers.omniwidget).toBeUndefined()
  expect(JSON.parse(readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8")).mcp.servers.omniwidget).toBeUndefined()
  expect(JSON.parse(readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8")).mcp.servers.exa).toBeDefined()
  expect(JSON.parse(readFileSync(join(home, ".pi", "agent", "mcp.json"), "utf8")).mcpServers.omniwidget).toBeUndefined()
  expect(JSON.parse(readFileSync(join(home, ".gemini", "config", "mcp_config.json"), "utf8")).mcpServers.omniwidget).toBeUndefined()
})
