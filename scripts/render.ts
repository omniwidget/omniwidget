/**
 * Renders every registered widget, in every size, through both output
 * adapters: one web gallery (gallery.html) and a SwiftUI PNG per widget and
 * size via owrender.
 *
 *   bun scripts/render.ts [outDir] [--sample] [--only id,id]
 *
 *   --sample  use each widget's sample data instead of running its loader
 *             (loaders that fail fall back to the sample either way)
 *   --only    render just these widget ids
 *
 * Without --sample, loaders run for real: the system, batteries, now-playing,
 * github-prs and habits renders then contain this machine's data. Don't publish those.
 */
import { Effect, Schema } from "effect"
import { Ir, Source, Platform } from "@omniwidget/core"
import { type AnyWidgetSource, widgets } from "@omniwidget/widgets"
import { CSS, render } from "@omniwidget/web"

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const option = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const only = option("--only")?.split(",")
const out = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--only") ?? "out"
const useSample = flag("--sample")
const owrender = `${import.meta.dir}/../apps/swift-render/.build/release/owrender`
// The SwiftUI step is optional: without the binary (not macOS, or not built) only the web gallery is written.
const hasOwrender = await Bun.file(owrender).exists()
if (!hasOwrender) console.warn(`owrender not built (cd apps/swift-render && swift build -c release); skipping SwiftUI PNGs`)

/** File name prefix; the sun keeps "sun-" because the site links its PNGs by that name. */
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

const program = Effect.gen(function*() {
  const sections: Array<string> = []
  const pngs: Array<string> = []
  for (const w of widgets.filter((w) => only === undefined || only.includes(w.id))) {
    const { data, from } = yield* dataFor(w)
    const tiles: Array<string> = []
    for (const size of w.sizes) {
      const widget = Source.render(w, data, size)
      const base = `${out}/${fileKey(w)}-${size}`
      yield* Effect.promise(() => Bun.write(`${base}.json`, JSON.stringify(Schema.encodeSync(Ir.Widget)(widget), null, 2)))
      tiles.push(`<figure>${render(widget)}<figcaption>${size}</figcaption></figure>`)
      if (!hasOwrender) continue
      const proc = Bun.spawnSync([owrender, `${base}.json`, `${base}-swiftui.png`, "2"])
      if (proc.exitCode === 0) pngs.push(`${base}-swiftui.png`)
      else yield* Effect.logWarning(`owrender ${w.id} ${size}: ${proc.stderr.toString()}`)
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
  yield* Effect.log(`wrote ${out}/gallery.html and ${pngs.length} SwiftUI PNGs`)
})

Effect.runPromise(program.pipe(Effect.provide(Platform.layer)))
