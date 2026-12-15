/**
 * Writes a Raycast extension with one native widget per omniwidget source.
 *
 *   bun packages/raycast/src/generate.ts <outDir>
 *
 * The extension imports the widget sources and the mapping straight from this
 * repo (relative paths), so it renders live `load()` data and picks up widget
 * changes on rebuild. Add a widget by adding a line to `WIDGETS`.
 */
import { deflateSync } from "node:zlib"
import * as Path from "node:path"
import type { Ir, Source } from "@omniwidget/core"

export interface WidgetEntry {
  /** Module that exports the source, relative to the repo root. */
  readonly module: string
  /** Name of the exported `WidgetSource`. */
  readonly export: string
  /** Which of the source's sizes to map (Raycast picks the card width itself). Default: medium, else the first. */
  readonly size?: Ir.Size
  /** Shown in Manage Widgets; at least 12 characters. */
  readonly description?: string
}

/** The widgets the extension declares. New widget sources just get a line here. */
export const WIDGETS: ReadonlyArray<WidgetEntry> = [
  {
    module: "widgets/sun/src/widget.ts",
    export: "SunWidget",
    size: "medium",
    description: "Next sunrise or sunset, today's daylight and how far through the day you are"
  },
  { module: "widgets/world-clocks/src/widget.ts", export: "WorldClocksWidget", description: "The time in a few cities, with day offsets and daylight" },
  { module: "widgets/system/src/widget.ts", export: "SystemWidget", description: "CPU, memory, disk and battery of this Mac" },
  { module: "widgets/weather/src/widget.ts", export: "WeatherWidget", description: "Current weather, today's high and low and the coming hours (Open-Meteo)" },
  { module: "widgets/github-prs/src/widget.ts", export: "GithubPrsWidget", description: "Pull requests waiting for your review and your own open ones (gh CLI)" },
  { module: "widgets/countdown/src/widget.ts", export: "CountdownWidget", description: "Days left until the dates that matter, with progress" },
  { module: "widgets/habits/src/widget.ts", export: "HabitsWidget", description: "Habit streaks and today's progress from a local file" },
  { module: "widgets/batteries/src/widget.ts", export: "BatteriesWidget", description: "Charge of this Mac, AirPods, keyboards, mice and controllers" },
  { module: "widgets/now-playing/src/widget.ts", export: "NowPlayingWidget", description: "The track playing in Music or Spotify, with playback buttons" }
]

export const REPO_ROOT = Path.resolve(import.meta.dir, "../../..")
const TEMPLATE = Path.join(import.meta.dir, "../template/omniwidget.tsx")
/** The @raycast/api release whose Widget API this generator targets. */
export const RAYCAST_API_VERSION = "^2.17.1"

/** Seconds → a manifest interval ("90s", "1m", "2h", "1d"); Raycast's shortest is 10s. */
export const interval = (seconds: number): string => {
  const s = Math.max(10, Math.round(seconds))
  if (s % 86_400 === 0) return `${s / 86_400}d`
  if (s % 3_600 === 0) return `${s / 3_600}h`
  if (s % 60 === 0) return `${s / 60}m`
  return `${s}s`
}

/** A manifest widget name: maps to src/widgets/<name>.tsx; must match ^[a-z0-9-~][a-zA-Z0-9-._~]*$. */
export const widgetName = (id: string) => id.toLowerCase().replace(/[^a-z0-9-._~]+/g, "-").replace(/^[-._]+|-+$/g, "") || "widget"
const componentName = (id: string) =>
  id.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("").replace(/^(\d)/, "W$1") || "Widget"
const titleCase = (s: string) =>
  s.replace(/\s+/g, " ").trim().split(" ").map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ")

/** Import specifier from a file in `fromDir` to an absolute path, always relative ("./" or "../"). */
const specifier = (fromDir: string, to: string) => {
  const rel = Path.relative(fromDir, to).split(Path.sep).join("/")
  return rel.startsWith(".") ? rel : `./${rel}`
}

export interface ResolvedWidget {
  readonly entry: WidgetEntry
  readonly source: Source.WidgetSource<any, any>
  readonly name: string
  readonly size: Ir.Size
}

export const resolve = async (entries: ReadonlyArray<WidgetEntry> = WIDGETS): Promise<Array<ResolvedWidget>> => {
  const out: Array<ResolvedWidget> = []
  for (const entry of entries) {
    const mod = await import(Path.join(REPO_ROOT, entry.module))
    const source = mod[entry.export] as Source.WidgetSource<any, any> | undefined
    if (!source || typeof source.view !== "function") throw new Error(`${entry.module} has no WidgetSource export "${entry.export}"`)
    const size = entry.size ?? (source.sizes.includes("medium") ? "medium" : source.sizes[0] ?? "medium")
    if (!source.sizes.includes(size)) throw new Error(`${source.id} has no "${size}" size`)
    out.push({ entry, source, name: widgetName(source.id), size })
  }
  const names = new Set<string>()
  for (const w of out) {
    if (names.has(w.name)) throw new Error(`Two widgets are named "${w.name}"`)
    names.add(w.name)
  }
  return out
}

