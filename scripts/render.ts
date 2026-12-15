/**
 * Dogfood: build the sun widget for every size from one source, then render
 * each through two output adapters — web HTML and native SwiftUI (PNG).
 *   bun scripts/render.ts [outDir]
 */
import { Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { SunWidget } from "@omniwidget/widget-sun"
import { CSS, render } from "@omniwidget/web"

const out = process.argv[2] ?? "out"
const owrender = `${import.meta.dir}/../apps/swift-render/.build/release/owrender`

const program = Effect.gen(function*() {
  const fragments: Array<string> = []
  for (const size of SunWidget.sizes) {
    const widget = yield* Source.build(SunWidget, size)
    const json = `${out}/sun-${size}.json`
    yield* Effect.promise(() => Bun.write(json, JSON.stringify(Schema.encodeSync(Ir.Widget)(widget), null, 2)))
    fragments.push(`<section><h3>${size}</h3>${render(widget)}</section>`)
    const proc = Bun.spawnSync([owrender, json, `${out}/sun-${size}-swiftui.png`, "2"])
    if (proc.exitCode !== 0) yield* Effect.logWarning(`owrender ${size}: ${proc.stderr.toString()}`)
  }
  yield* Effect.promise(() =>
    Bun.write(`${out}/sun.html`, `<!doctype html><meta charset="utf-8"><title>Sunrise &amp; Sunset</title>
<style>${CSS}body{margin:0;padding:32px;background:#e9e7e3;font:14px system-ui;display:flex;gap:28px;flex-wrap:wrap;align-items:flex-start}h3{margin:0 0 8px;color:#666;font-weight:500}</style>
${fragments.join("\n")}`)
  )
  yield* Effect.log(`wrote ${out}/sun.html and SwiftUI PNGs for ${SunWidget.sizes.join(", ")}`)
})

Effect.runPromise(program)
