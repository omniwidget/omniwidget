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
  Use when the user asks to create, update, style, debug, or place a desktop,
  iPhone, Lock Screen, Raycast, or chat widget, live status tile, countdown,
  metric card, PR/CI watcher, or habit tracker, or to turn an Adaptive Card or
  A2UI card into a native widget. Authors semantic HTML widgets with live
  streaming previews and desktop placement through the omniwidget MCP server.
---

<!-- Installed by \`omniwidget setup\`, which rewrites this file; \`omniwidget uninstall\` removes it. -->

omniwidget turns one semantic HTML document into native widgets on macOS & iOS WidgetKit, the floating companion app, Raycast, Adaptive Cards, and live streaming MCP Apps previews. Write plain semantic HTML with \`data-\` attributes and \`ow-\` elements — no CSS, no \`<script>\`.

## 1. Workflow

1. **Check existing widgets first.** Call \`list_widgets\` when a matching widget might already exist; use \`update_widget\` with its \`id\` to iterate in place so desktop placement and user approvals stay intact.
2. **If disconnected**, tell the user to run \`brew install omniwidget/tap/omniwidget && omniwidget setup\` (macOS) or \`npx omniwidget@latest setup\`, then restart their agent.
3. **Stream top-down.** \`create_widget\` and \`update_widget\` stream partial HTML live into the chat preview. Put \`<ow-data>\` (always with realistic \`sample='...'\` JSON) and \`<ow-state>\` first inside \`<ow-widget>\`, followed immediately by the primary label and headline metric.
4. **Verify to zero warnings.** Inspect \`nodes\` and \`warnings\` in the tool result. Your bar is **zero \`Html\` fallback nodes and empty \`warnings\`**. Fix any raw-HTML fallback or template/source warning with \`update_widget\` right away. When the host exposes \`screenshot_widget\`, call it to check visual balance and clipping. Call \`widget_guide\` (with optional \`topics\`) if you need deeper edge-case reference.

## 2. Size budgets, glanceability & Lock Screen rule

**Widgets never scroll — overflow is clipped.** Keep labels to 1–3 words, format numbers cleanly, and cap lists with \`data-limit\` or \`data-page\`.

Padding is \`16 pt\`. Type sizes: \`display\` 44pt, \`title\` 22pt, \`headline\` 17pt, \`body\` 15pt, \`caption\` 12pt.

| \`size\` | Points | Budget |
|---|---|---|
| \`small\` | 170×170 | 1 focal \`display\`/\`title\` metric or \`ring\` \`<meter>\` + 1 muted label + 1 caption (max 3 vertical rows) |
| \`medium\` | 364×170 | 2 horizontal columns (\`data-direction="horizontal" data-justify="between"\`), or header row + compact chart / \`<ow-range>\` (max 3 list rows) |
| \`large\` | 364×382 | Header + chart or stat row + 4–6 list items (or paged \`<ul data-page>\`) + footer actions |
| \`wide\` | 540×170 | 3–4 horizontal stats/gauges, or a wide timeline / multi-series chart |

- **iOS Lock Screen (\`Compact\` extraction):** \`accessoryCircular\`, \`accessoryRectangular\`, and \`accessoryInline\` automatically pick one primary value in order: (1) first non-empty \`display\`/\`title\` \`Text\` (adjacent \`Text\`-only siblings in a horizontal row join, e.g. \`"4:42"\` + \`"PM"\` → \`"4:42 PM"\`), (2) first \`Stat\` or \`Gauge\` (circular draws a capacity ring), (3) highest-ranked \`Text\`. Put a \`data-tone="muted"\` label right before a \`display\` value so Lock Screen widgets use it as the label.
- **Palette & tones:** Omit \`background\` and \`foreground\` on \`<ow-widget>\` for automatic system light/dark colors. When setting a mood palette (\`background="#0F172A" foreground="#F1F5F9"\`), keep strong contrast — muted text and tracks derive from \`foreground\`. Use \`data-tone="default|muted|accent|success|warning|danger"\` semantically, and prefer \`var(--fg)\`, \`var(--bg)\`, \`var(--muted)\`, \`var(--accent)\`, \`var(--success)\`, \`var(--warning)\`, \`var(--danger)\`, or \`currentColor\` inside \`<svg>\`.

## 3. Semantic HTML → native IR reference

| Markup | Native node | Key attributes |
|---|---|---|
| \`<ow-widget>\` | Root | \`title\`, \`size\`, \`refresh\` (sec, default \`300\`, min \`15\`), \`relevance\` (\`0\`–\`1\` for Smart Stacks), \`background\`, \`foreground\` |
| \`<h1>\`/\`<h2>\`, \`<h3>\`/\`<h4>\`/\`<strong>\`, \`<p>\`/\`<span>\`, \`<small>\`, \`<code>\` | \`Text\` | \`data-style="display\\|title\\|headline\\|body\\|caption\\|mono"\`, \`data-tone\` |
| \`<div>\`, \`<section>\`, \`<header>\`, \`<footer>\`, \`<main>\`, \`<article>\`, \`<aside>\`, \`<nav>\` | \`Stack\` | \`data-direction="vertical\\|horizontal"\`, \`data-gap\`, \`data-align="start\\|center\\|end\\|baseline"\`, \`data-justify="start\\|between\\|end"\` |
| \`<meter>\`, \`<progress>\` | \`Gauge\` | \`value\`, \`min\`, \`max\`, \`data-variant="ring\\|bar"\`, \`data-tone\`, \`aria-label\` |
| \`<dl><dt>…</dt><dd>…</dd></dl>\` | \`Stat\` | \`data-delta="+12%"\`, \`data-tone\` on \`<dd>\` |
| \`<ul>\` / \`<ol>\` + \`<li>\` | \`List\` | \`<small>\` inside \`<li>\` = subtitle; \`data-accessory\`, \`data-icon\`, \`data-page\`, \`data-page-size\`, action attrs on \`<li>\` |
| \`data-chart="line\\|bar\\|area"\` | \`Chart\` | \`data-points\` (commas; empty = gap), \`data-labels\`, \`data-axis\`, \`data-threshold\`, \`data-threshold-label\`, \`data-threshold-tone\`, \`data-min\`, \`data-max\`, \`<ow-series name points data-tone>\` |
| \`<ow-range>\` | \`Range\` | \`marker\` (\`0\`–\`1\`), \`<ow-span from to emphasis="high\\|low">\`, \`<ow-label at>…</ow-label>\` |
| \`<mark>\`, \`<img>\`, \`<button>\`/\`<a>\` | \`Badge\`, \`Image\`, \`Button\` | \`data-tone\` on \`<mark>\`; \`src\`/\`alt\` (\`http\`/\`https\`) on \`<img>\`; action attr on \`<button>\`/\`<a>\` |
| \`<svg viewBox="0 0 W H">\` | \`Vector\` | Native paths & shapes (see subset below) |

- **Native \`<svg>\` subset:** Include \`viewBox\` (plus \`width\`/\`height\` in pt, and \`aria-label\` or \`<title>\`). Allowed: \`<path d>\`, \`<rect rx ry>\`, \`<circle>\`, \`<ellipse>\`, \`<line>\`, \`<polyline>\`, \`<polygon>\`, \`<g transform>\`, single-line \`<text>\` (no \`<tspan>\`), \`<linearGradient>\` / \`<radialGradient>\` with \`<stop>\`. **Avoid:** \`<filter>\`, \`<mask>\`, \`<clipPath>\`, \`<pattern>\`, \`<use>\`/\`<symbol>\`, \`<image>\`, \`<foreignObject>\`, \`<style>\`, \`<script>\`, animation, markers, \`%\` lengths (max 400 shapes).
- **Widget-local state (\`<ow-state>\`):** Declare \`<ow-state name="tab" options="today,week" value="today"></ow-state>\`, \`<ow-state name="page" value="0"></ow-state>\`, or \`<ow-state name="more" value="false"></ow-state>\`. Mutate via \`data-set="tab=week"\`, \`data-set="page+1"\`, \`data-set="page-1"\`, or \`data-set="!more"\` on \`<button>\`, \`<a>\`, or \`<li>\`. Gate UI via \`data-show-if="tab == 'week'"\` or \`data-show-if="!more"\`, and page lists via \`<ul data-page="page" data-page-size="3">\`. Runs natively via WidgetKit App Intents on macOS and iOS.
- **Actions:** \`href\` / \`data-href\` (\`OpenUrl\`: \`http\`, \`https\`, \`mailto\`), \`data-prompt\` (\`Prompt\` back to the agent), \`data-run\` (\`Run\` after user confirmation in the macOS app), \`data-set\` (\`SetState\`).

## 4. Live data (\`<ow-data>\`), approvals & pitfalls

| Source | Attributes | Approval |
|---|---|---|
| \`http\` | \`url="https://…"\`, optional \`select\`, \`timeout\`, \`sample\` | None — **prefer public HTTPS JSON APIs** when they fit |
| \`shell\` | \`command="…"\`, optional \`select\`, \`timeout\`, \`sample\` | User approves exact command (\`omniwidget daemon approve <id>\` or menu bar → **Approvals…**) |
| \`mcp\` | \`server\`, \`tool\`, \`args='{"k":"v"}'\`, optional \`select\`, \`timeout\`, \`sample\` | User approves exact call (and \`omniwidget daemon login <server>\` for OAuth servers) |

- **Formatters (\`{{path | fmt}}\`, chainable):** \`time\`, \`date\`, \`datetime\`, \`relative\`, \`number\`, \`number:1\`, \`percent\`, \`upper\`, \`lower\`, \`length\`, \`truncate:24\`, \`default:"—"\`.
- **Loops & data checks:** \`data-each="items" data-limit="4"\` (inside: \`{{field}}\`, \`{{this}}\`, \`{{@index}}\`), \`data-if="items"\` / \`data-if="!items"\` (evaluated once at build time — distinct from runtime \`data-show-if\`), and \`{{$status.name}}\` (\`ok\`, \`error\`, \`needs-approval\`, \`needs-login\`).
- **Hard pitfalls:**
  - **Never splice URLs.** \`href="https://github.com/{{repo}}"\` is stripped. Return the full \`https://…\` URL from the data source and write \`data-href="{{url}}"\`. Never interpolate inside \`data-run\` or \`style\`.
  - **Never write \`<script>\`, \`<style>\`, \`<table>\`, \`<canvas>\`, or CSS classes.** Use \`<dl>\` for label/value pairs and \`<ul>\` with \`data-accessory\` for rows.
  - **Settle \`shell\`/\`mcp\` commands before asking for approval.** Changing any command, server, tool, or args invalidates approval.
  - **Respect privacy redaction.** Live \`shell\` and \`mcp\` values come back redacted (\`‹redacted›\` / \`0\`, real shape) unless the user enabled \`shareDataWithAgent\`. Verify layout from the shape; never ask the user to paste private output.
- **Surfaces:** \`create_widget\` places widgets on the desktop by default (\`show: false\` keeps it chat-only; manage with \`show_widget\`, \`hide_widget\`, \`delete_widget\`). iPhone syncs over LAN (\`omniwidget daemon sync pair\`) or imports standalone widgets via \`omniwidget://add?html=<percent-encoded-html>\`.

## 5. Reference examples

### Live HTTP weather (\`medium\`, zero approval, native SVG + area chart)

\`\`\`html
<ow-widget title="Madrid Weather" size="medium" refresh="900" background="#1E3A5F" foreground="#F1F5F9">
  <ow-data name="wx" source="http" select="current"
           url="https://api.open-meteo.com/v1/forecast?latitude=40.42&longitude=-3.70&current=temperature_2m,relative_humidity_2m"
           sample='{"temperature_2m": 18.4, "relative_humidity_2m": 54}'></ow-data>
  <ow-data name="hrs" source="http" select="hourly.temperature_2m"
           url="https://api.open-meteo.com/v1/forecast?latitude=40.42&longitude=-3.70&hourly=temperature_2m&forecast_hours=8"
           sample='[18, 17, 16, 15, 14, 14, 15, 17]'></ow-data>
  <div data-direction="horizontal" data-justify="between" data-align="start">
    <div data-gap="2">
      <p data-tone="muted">Madrid</p>
      <span data-style="display">{{wx.temperature_2m | number:0}}°</span>
    </div>
    <div data-direction="horizontal" data-gap="6" data-align="center">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-label="Clear">
        <circle cx="12" cy="12" r="5" fill="var(--warning)"/>
        <path d="M12 2v2M12 20v2M2 12h2M20 12h2" stroke="var(--warning)" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <small data-tone="muted">{{wx.relative_humidity_2m | number:0}}% humidity</small>
    </div>
  </div>
  <figure data-chart="area" data-points="{{hrs}}" data-labels="Now,,,+3h,,,+6h," aria-label="Next 8 hours"></figure>
</ow-widget>
\`\`\`

### Interactive tabbed & paged PR queue (\`large\`, shell source + \`<ow-state>\`)

\`\`\`html
<ow-widget title="Pull Requests" size="large" refresh="300" relevance="0.8">
  <ow-data name="review" source="shell"
           command="gh search prs --review-requested=@me --state=open --json title,url,repository,updatedAt"
           sample='[{"title":"Fix token refresh","url":"https://github.com/org/app/pull/42","repository":{"name":"app"},"updatedAt":"2026-12-19T10:30:00Z"},{"title":"Add dark theme tokens","url":"https://github.com/org/ui/pull/18","repository":{"name":"ui"},"updatedAt":"2026-12-19T08:00:00Z"}]'></ow-data>
  <ow-data name="mine" source="shell"
           command="gh search prs --author=@me --state=open --json title,url,repository,updatedAt"
           sample='[{"title":"Release v0.1.0 docs","url":"https://github.com/org/docs/pull/7","repository":{"name":"docs"},"updatedAt":"2026-12-19T09:15:00Z"}]'></ow-data>
  <ow-state name="tab" options="review,mine" value="review"></ow-state>
  <ow-state name="page" value="0"></ow-state>
  <div data-direction="horizontal" data-justify="between" data-align="center">
    <h2>Pull Requests</h2>
    <div data-direction="horizontal" data-gap="6">
      <button data-set="tab=review">Review</button>
      <button data-set="tab=mine">Mine</button>
    </div>
  </div>
  <div data-show-if="tab == 'review'">
    <ul data-page="page" data-page-size="3">
      <li data-each="review" data-href="{{url}}" data-accessory="{{repository.name}}">{{title}}<small>{{updatedAt | relative}}</small></li>
    </ul>
    <small data-if="!review" data-tone="muted">Nothing waiting for review</small>
  </div>
  <div data-show-if="tab == 'mine'">
    <ul data-page="page" data-page-size="3">
      <li data-each="mine" data-href="{{url}}" data-accessory="{{repository.name}}">{{title}}<small>{{updatedAt | relative}}</small></li>
    </ul>
    <small data-if="!mine" data-tone="muted">No open pull requests</small>
  </div>
  <div data-direction="horizontal" data-justify="between" data-align="center">
    <button data-set="page-1">Prev</button>
    <button data-set="page+1">Next</button>
  </div>
</ow-widget>
\`\`\`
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
