#!/usr/bin/env bun
/**
 * Prints how to register this checkout's MCP server with Claude:
 *
 *   bun scripts/register-claude.ts                 print the Claude Desktop snippet and the `claude mcp add` command
 *   bun scripts/register-claude.ts --apply         also merge the entry into claude_desktop_config.json (after a backup)
 *
 * Options:
 *   --name <name>        server name (default: omniwidget)
 *   --data-dir <dir>     set OMNIWIDGET_DATA_DIR for the server (default: OMNIWIDGET_DATA_DIR if set, else none)
 *   --config <path>      the Claude Desktop config to change with --apply
 *                        (default: ~/Library/Application Support/Claude/claude_desktop_config.json)
 *
 * Without --apply nothing is written. With it, the config is copied to
 * `<config>.<timestamp>.bak` first, and only `mcpServers.<name>` changes;
 * every other key is kept. Restart Claude Desktop afterwards.
 */
import { existsSync } from "node:fs"
import { copyFile, mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

export const defaultConfigPath = (platform: string = process.platform): string => {
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json")
  if (platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "Claude", "claude_desktop_config.json")
}

export const DEFAULT_CONFIG = defaultConfigPath()
export const MAIN = resolve(import.meta.dir, "..", "packages", "mcp", "src", "main.ts")

export interface Entry {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}

/** The `mcpServers` entry: absolute bun (Claude Desktop doesn't inherit the shell's PATH) and main.ts, or bunx for packaged installs. */
export const entry = (options: {
  readonly bun: string
  readonly dataDir?: string | undefined
  readonly package?: boolean | undefined
  readonly bunx?: string | undefined
}): Entry =>
  options.package
    ? {
        command: options.bunx ?? "bunx",
        args: ["omniwidget", "mcp"],
        ...(options.dataDir ? { env: { OMNIWIDGET_DATA_DIR: options.dataDir } } : {})
      }
    : {
        command: options.bun,
        args: [MAIN],
        ...(options.dataDir ? { env: { OMNIWIDGET_DATA_DIR: options.dataDir } } : {})
      }

const shellQuote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

/** `claude mcp add` for Claude Code (user scope, so it's there in every project). */
export const claudeCodeCommand = (name: string, e: Entry) =>
  [
    "claude mcp add --scope user",
    ...Object.entries(e.env ?? {}).map(([k, v]) => `-e ${shellQuote(`${k}=${v}`)}`),
    shellQuote(name),
    "--",
    shellQuote(e.command),
    ...e.args.map(shellQuote)
  ].join(" ")

/** Merges `mcpServers[name] = e` into a parsed config, keeping everything else. */
export const merge = (config: Record<string, unknown>, name: string, e: Entry): Record<string, unknown> => {
  const servers = config.mcpServers !== null && typeof config.mcpServers === "object" && !Array.isArray(config.mcpServers)
    ? config.mcpServers as Record<string, unknown>
    : {}
  return { ...config, mcpServers: { ...servers, [name]: e } }
}

/** Backs up `path` (when it exists) and writes the merged config; returns the backup's path. */
export const apply = async (path: string, name: string, e: Entry, now = new Date()) => {
  const file = Bun.file(path)
  let current: Record<string, unknown> = {}
  let backup: string | undefined
  if (await file.exists()) {
    const text = await file.text()
    try {
      current = text.trim() === "" ? {} : JSON.parse(text)
    } catch (error) {
      throw new Error(`${path} isn't valid JSON (${error instanceof Error ? error.message : error}); fix it first, nothing was changed`)
    }
    if (current === null || typeof current !== "object" || Array.isArray(current)) {
      throw new Error(`${path} isn't a JSON object; nothing was changed`)
    }
    backup = `${path}.${now.toISOString().replace(/[:.]/g, "-")}.bak`
    await copyFile(path, backup)
  } else {
    await mkdir(dirname(path), { recursive: true })
  }
  await Bun.write(path, JSON.stringify(merge(current, name, e), null, 2) + "\n")
  return backup
}

export const runRegisterClaude = async (args: ReadonlyArray<string> = Bun.argv.slice(2)): Promise<void> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      apply: { type: "boolean", default: false },
      name: { type: "string", default: "omniwidget" },
      "data-dir": { type: "string" },
      config: { type: "string", default: DEFAULT_CONFIG },
      package: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false }
    }
  })
  if (values.help) {
    console.log("usage: omniwidget register-claude [--apply] [--package] [--name <name>] [--data-dir <dir>] [--config <path>]")
    process.exit(0)
  }
  const dataDir = values["data-dir"] ?? process.env.OMNIWIDGET_DATA_DIR
  const isCompiledBinary = basename(process.execPath) === "omniwidget"
  let e: Entry
  if (isCompiledBinary && !values.package) {
    const bin = Bun.which("omniwidget") ?? process.execPath
    e = {
      command: bin,
      args: ["mcp"],
      ...(dataDir ? { env: { OMNIWIDGET_DATA_DIR: resolve(dataDir) } } : {})
    }
  } else {
    const usePackage = values.package || !existsSync(MAIN)
    const siblingBunx = join(dirname(process.execPath), "bunx")
    const bunx = existsSync(siblingBunx) ? siblingBunx : (Bun.which("bunx") ?? "bunx")
    e = entry({
      bun: process.execPath,
      dataDir: dataDir ? resolve(dataDir) : undefined,
      package: usePackage,
      bunx
    })
  }
  const name = values.name

  console.log(`Claude Desktop — add this to "mcpServers" in ${values.config}:\n`)
  console.log(JSON.stringify({ mcpServers: { [name]: e } }, null, 2))
  console.log(`\nClaude Code — run:\n\n  ${claudeCodeCommand(name, e)}\n`)

  if (values.apply) {
    const backup = await apply(values.config, name, e)
    console.log(backup ? `Backed up the old config to ${backup}.` : `${values.config} didn't exist; created it.`)
    console.log(`Added "${name}" to ${values.config}. Restart Claude Desktop to load it.`)
  } else {
    console.log(`Nothing was changed. Run with --apply to merge it into ${values.config} (a backup is made first).`)
  }
}

if (import.meta.main) await runRegisterClaude()
