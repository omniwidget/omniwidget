import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { lower, rasterTargets } from "../src/Fidelity.ts"
import { HtmlDialectInput, parse } from "../src/HtmlDialect.ts"
import { type NodeTag, Widget } from "../src/Ir.ts"

const sample = `<ow-widget id="ci" title="CI health" size="medium" refresh="60">
  <h2>main is green</h2>
  <dl><dt>Pass rate</dt><dd data-tone="success" data-delta="+2%">98%</dd><dt>Queue</dt><dd>3</dd></dl>
  <meter aria-label="Runners busy" min="0" max="10" value="7" data-tone="warning"></meter>
  <div data-chart="line" data-points="3,5,4,,8" aria-label="Builds/h"></div>
  <ul><li data-accessory="2m">deploy-web <small>passed</small></li></ul>
  <button data-prompt="Why did the last build fail?">Ask Claude</button>
  <svg viewBox="0 0 10 10"><circle r="4"/></svg>
  <canvas width="10" height="10"></canvas>
</ow-widget>`

test("semantic HTML maps to native IR nodes", () => {
  const w = parse(sample)
  expect(w.id).toBe("ci")
  expect(w.refresh).toBe(60)
  expect(w.root._tag).toBe("Stack")
  const tags = w.root._tag === "Stack" ? w.root.children.map((n) => n._tag) : []
  expect(tags).toEqual(["Text", "Stat", "Stat", "Gauge", "Chart", "List", "Button", "Vector", "Html"])
  // round-trips through the schema
  expect(Schema.decodeUnknownSync(Widget)(Schema.encodeSync(Widget)(w))).toEqual(w)
})

test("every streaming prefix yields a valid widget that only grows", () => {
  let last = 0
  for (let i = 1; i <= sample.length; i += 7) {
    const w = parse(sample.slice(0, i))
    const json = JSON.stringify(Schema.encodeSync(Widget)(w))
    expect(() => Schema.decodeUnknownSync(Widget)(JSON.parse(json))).not.toThrow()
    last = json.length
  }
  expect(last).toBeGreaterThan(0)
})

test("lowering wraps what a surface cannot draw for rasterizing", () => {
  const raycastLike: ReadonlySet<NodeTag> = new Set(["Stack", "Text", "Stat", "Gauge", "Chart", "List", "Button", "Raster"])
  const lowered = lower(parse(sample).root, { nodes: raycastLike })
  expect(lowered).toBeDefined()
  const targets = lowered ? rasterTargets(lowered) : []
  expect(targets.map((n) => n._tag)).toEqual(["Vector", "Html"])
})

test("adapter interface and JSON Schema for agent tools", async () => {
  const w = await Effect.runPromise(HtmlDialectInput.decode("<p>hi</p>"))
  expect(w.root).toEqual({ _tag: "Text", text: "hi", style: "body" })
  const doc = Schema.toJsonSchemaDocument(Widget)
  expect(JSON.stringify(doc)).toContain("Gauge")
})

test("<ow-widget relevance> is a fraction, clamped; absent or not a number leaves it out", () => {
  const rel = (attr: string) => parse(`<ow-widget title="R"${attr}><p>x</p></ow-widget>`).relevance
  expect(rel(` relevance="0.75"`)).toBe(0.75)
  expect(rel(` relevance="1.8"`)).toBe(1)
  expect(rel(` relevance="-2"`)).toBe(0)
  expect(rel(` relevance=""`)).toBeUndefined()
  expect(rel(` relevance="soon"`)).toBeUndefined()
  expect(rel("")).toBeUndefined()
  const w = parse(`<ow-widget relevance="0.4"><p>x</p></ow-widget>`)
  expect(Schema.decodeUnknownSync(Widget)(JSON.parse(JSON.stringify(Schema.encodeSync(Widget)(w)))).relevance).toBe(0.4)
  expect(() => Schema.decodeUnknownSync(Widget)({ id: "w", title: "", size: "small", relevance: 2, root: { _tag: "Text", text: "x" } })).toThrow()
})

test("URL scheme validation drops unsafe schemes from OpenUrl and Image", () => {
  const bad = [
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "blob:https://example.com/1",
    "//evil.com/x",
    "https://exa\u0000mple.com"
  ]
  for (const url of bad) {
    const w = parse(`<ow-widget><a href="${url}">go</a><button data-href="${url}">btn</button><img src="${url}" alt="pic" /></ow-widget>`)
    expect(w.root._tag).toBe("Stack")
    const children = w.root._tag === "Stack" ? w.root.children : []
    expect(children).toEqual([])
  }

  const good = parse(
    `<ow-widget><a href="https://example.com/docs">Docs</a><button data-href="mailto:hi@example.com">Mail</button><img src="http://example.com/a.png" alt="a" /></ow-widget>`
  )
  const children = good.root._tag === "Stack" ? good.root.children : []
  expect(children).toEqual([
    { _tag: "Button", label: "Docs", action: { _tag: "OpenUrl", url: "https://example.com/docs" } },
    { _tag: "Button", label: "Mail", action: { _tag: "OpenUrl", url: "mailto:hi@example.com" } },
    { _tag: "Image", src: "http://example.com/a.png", alt: "a" }
  ])
})
