import { expect, test } from "bun:test"
import { HtmlDialect, Ir } from "@omniwidget/core"
import { chartRange, chartTick, render } from "../src/index.ts"

test("a Vector is emitted from the IR: gradients get page-unique ids, tones are widget colours, text is escaped", () => {
  const w = HtmlDialect.parse(`<ow-widget title="v"><svg viewBox="0 0 10 10" aria-label="A &amp; B" onload="x()">
    <linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="var(--accent)"/></linearGradient>
    <rect width="10" height="10" fill="url(#g)"/><text x="5" y="5" fill="var(--muted)">&lt;b&gt;</text></svg></ow-widget>`)
  // onload keeps the whole svg out of the subset.
  expect(w.root._tag).toBe("Html")
  const ok = HtmlDialect.parse(`<ow-widget title="v"><svg viewBox="0 0 10 10" aria-label="A &amp; B">
    <linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="var(--accent)"/></linearGradient>
    <rect width="10" height="10" fill="url(#g)"/><text x="5" y="5" fill="var(--muted)">&lt;b&gt;</text></svg></ow-widget>`)
  expect(ok.root._tag).toBe("Vector")
  const a = render(ok)
  const b = render(ok)
  const id = /<linearGradient id="([^"]+)"/.exec(a)?.[1]
  expect(id).toBeDefined()
  expect(b).not.toContain(`id="${id}"`)
  expect(a).toContain(`fill:url(#${id})`)
  expect(a).toContain("stop-color:#0a64d6")
  expect(a).toContain(`aria-label="A &amp; B"`)
  expect(a).toContain("&lt;b&gt;</text>")
  expect(a).toContain("fill:color-mix(in srgb,var(--fg) 68%,transparent)")
})

test("charts: zero bars keep a sliver, ranges and ticks match the SwiftUI rules", () => {
  const chart = (c: Partial<Ir.Chart>) => ({ _tag: "Chart", kind: "bar", points: [], ...c }) as Ir.Chart
  expect(chartRange(chart({ points: [0, 0] }))).toEqual({ lo: 0, hi: 1 })
  expect(chartRange(chart({ kind: "line", points: [3, 5], threshold: { value: 8 } }))).toEqual({ lo: 3, hi: 8 })
  expect(chartRange(chart({ kind: "area", points: [3, 5], min: 0, max: 10 }))).toEqual({ lo: 0, hi: 10 })
  expect([chartTick(12), chartTick(12.5), chartTick(12345), chartTick(3_400_000), chartTick(0.25)]).toEqual(["12", "12.5", "12.3k", "3.4M", "0.3"])
  const html = render(new Ir.Widget({ id: "c", title: "c", size: "medium", root: chart({ points: [0, 2] }) }))
  expect(html).toContain(`y="29" height="1"`)
})
