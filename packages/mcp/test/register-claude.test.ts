import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { apply, claudeCodeCommand, DEFAULT_CONFIG, entry, MAIN, merge } from "../../../scripts/register-claude.ts"

const SCRIPT = new URL("../../../scripts/register-claude.ts", import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), "register-claude-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test("prints the Desktop snippet and the claude mcp add command without changing anything", () => {
  const config = join(dir, "never-written.json")
  const out = Bun.spawnSync(["bun", SCRIPT, "--config", config], { env: { ...process.env, OMNIWIDGET_DATA_DIR: "" } })
  expect(out.exitCode).toBe(0)
  const text = out.stdout.toString()
  expect(text).toContain(`"command": "${process.execPath}"`)
  expect(text).toContain(MAIN)
  expect(text).toContain(`claude mcp add --scope user omniwidget -- ${process.execPath} ${MAIN}`)
  expect(text).toContain("Nothing was changed")
  expect(Bun.file(config).size).toBe(0)
  expect(DEFAULT_CONFIG).toEndWith("Library/Application Support/Claude/claude_desktop_config.json")
})

test("--apply backs up the config and merges only mcpServers.<name>", async () => {
  const config = join(dir, "claude_desktop_config.json")
  const original = { globalShortcut: "Cmd+Space", mcpServers: { other: { command: "x" }, omniwidget: { command: "old" } } }
  await Bun.write(config, JSON.stringify(original))
  const e = entry({ bun: "/opt/bun", dataDir: "/tmp/ow data" })
  const backup = await apply(config, "omniwidget", e, new Date("2026-12-15T10:00:00Z"))
  expect(backup).toBe(`${config}.2026-12-15T10-00-00-000Z.bak`)
  expect(JSON.parse(await Bun.file(backup!).text())).toEqual(original)
  expect(JSON.parse(await Bun.file(config).text())).toEqual({
    globalShortcut: "Cmd+Space",
    mcpServers: { other: { command: "x" }, omniwidget: { command: "/opt/bun", args: [MAIN], env: { OMNIWIDGET_DATA_DIR: "/tmp/ow data" } } }
  })
  expect(claudeCodeCommand("omniwidget", e)).toBe(
    `claude mcp add --scope user -e 'OMNIWIDGET_DATA_DIR=/tmp/ow data' omniwidget -- /opt/bun ${MAIN}`
  )
  // A broken config is left alone.
  await Bun.write(config, "{ not json")
  await expect(apply(config, "omniwidget", e)).rejects.toThrow("isn't valid JSON")
  expect(await Bun.file(config).text()).toBe("{ not json")
  expect(readdirSync(dir).filter((f) => f.endsWith(".bak"))).toHaveLength(1)
  expect(merge({}, "a", e)).toEqual({ mcpServers: { a: e } })
})