export const manifest = (widgets: ReadonlyArray<ResolvedWidget>, author = "omniwidget") => ({
  $schema: "https://www.raycast.com/schemas/extension.json",
  name: "omniwidget",
  title: "Omniwidget",
  description: "Omniwidget widgets as native Raycast widgets, generated from their widget sources.",
  icon: "icon.png",
  /** Must be a Raycast store username for `ray validate`/publishing; any value works for `ray develop`. */
  author,
  license: "MIT",
  platforms: ["macOS"],
  categories: ["Productivity"],
  widgets: widgets.map((w) => ({
    name: w.name,
    title: titleCase(w.source.title),
    description: (w.entry.description ?? `${w.source.title} from omniwidget`).padEnd(12, "."),
    ...(w.source.refresh ? { interval: interval(w.source.refresh) } : {})
  })),
  dependencies: { "@raycast/api": RAYCAST_API_VERSION },
  devDependencies: { "@types/react": "19.3.4", "@types/node": "26.6.12", typescript: "^7.0.2" },
  // Without -o, `ray build` installs into ~/.config/raycast/extensions; keep builds local.
  scripts: { build: "ray build -e dist -o dist", dev: "ray develop", lint: "ray lint", check: "tsc --noEmit" }
})

export const TSCONFIG = {
  $schema: "https://json.schemastore.org/tsconfig",
  compilerOptions: {
    target: "ES2023",
    lib: ["ES2023"],
    module: "ESNext",
    moduleResolution: "bundler",
    jsx: "react-jsx",
    strict: true,
    noEmit: true,
    isolatedModules: true,
    esModuleInterop: true,
    skipLibCheck: true,
    resolveJsonModule: true,
    // The widget sources live in the omniwidget repo and import with .ts extensions.
    allowImportingTsExtensions: true,
    types: ["node"]
  },
  include: ["src/**/*"]
}

const widgetFile = (w: ResolvedWidget, widgetsDir: string) => `/** Generated by @omniwidget/raycast from ${w.entry.module} (${w.size}). Regenerate instead of editing. */
import { ${w.entry.export} } from "${specifier(widgetsDir, Path.join(REPO_ROOT, w.entry.module))}"
import { OmniWidget } from "../omniwidget"

export default function ${componentName(w.source.id)}() {
  return <OmniWidget source={${w.entry.export}} size="${w.size}" />
}
`

export const generate = async (
  outDir: string,
  entries: ReadonlyArray<WidgetEntry> = WIDGETS,
  options: { readonly author?: string } = {}
) => {
  const root = Path.resolve(outDir)
  const src = Path.join(root, "src")
  const widgetsDir = Path.join(src, "widgets")
  const widgets = await resolve(entries)
  const template = (await Bun.file(TEMPLATE).text())
    .replace(`"@omniwidget/raycast"`, `"${specifier(src, Path.join(REPO_ROOT, "packages/raycast/src/index.ts"))}"`)
    .replace(`"@omniwidget/core"`, `"${specifier(src, Path.join(REPO_ROOT, "packages/core/src/index.ts"))}"`)
  const files: Record<string, string | Uint8Array> = {
    "package.json": JSON.stringify(manifest(widgets, options.author), null, 2) + "\n",
    "tsconfig.json": JSON.stringify(TSCONFIG, null, 2) + "\n",
    ".gitignore": "node_modules\ndist\nraycast-env.d.ts\n",
    // `ray lint`/`ray validate` run Prettier with the extension's config; match the generated style.
    ".prettierrc": JSON.stringify({ printWidth: 120, semi: false }, null, 2) + "\n",
    "assets/icon.png": icon(),
    "src/omniwidget.tsx": template,
    ...Object.fromEntries(widgets.map((w) => [`src/widgets/${w.name}.tsx`, widgetFile(w, widgetsDir)]))
  }
  for (const [file, content] of Object.entries(files)) await Bun.write(Path.join(root, file), content)
  return { outDir: root, widgets: widgets.map((w) => ({ name: w.name, id: w.source.id, size: w.size })), files: Object.keys(files) }
}

/** A 512×512 PNG (Raycast wants at least 512×512): a rounded sky-blue tile with a sun. */
export const icon = (size = 512): Uint8Array => {
  const raw = new Uint8Array(size * (size * 4 + 1))
  const r = size * 0.22
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const dx = Math.max(r - x, x - (size - 1 - r), 0)
      const dy = Math.max(r - y, y - (size - 1 - r), 0)
      const inside = dx * dx + dy * dy <= r * r
      const sun = (x - size / 2) ** 2 + (y - size * 0.55) ** 2 <= (size * 0.2) ** 2
      const o = y * (size * 4 + 1) + 1 + x * 4
      const [cr, cg, cb] = sun ? [255, 196, 61] : [167, 205, 239]
      raw[o] = cr!
      raw[o + 1] = cg!
      raw[o + 2] = cb!
      raw[o + 3] = inside ? 255 : 0
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes: Uint8Array) => {
    let c = 0xffffffff
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
    return out
  }
  const ihdr = new Uint8Array(13)
  const hv = new DataView(ihdr.buffer)
  hv.setUint32(0, size)
  hv.setUint32(4, size)
  ihdr.set([8, 6, 0, 0, 0], 8)
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(deflateSync(raw))),
    chunk("IEND", new Uint8Array())
  ]
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    png.set(p, at)
    at += p.length
  }
  return png
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const at = args.indexOf("--author")
  const author = at >= 0 ? args[at + 1] : undefined
  const outDir = args.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1))
  if (!outDir || (at >= 0 && !author)) {
    console.error("usage: bun packages/raycast/src/generate.ts <outDir> [--author <raycast-username>]")
    process.exit(1)
  }
  const result = await generate(outDir, WIDGETS, author ? { author } : {})
  console.log(`Wrote a Raycast extension to ${result.outDir}`)
  for (const w of result.widgets) console.log(`  widget ${w.name} (${w.id}, ${w.size})`)
  console.log(`\nNext: cd ${result.outDir} && npm install && npm run dev   # ray develop`)
}
