#!/usr/bin/env bun
/**
 * Interactive multi-agent setup and uninstall for omniwidget:
 *
 *   omniwidget setup [--yes|-y] [--dry-run] [--package] [--name <name>] [--data-dir <dir>]
 *   omniwidget uninstall [--yes|-y] [--dry-run] [--name <name>]
 *
 * Installs the `omniwidget` skill and registers the `omniwidget` MCP server
 * across detected coding agents (Claude Desktop, Claude Code, Codex, Cursor,
 * OpenCode, Pi, Antigravity, and ~/.agents/skills), preserving unrelated config.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { parseArgs } from "node:util"

export const SKILL_MD = `---
name: omniwidget
description: >
  Use when the user asks to create, update, preview, list, or place a desktop,
  phone, Raycast, or chat widget, live status card, countdown, monitor, or
  mini-dashboard. Authors semantic HTML widgets with live streaming previews
  and desktop placement through the omniwidget MCP server.
---

<!-- Installed by \`omniwidget setup\`, which rewrites this file; \`omniwidget uninstall\` removes it. -->

Use the \`omniwidget\` MCP server whenever the user asks for a widget, live status card, mini-dashboard, or desktop/phone tile.

1. Call \`widget_guide\` on the \`omniwidget\` MCP server before your first \`create_widget\` (pass \`topics\` if you only need specific sections). If the \`omniwidget\` MCP server is disconnected, tell the user to run \`npx omniwidget@latest setup\` (or \`omniwidget setup\`) and restart their agent.
2. Write ordinary semantic HTML inside \`<ow-widget title="..." size="small|medium|large|wide" background="#..." foreground="#...">\`: headings/paragraphs → \`Text\`, \`<meter>\`/\`<progress>\` → \`Gauge\`, \`<dl><dt>/<dd>\` → \`Stat\`, \`<ul>\`/\`<ol>\` → \`List\`, \`data-chart="line|bar|area"\` → \`Chart\`, simple \`<svg viewBox="...">\` → native \`Vector\`, \`<ow-state>\` + \`data-set\` / \`data-show-if\` / \`data-page\` → interactive local state. Never write \`<script>\` or external CSS.
3. For live data, declare \`<ow-data name="..." source="http|shell|mcp" ... sample='...'>\` (always provide \`sample\` JSON matching the selected data so streaming previews render right away) and bind values with \`{{...}}\`, \`data-each\`, and \`data-if\`.
4. Call \`create_widget\` (or \`update_widget\`) so the host renders the live MCP Apps preview and \`widgetd\` puts it on the desktop. If \`approval.needed\` is true (\`shell\` or \`mcp\` sources) or \`login.needed\` is true (OAuth MCP servers), relay \`approval.instructions\` / \`login.instructions\` to the user — never attempt to bypass approvals.
`

export interface SetupOptions {
  readonly homeDir?: string
  readonly platform?: NodeJS.Platform
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly which?: (bin: string) => string | null | undefined
  readonly execPath?: string
  readonly mainPath?: string
  readonly name?: string
  readonly dataDir?: string | undefined
  readonly usePackage?: boolean
  readonly yes?: boolean
  readonly dryRun?: boolean
  readonly promptConfirm?: (question: string) => Promise<boolean>
  readonly log?: (line: string) => void
  readonly error?: (line: string) => void
}

export interface UninstallOptions {
  readonly homeDir?: string
  readonly platform?: NodeJS.Platform
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly which?: (bin: string) => string | null | undefined
  readonly name?: string
  readonly yes?: boolean
  readonly dryRun?: boolean
  readonly promptConfirm?: (question: string) => Promise<boolean>
  readonly log?: (line: string) => void
  readonly error?: (line: string) => void
}

export interface ResolvedCommand {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}

const DEFAULT_MAIN = resolve(import.meta.dir, "..", "packages", "mcp", "src", "main.ts")

const defaultWhich = (bin: string): string | null => {
  if (typeof globalThis.Bun !== "undefined") return Bun.which(bin)
  return null
}

export const claudeDesktopPath = (
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env
): string => {
  if (platform === "darwin") return join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json")
  if (platform === "win32") return join(env.APPDATA ?? join(homeDir, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
  return join(env.XDG_CONFIG_HOME ?? join(homeDir, ".config"), "Claude", "claude_desktop_config.json")
}

export const resolveCommand = (opts: {
  readonly execPath: string
  readonly mainPath: string
  readonly which: (bin: string) => string | null | undefined
  readonly usePackage: boolean
  readonly dataDir?: string | undefined
}): ResolvedCommand => {
  const env = opts.dataDir ? { OMNIWIDGET_DATA_DIR: resolve(opts.dataDir) } : undefined
  const isCompiled = basename(opts.execPath) === "omniwidget"
  if (isCompiled && !opts.usePackage) {
    return { command: opts.which("omniwidget") ?? opts.execPath, args: ["mcp"], ...(env ? { env } : {}) }
  }
  if (!opts.usePackage && existsSync(opts.mainPath)) {
    return { command: opts.execPath, args: [opts.mainPath], ...(env ? { env } : {}) }
  }
  const owBin = opts.which("omniwidget")
  if (owBin) return { command: owBin, args: ["mcp"], ...(env ? { env } : {}) }
  const bunxBin = opts.which("bunx")
  if (bunxBin) return { command: bunxBin, args: ["omniwidget@latest", "mcp"], ...(env ? { env } : {}) }
  return { command: opts.which("npx") ?? "npx", args: ["-y", "omniwidget@latest", "mcp"], ...(env ? { env } : {}) }
}

const atomicWrite = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, content, "utf8")
  renameSync(tmp, path)
}

const readJsonObject = (path: string): Record<string, unknown> => {
  if (!existsSync(path)) return {}
  const raw = readFileSync(path, "utf8")
  if (raw.trim() === "") return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(`${path} isn't valid JSON (${err instanceof Error ? err.message : String(err)}); fix it first, nothing was changed`)
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} isn't a JSON object; nothing was changed`)
  }
  return parsed as Record<string, unknown>
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v)

const upsertJsonMcpServer = (
  path: string,
  name: string,
  entry: Record<string, unknown>,
  mode: "mcpServers" | "opencode"
): void => {
  const root = readJsonObject(path)
  if (mode === "opencode") {
    const mcp = isRecord(root.mcp) ? { ...root.mcp } : {}
    const servers = isRecord(mcp.servers) ? { ...mcp.servers } : {}
    servers[name] = entry
    mcp.servers = servers
    root.mcp = mcp
  } else {
    const servers = isRecord(root.mcpServers) ? { ...root.mcpServers } : {}
    servers[name] = entry
    root.mcpServers = servers
  }
  atomicWrite(path, JSON.stringify(root, null, 2) + "\n")
}

const removeJsonMcpServer = (path: string, name: string, mode: "mcpServers" | "opencode"): boolean => {
  if (!existsSync(path)) return false
  const root = readJsonObject(path)
  if (mode === "opencode") {
    if (!isRecord(root.mcp) || !isRecord(root.mcp.servers) || !(name in root.mcp.servers)) return false
    const servers = { ...root.mcp.servers }
    delete servers[name]
    root.mcp = { ...root.mcp, servers }
  } else {
    if (!isRecord(root.mcpServers) || !(name in root.mcpServers)) return false
    const servers = { ...root.mcpServers }
    delete servers[name]
    root.mcpServers = servers
  }
  atomicWrite(path, JSON.stringify(root, null, 2) + "\n")
  return true
}

const tomlQuote = (s: string): string => JSON.stringify(s)

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const buildCodexSection = (name: string, cmd: ResolvedCommand): string => {
  const lines = [
    `[mcp_servers.${name}]`,
    `command = ${tomlQuote(cmd.command)}`,
    `args = [${cmd.args.map(tomlQuote).join(", ")}]`
  ]
  if (cmd.env && Object.keys(cmd.env).length > 0) {
    lines.push("", `[mcp_servers.${name}.env]`)
    for (const [k, v] of Object.entries(cmd.env)) {
      lines.push(`${k} = ${tomlQuote(v)}`)
    }
  }
  return lines.join("\n")
}

export const stripCodexSection = (content: string, name: string): { readonly text: string; readonly removed: boolean } => {
  const headerRe = new RegExp(`^\\[mcp_servers\\.${escapeRegExp(name)}(?:\\.env)?\\]\\s*$`)
  const anyHeaderRe = /^\[.*\]\s*$/
  const lines = content.split(/\r?\n/)
  const out: Array<string> = []
  let skipping = false
  let removed = false
  for (const line of lines) {
    if (headerRe.test(line)) {
      skipping = true
      removed = true
      continue
    }
    if (skipping && anyHeaderRe.test(line)) {
      skipping = false
    }
    if (!skipping) out.push(line)
  }
  if (!removed) return { text: content, removed: false }
  const cleaned = out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()
  return { text: cleaned ? `${cleaned}\n` : "", removed: true }
}

export const upsertCodexToml = (path: string, name: string, cmd: ResolvedCommand): void => {
  const existing = existsSync(path) ? readFileSync(path, "utf8") : ""
  const base = stripCodexSection(existing, name).text.trimEnd()
  const section = buildCodexSection(name, cmd)
  const next = base ? `${base}\n\n${section}\n` : `${section}\n`
  atomicWrite(path, next)
}

interface SkillTarget {
  readonly label: string
  readonly dir: string
  readonly wroteMessage: string
}

interface McpTarget {
  readonly agent: string
  readonly path: string
  readonly apply: (cmd: ResolvedCommand) => void
  readonly remove: () => boolean
}

const detectSkillTargets = (
  homeDir: string,
  which: (bin: string) => string | null | undefined
): ReadonlyArray<SkillTarget> => {
  const targets: Array<SkillTarget> = []
  if (existsSync(join(homeDir, ".claude")) || existsSync(join(homeDir, ".claude.json")) || Boolean(which("claude"))) {
    const dir = join(homeDir, ".claude", "skills")
    targets.push({ label: "Claude Code", dir, wroteMessage: `Wrote Claude Code's skill in ${dir}` })
  }
  if (existsSync(join(homeDir, ".codex")) || Boolean(which("codex"))) {
    const dir = join(homeDir, ".codex", "skills")
    targets.push({ label: "Codex", dir, wroteMessage: `Wrote Codex's skill in ${dir}` })
  }
  if (
    existsSync(join(homeDir, ".gemini", "config")) ||
    existsSync(join(homeDir, ".gemini", "antigravity")) ||
    existsSync(join(homeDir, ".gemini"))
  ) {
    const dir = join(homeDir, ".gemini", "config", "skills")
    targets.push({ label: "Antigravity", dir, wroteMessage: `Wrote Antigravity's skill in ${dir}` })
  }
  const agentsDir = join(homeDir, ".agents", "skills")
  targets.push({
    label: "Agents that read ~/.agents/skills",
    dir: agentsDir,
    wroteMessage: `Wrote the skill in ${agentsDir}, for agents that read it`
  })
  return targets
}

const detectMcpTargets = (
  homeDir: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  which: (bin: string) => string | null | undefined,
  name: string
): ReadonlyArray<McpTarget> => {
  const targets: Array<McpTarget> = []

  const desktopCfg = claudeDesktopPath(homeDir, platform, env)
  if (existsSync(dirname(desktopCfg)) || existsSync(desktopCfg)) {
    targets.push({
      agent: "Claude Desktop",
      path: desktopCfg,
      apply: (cmd) => upsertJsonMcpServer(desktopCfg, name, { command: cmd.command, args: cmd.args, ...(cmd.env ? { env: cmd.env } : {}) }, "mcpServers"),
      remove: () => removeJsonMcpServer(desktopCfg, name, "mcpServers")
    })
  }

  const claudeCodeCfg = join(homeDir, ".claude.json")
  if (existsSync(claudeCodeCfg) || existsSync(join(homeDir, ".claude")) || Boolean(which("claude"))) {
    targets.push({
      agent: "Claude Code",
      path: claudeCodeCfg,
      apply: (cmd) => upsertJsonMcpServer(claudeCodeCfg, name, { type: "stdio", command: cmd.command, args: cmd.args, ...(cmd.env ? { env: cmd.env } : {}) }, "mcpServers"),
      remove: () => removeJsonMcpServer(claudeCodeCfg, name, "mcpServers")
    })
  }

  const codexCfg = join(homeDir, ".codex", "config.toml")
  if (existsSync(join(homeDir, ".codex")) || Boolean(which("codex"))) {
    targets.push({
      agent: "Codex",
      path: codexCfg,
      apply: (cmd) => upsertCodexToml(codexCfg, name, cmd),
      remove: () => {
        if (!existsSync(codexCfg)) return false
        const { text, removed } = stripCodexSection(readFileSync(codexCfg, "utf8"), name)
        if (removed) atomicWrite(codexCfg, text)
        return removed
      }
    })
  }

  const cursorCfg = join(homeDir, ".cursor", "mcp.json")
  if (existsSync(join(homeDir, ".cursor"))) {
    targets.push({
      agent: "Cursor",
      path: cursorCfg,
      apply: (cmd) => upsertJsonMcpServer(cursorCfg, name, { command: cmd.command, args: cmd.args, ...(cmd.env ? { env: cmd.env } : {}) }, "mcpServers"),
      remove: () => removeJsonMcpServer(cursorCfg, name, "mcpServers")
    })
  }

  const openCodeCfg = join(homeDir, ".config", "opencode", "opencode.json")
  if (existsSync(join(homeDir, ".config", "opencode"))) {
    targets.push({
      agent: "OpenCode",
      path: openCodeCfg,
      apply: (cmd) => upsertJsonMcpServer(openCodeCfg, name, { type: "local", command: [cmd.command, ...cmd.args], ...(cmd.env ? { environment: cmd.env } : {}) }, "opencode"),
      remove: () => removeJsonMcpServer(openCodeCfg, name, "opencode")
    })
  }

  const piCfg = join(homeDir, ".pi", "agent", "mcp.json")
  if (existsSync(join(homeDir, ".pi", "agent"))) {
    targets.push({
      agent: "Pi",
      path: piCfg,
      apply: (cmd) => upsertJsonMcpServer(piCfg, name, { command: cmd.command, args: cmd.args, ...(cmd.env ? { env: cmd.env } : {}) }, "mcpServers"),
      remove: () => removeJsonMcpServer(piCfg, name, "mcpServers")
    })
  }

  const geminiCfg = join(homeDir, ".gemini", "config", "mcp_config.json")
  const antigravityCfg = join(homeDir, ".gemini", "antigravity", "mcp_config.json")
  if (existsSync(join(homeDir, ".gemini", "config")) || existsSync(join(homeDir, ".gemini", "antigravity"))) {
    targets.push({
      agent: "Antigravity",
      path: geminiCfg,
      apply: (cmd) => {
        const entry = { command: cmd.command, args: cmd.args, disabled: false, ...(cmd.env ? { env: cmd.env } : {}) }
        if (existsSync(join(homeDir, ".gemini", "config")) || !existsSync(antigravityCfg)) {
          upsertJsonMcpServer(geminiCfg, name, entry, "mcpServers")
        }
        if (existsSync(antigravityCfg)) {
          upsertJsonMcpServer(antigravityCfg, name, entry, "mcpServers")
        }
      },
      remove: () => {
        const r1 = removeJsonMcpServer(geminiCfg, name, "mcpServers")
        const r2 = removeJsonMcpServer(antigravityCfg, name, "mcpServers")
        return r1 || r2
      }
    })
  }

  return targets
}

const defaultPromptConfirm = async (question: string): Promise<boolean> => {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await rl.question(question)).trim().toLowerCase()
    return answer === "" || answer === "y" || answer === "yes"
  } finally {
    rl.close()
  }
}

const formatList = (items: ReadonlyArray<string>): string => {
  if (items.length <= 1) return items[0] ?? ""
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

export const runSetup = async (options: SetupOptions = {}): Promise<number> => {
  const homeDir = options.homeDir ?? homedir()
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const which = options.which ?? defaultWhich
  const name = options.name ?? "omniwidget"
  const log = options.log ?? ((line: string) => console.log(line))
  const error = options.error ?? ((line: string) => console.error(line))

  const cmd = resolveCommand({
    execPath: options.execPath ?? process.execPath,
    mainPath: options.mainPath ?? DEFAULT_MAIN,
    which,
    usePackage: options.usePackage ?? false,
    dataDir: options.dataDir
  })

  const skillTargets = detectSkillTargets(homeDir, which)
  const mcpTargets = detectMcpTargets(homeDir, platform, env, which, name)

  log("omniwidget setup will:")
  log(`  1. Give ${skillTargets.map((t) => t.label).join(", ")} the omniwidget skill, so your agent knows how to write semantic HTML widgets with live streaming previews.`)
  mcpTargets.forEach((t, i) => {
    log(`  ${i + 2}. Add the omniwidget MCP server to ${t.agent}.`)
  })

  if (options.dryRun) {
    log("Dry run: nothing was written.")
    return 0
  }

  if (!options.yes) {
    if (!options.promptConfirm && !process.stdin.isTTY) {
      error("Non-interactive terminal; re-run with --yes (-y) to apply.")
      return 1
    }
    const ok = await (options.promptConfirm ?? defaultPromptConfirm)("Continue? [Y/n] ")
    if (!ok) {
      log("Aborted.")
      return 0
    }
  }

  for (const t of skillTargets) {
    atomicWrite(join(t.dir, "omniwidget", "SKILL.md"), SKILL_MD)
    log(t.wroteMessage)
  }

  for (const t of mcpTargets) {
    t.apply(cmd)
    log(`Added the omniwidget MCP server to ${t.agent}.`)
  }

  const configuredAgents = mcpTargets.map((t) => t.agent)
  log("Left to do:")
  log(`- Add the omniwidget MCP server to Copilot CLI if you use it: \`copilot mcp add ${name} -- ${cmd.command} ${cmd.args.join(" ")}\`.`)
  if (
    platform === "darwin" &&
    !existsSync("/Applications/Omniwidget.app") &&
    !existsSync(join(homeDir, "Applications", "Omniwidget.app")) &&
    !which("omniwidget-companion")
  ) {
    log("- Install native macOS desktop widgets: `brew install omniwidget/tap/omniwidget` (floating companion + widgetd), or build WidgetKit from https://github.com/omniwidget/omniwidget.")
  }
  log(`- Restart ${formatList(configuredAgents)} (or start a new session) so they load the omniwidget skill and MCP server. Then ask your agent: "Make me a weather and sunrise widget for my desktop."`)
  return 0
}

export const runUninstall = async (options: UninstallOptions = {}): Promise<number> => {
  const homeDir = options.homeDir ?? homedir()
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const which = options.which ?? defaultWhich
  const name = options.name ?? "omniwidget"
  const log = options.log ?? ((line: string) => console.log(line))
  const error = options.error ?? ((line: string) => console.error(line))

  const skillTargets = detectSkillTargets(homeDir, which).filter((t) => existsSync(join(t.dir, "omniwidget")))
  const mcpTargets = detectMcpTargets(homeDir, platform, env, which, name)

  const plan: Array<string> = []
  if (skillTargets.length > 0) {
    plan.push(`Remove the omniwidget skill from ${skillTargets.map((t) => t.label).join(", ")}.`)
  }
  for (const t of mcpTargets) {
    plan.push(`Remove the "${name}" MCP server from ${t.agent} (if present).`)
  }

  if (plan.length === 0) {
    log("Nothing to remove.")
    return 0
  }

  log("omniwidget uninstall will:")
  plan.forEach((step, i) => log(`  ${i + 1}. ${step}`))

  if (options.dryRun) {
    log("Dry run: nothing was changed.")
    return 0
  }

  if (!options.yes) {
    if (!options.promptConfirm && !process.stdin.isTTY) {
      error("Non-interactive terminal; re-run with --yes (-y) to apply.")
      return 1
    }
    const ok = await (options.promptConfirm ?? defaultPromptConfirm)("Continue? [Y/n] ")
    if (!ok) {
      log("Aborted.")
      return 0
    }
  }

  for (const t of skillTargets) {
    const target = join(t.dir, "omniwidget")
    rmSync(target, { recursive: true, force: true })
    log(`Removed ${t.label}'s skill from ${target}`)
  }

  for (const t of mcpTargets) {
    if (t.remove()) log(`Removed the "${name}" MCP server from ${t.agent}.`)
  }

  return 0
}

export const runSetupCli = async (args: ReadonlyArray<string> = Bun.argv.slice(2)): Promise<void> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      yes: { type: "boolean", short: "y", default: false },
      "dry-run": { type: "boolean", default: false },
      package: { type: "boolean", default: false },
      name: { type: "string", default: "omniwidget" },
      "data-dir": { type: "string" },
      help: { type: "boolean", short: "h", default: false }
    }
  })
  if (values.help) {
    console.log("usage: omniwidget setup [--yes|-y] [--dry-run] [--package] [--name <name>] [--data-dir <dir>]")
    process.exit(0)
  }
  const code = await runSetup({
    yes: values.yes,
    dryRun: values["dry-run"],
    usePackage: values.package,
    name: values.name,
    dataDir: values["data-dir"] ?? process.env.OMNIWIDGET_DATA_DIR
  })
  if (code !== 0) process.exit(code)
}

export const runUninstallCli = async (args: ReadonlyArray<string> = Bun.argv.slice(2)): Promise<void> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      yes: { type: "boolean", short: "y", default: false },
      "dry-run": { type: "boolean", default: false },
      name: { type: "string", default: "omniwidget" },
      help: { type: "boolean", short: "h", default: false }
    }
  })
  if (values.help) {
    console.log("usage: omniwidget uninstall [--yes|-y] [--dry-run] [--name <name>]")
    process.exit(0)
  }
  const code = await runUninstall({
    yes: values.yes,
    dryRun: values["dry-run"],
    name: values.name
  })
  if (code !== 0) process.exit(code)
}

if (import.meta.main) await runSetupCli()
