#!/usr/bin/env bun
/**
 * Runs the omniwidget MCP server over stdio:
 *
 *   bun packages/mcp/src/main.ts
 *
 * Widgets are saved in <dataDir>/widgets/ and put on the desktop through
 * <dataDir>/instances.json, where dataDir is OMNIWIDGET_DATA_DIR, by default
 * ~/Library/Application Support/omniwidget (shared with widgetd).
 */
import { Layer } from "effect"
import { BunRuntime } from "@effect/platform-bun"
import { VERSION } from "@omniwidget/core"
import { StdioServer } from "./Server.ts"

export const runMcp = (args: ReadonlyArray<string> = process.argv.slice(2)): void => {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("usage: omniwidget-mcp [--help] [--version]\n\nRuns the omniwidget MCP server over stdio.")
    process.exit(0)
  }
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION)
    process.exit(0)
  }
  BunRuntime.runMain(Layer.launch(StdioServer))
}

if (import.meta.main) runMcp()
