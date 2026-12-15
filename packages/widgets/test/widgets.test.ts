import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { byId, widgets } from "@omniwidget/widgets"

test("the registry lists every widget once, sun included", () => {
  const ids = widgets.map((w) => w.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids).toContain("sunrise-sunset")
  expect(ids).toEqual(expect.arrayContaining(["world-clocks", "system", "weather", "github-prs", "countdown", "habits"]))
  expect(byId("weather")?.title).toBe("Weather")
})

test("every widget's defaults are valid settings", () => {
  for (const w of widgets) {
    expect(() => Schema.decodeUnknownSync(w.config)(w.defaults)).not.toThrow()
  }
})

test("every widget with sample data renders every size to a valid widget", () => {
  for (const w of widgets.filter((w) => w.sample !== undefined)) {
    for (const size of w.sizes) {
      const widget = Source.render(w, w.sample, size)
      expect(widget.id).toBe(w.id)
      expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(widget))).not.toThrow()
    }
  }
})

test("the registry can be bundled for a browser", async () => {
  const out = await Bun.build({ entrypoints: [`${import.meta.dir}/../src/index.ts`], target: "browser" })
  expect(out.success).toBe(true)
  const code = await out.outputs[0]!.text()
  expect(code).not.toContain("node:child_process")
})
