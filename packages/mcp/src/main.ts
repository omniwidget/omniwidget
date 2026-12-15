#!/usr/bin/env bun
/**
 * Runs the omniwidget MCP server over stdio:
 *
 *   bun packages/mcp/src/main.ts
 *
 * Widgets are saved under OMNIWIDGET_DATA_DIR, by default
 * ~/Library/Application Support/omniwidget/widgets/.
 */
import { Layer } from "effect"
import { BunRuntime } from "@effect/platform-bun"
import { StdioServer } from "./Server.ts"

BunRuntime.runMain(Layer.launch(StdioServer))
