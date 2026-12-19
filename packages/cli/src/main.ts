#!/usr/bin/env bun
/**
 * Unified omniwidget CLI:
 *   omniwidget mcp [...args]              Run the MCP server over stdio
 *   omniwidget daemon [...args]           Run widgetd or daemon subcommands (alias: widgetd)
 *   omniwidget register-claude [...args]  Print or apply Claude Desktop / Claude Code MCP config
 *   omniwidget render [...args]           Render widget gallery + JSON IR
 *   omniwidget --version | -v             Print version
 *   omniwidget --help | -h                Print help
 */
import * as BunServices from "@effect/platform-bun/BunServices"
import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { Ir, Source, VERSION } from "@omniwidget/core"
import { CSS, render as renderWeb } from "@omniwidget/web"
import { type AnyWidgetSource, widgets } from "@omniwidget/widgets"
import { runDaemon } from "../../daemon/src/main.ts"
import { runMcp } from "../../mcp/src/main.ts"
import { runRegisterClaude } from "../../../scripts/register-claude.ts"
import { runSetupCli, runUninstallCli } from "../../../scripts/setup.ts"

const USAGE = `omniwidget ${VERSION}

usage:
  omniwidget setup [--yes|-y] [--dry-run] [--package] [--name <name>] [--data-dir <dir>]
  omniwidget uninstall [--yes|-y] [--dry-run] [--name <name>]
  omniwidget mcp [--help] [--version]
  omniwidget daemon [list-pending | approve <id> | revoke <id> | login <server> | logout <server> | logins | sync [pair | reset-token]]
  omniwidget register-claude [--apply] [--package] [--name <name>] [--data-dir <dir>] [--config <path>]
  omniwidget render [outDir] [--sample] [--only id,id]
  omniwidget --version | -v
  omniwidget --help | -h`

const renderCli = async (args: ReadonlyArray<string>): Promise<void> => {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("usage: omniwidget render [outDir] [--sample] [--only id,id]")
    process.exit(0)
  }
  const flag = (name: string) => args.includes(name)
  const option = (name: string) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }
  const only = option("--only")?.split(",")
  const out = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--only") ?? "out"
  const useSample = flag("--sample")

  const fileKey = (w: AnyWidgetSource) => (w.id === "sunrise-sunset" ? "sun" : w.id)
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

  const dataFor = (w: AnyWidgetSource) =>
    Effect.gen(function*() {
      if (useSample && w.sample !== undefined) return { data: w.sample, from: "sample" }
      const settings = yield* Schema.decodeUnknownEffect(w.config)(w.defaults)
      return { data: yield* w.load(settings), from: "live" }
    }).pipe(
      Effect.catch((e) =>
        w.sample !== undefined
          ? Effect.logWarning(`${w.id}: loader failed (${String(e)}); using sample data`).pipe(Effect.as({ data: w.sample, from: "sample" }))
          : Effect.fail(e)
      )
    )

  await Effect.runPromise(
    Effect.gen(function*() {
      const sections: Array<string> = []
      for (const w of widgets.filter((w) => only === undefined || only.includes(w.id))) {
        const { data, from } = yield* dataFor(w)
        const tiles: Array<string> = []
        for (const size of w.sizes) {
          const widget = Source.render(w, data, size)
          const base = `${out}/${fileKey(w)}-${size}`
          yield* Effect.promise(() => Bun.write(`${base}.json`, JSON.stringify(Schema.encodeSync(Ir.Widget)(widget), null, 2)))
          tiles.push(`<figure>${renderWeb(widget)}<figcaption>${size}</figcaption></figure>`)
        }
        sections.push(`<section><h2>${esc(w.title)} <small>${esc(w.id)} · ${from}</small></h2><div class="row">${tiles.join("")}</div></section>`)
      }
      yield* Effect.promise(() =>
        Bun.write(`${out}/gallery.html`, `<!doctype html><meta charset="utf-8"><title>omniwidget gallery</title>
<style>${CSS}
body{margin:0;padding:32px;background:#e9e7e3;font:14px system-ui;color:#333}
section{margin-bottom:36px}h2{margin:0 0 12px;font-weight:600;font-size:17px}h2 small{color:#888;font-weight:400;font-size:13px}
.row{display:flex;gap:28px;flex-wrap:wrap;align-items:flex-start}figure{margin:0}figcaption{color:#777;margin-top:8px;font-size:12px}</style>
${sections.join("\n")}`)
      )
      yield* Effect.log(`wrote ${out}/gallery.html`)
    }).pipe(Effect.provide(Layer.merge(BunServices.layer, FetchHttpClient.layer)))
  )
}

export const runCli = async (args: ReadonlyArray<string> = process.argv.slice(2)): Promise<void> => {
  const [sub, ...rest] = args
  if (!sub || sub === "--help" || sub === "-h") {
    console.log(USAGE)
    process.exit(0)
  }
  if (sub === "--version" || sub === "-v") {
    console.log(VERSION)
    process.exit(0)
  }
  switch (sub) {
    case "setup":
      await runSetupCli(rest)
      return
    case "uninstall":
      await runUninstallCli(rest)
      return
    case "mcp":
      runMcp(rest)
      return
    case "daemon":
    case "widgetd":
      runDaemon(rest)
      return
    case "register-claude":
      await runRegisterClaude(rest)
      return
    case "render":
      await renderCli(rest)
      return
    default:
      console.error(`Unknown command: ${sub}\n\n${USAGE}`)
      process.exit(2)
  }
}

if (import.meta.main) await runCli()
