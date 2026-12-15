#!/usr/bin/env bun
/**
 * Bundles the declarative engine (packages/core/src/jsc/engine.ts) for
 * JavaScriptCore: one classic (IIFE) script, no imports, no DOM, no Node
 * built-ins. The iOS app ships it as a resource and evaluates it in a JSContext.
 *
 *   bun apps/ios/engine/build.ts [out.js]     default: apps/ios/build/omniwidget-engine.js
 */
import { mkdir } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

const root = resolve(import.meta.dir, "../../..")
const out = resolve(process.argv[2] ?? join(root, "apps/ios/build/omniwidget-engine.js"))

const result = await Bun.build({
  entrypoints: [join(root, "packages/core/src/jsc/engine.ts")],
  target: "browser",
  format: "iife",
  minify: true,
  sourcemap: "none",
  // Platform.ts imports Bun/Node services through variable specifiers; the
  // engine only uses Platform.browser, so nothing native is reachable.
  external: [],
  define: { "process.env.NODE_ENV": '"production"' }
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}
const [artifact] = result.outputs
if (!artifact) throw new Error("no output")
const code = await artifact.text()
await mkdir(dirname(out), { recursive: true })
await Bun.write(out, code)
console.log(`${out} (${(code.length / 1024).toFixed(0)} KB)`)
