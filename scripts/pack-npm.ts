#!/usr/bin/env bun
/**
 * Builds the standalone publishable `omniwidget` npm package into `dist/npm/`.
 *
 *   bun scripts/pack-npm.ts           build dist/npm/ and create dist/npm/omniwidget-0.1.0.tgz
 *   bun scripts/pack-npm.ts --check   build dist/npm/ and run `npm pack --dry-run`
 */
import { Effect } from "effect"
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { VERSION } from "@omniwidget/core"
import { Preview } from "@omniwidget/mcp"

const ROOT = resolve(import.meta.dir, "..")
const OUT = join(ROOT, "dist", "npm")
const DIST = join(OUT, "dist")
const BIN = join(OUT, "bin")

const makeBinWrapper = (fixedSubcommand?: string) => `#!/usr/bin/env node
import { accessSync, constants } from "node:fs"
import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const mainJs = join(__dirname, "..", "dist", "main.js")
const previewHtml = join(__dirname, "..", "dist", "preview.html")
const userArgs = process.argv.slice(2)
const args = ${fixedSubcommand ? `[${JSON.stringify(fixedSubcommand)}, ...userArgs]` : "userArgs"}

if (typeof globalThis.Bun !== "undefined") {
  process.env.OMNIWIDGET_PREVIEW_HTML_PATH ??= previewHtml
  process.env.OMNIWIDGET_CLI_CMD ??= "bunx omniwidget"
  const { runCli } = await import(mainJs)
  await runCli(args)
} else {
  const isExecutable = (p) => {
    try {
      accessSync(p, constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  const findBun = () => {
    const exe = process.platform === "win32" ? "bun.exe" : "bun"
    const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
    const candidates = [
      ...pathDirs.map((d) => join(d, exe)),
      join(homedir(), ".bun", "bin", exe),
      "/opt/homebrew/bin/bun",
      "/usr/local/bin/bun"
    ]
    return candidates.find(isExecutable)
  }

  const bunBin = findBun()
  if (!bunBin) {
    process.stderr.write("omniwidget requires Bun 1.4+ (https://bun.sh): curl -fsSL https://bun.sh/install | bash\\n")
    process.exit(1)
  }

  const child = spawn(bunBin, [mainJs, ...args], {
    stdio: "inherit",
    env: {
      ...process.env,
      OMNIWIDGET_PREVIEW_HTML_PATH: process.env.OMNIWIDGET_PREVIEW_HTML_PATH ?? previewHtml,
      OMNIWIDGET_CLI_CMD: process.env.OMNIWIDGET_CLI_CMD ?? "npx omniwidget"
    }
  })

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      if (!child.killed) child.kill(sig)
    })
  }

  child.on("exit", (code, signal) => {
    if (signal) process.exit(1)
    process.exit(code ?? 1)
  })
}
`

const checkOnly = process.argv.includes("--check")

rmSync(OUT, { recursive: true, force: true })
mkdirSync(DIST, { recursive: true })
mkdirSync(BIN, { recursive: true })

// 1. Pre-render the MCP Apps preview HTML
const previewHtml = await Effect.runPromise(Preview.buildPreview)
writeFileSync(join(DIST, "preview.html"), previewHtml)

// 2. Bundle the CLI entrypoint for Bun
const built = await Bun.build({
  entrypoints: [join(ROOT, "packages", "cli", "src", "main.ts")],
  outdir: DIST,
  target: "bun",
  format: "esm",
  minify: false
})
if (!built.success) {
  for (const log of built.logs) console.error(log.message)
  process.exit(1)
}

// 3. Write bin wrappers
const bins: Record<string, string | undefined> = {
  "omniwidget.mjs": undefined,
  "omniwidget-mcp.mjs": "mcp",
  "widgetd.mjs": "daemon"
}
for (const [file, sub] of Object.entries(bins)) {
  const path = join(BIN, file)
  writeFileSync(path, makeBinWrapper(sub))
  chmodSync(path, 0o755)
}

// 4. Write package.json, README.md, LICENSE
const pkg = {
  name: "omniwidget",
  version: VERSION,
  description: "Write a widget once as semantic HTML. Render it natively across macOS & iOS WidgetKit, Raycast, Adaptive Cards, and MCP Apps.",
  license: "MIT",
  type: "module",
  bin: {
    omniwidget: "./bin/omniwidget.mjs",
    "omniwidget-mcp": "./bin/omniwidget-mcp.mjs",
    widgetd: "./bin/widgetd.mjs"
  },
  files: ["bin", "dist", "README.md", "LICENSE"],
  engines: {
    bun: ">=1.4.0",
    node: ">=18.0.0"
  },
  repository: {
    type: "git",
    url: "https://github.com/omniwidget/omniwidget.git"
  },
  keywords: [
    "widgets",
    "mcp",
    "mcp-apps",
    "swiftui",
    "widgetkit",
    "raycast",
    "adaptive-cards",
    "a2ui",
    "html",
    "ai-agents"
  ]
}
writeFileSync(join(OUT, "package.json"), JSON.stringify(pkg, null, 2) + "\n")
copyFileSync(join(ROOT, "README.md"), join(OUT, "README.md"))
if (existsSync(join(ROOT, "LICENSE"))) {
  copyFileSync(join(ROOT, "LICENSE"), join(OUT, "LICENSE"))
}

// 5. Pack or dry-run
const packArgs = checkOnly ? ["pack", "--dry-run"] : ["pack", "--pack-destination", OUT]
const pack = Bun.spawnSync(["npm", ...packArgs], { cwd: OUT, stdout: "inherit", stderr: "inherit" })
if (pack.exitCode !== 0) process.exit(pack.exitCode)
