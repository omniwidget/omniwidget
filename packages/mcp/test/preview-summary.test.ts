import { expect, test } from "bun:test"
import { HtmlDialect } from "@omniwidget/core"
import { EXAMPLES } from "../src/Guide.ts"
import { summarize } from "../src/preview/summary.ts"

test("summarizes every guide example as short text with its title and content", () => {
  for (const example of EXAMPLES) {
    const widget = HtmlDialect.parse(example.html, "x")
    const text = summarize(widget)
    expect(text).toStartWith(`The omniwidget preview shows the widget "${widget.title}" (${widget.size}):\n`)
    expect(text.split("\n").length).toBeGreaterThan(1)
    expect(text.length).toBeLessThanOrEqual(800)
  }
})

test("rows of short parts read on one line", () => {
  const widget = HtmlDialect.parse(
    `<ow-widget title="T"><div data-direction="horizontal"><p>Build</p><mark>ok</mark><button data-prompt="x">Rerun</button></div></ow-widget>`,
    "x"
  )
  expect(summarize(widget)).toContain("Build · [ok] · [button: Rerun]")
})
