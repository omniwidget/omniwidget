import { expect, test } from "bun:test"
import { Schema } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import { parse } from "../src/HtmlDialect.ts"
import { isPathData, Node, type Vector, Widget } from "../src/Ir.ts"
import { fromMarkup, parsePath, parseTransform } from "../src/Svg.ts"

const vector = (svg: string): Vector => {
  const r = fromMarkup(svg)
  if (r._tag !== "Vector") throw new Error(r.reason)
  Schema.decodeUnknownSync(Node)(r.vector)
  return r.vector
}
const reason = (svg: string) => {
  const r = fromMarkup(svg)
  return r._tag === "Unsupported" ? r.reason : "converted"
}

test("the fixture icons: which become native vectors", () => {
  const dir = new URL("./fixtures/svg/", import.meta.url)
  const results = Object.fromEntries(readdirSync(dir).sort().map((f) => {
    const r = fromMarkup(readFileSync(new URL(f, dir), "utf8"))
    if (r._tag === "Vector") Schema.decodeUnknownSync(Node)(r.vector)
    return [f, r._tag === "Vector" ? "Vector" : r.reason]
  }))
  expect(results).toEqual({
    "01-sun-stroke.svg": "Vector",
    "02-bell-solid.svg": "Vector",
    "03-cloud-material.svg": "Vector",
    "04-weather-illustration.svg": "Vector",
    "05-app-badge.svg": "Vector",
    "06-donut.svg": "Vector",
    "07-inkscape-export.svg": "Vector",
    "08-sprite-use.svg": "unsupported SVG element <symbol>: repeat the shapes instead of referencing them",
    "09-drop-shadow.svg": "unsupported SVG element <filter>: use paths and fills only (no blur or shadow effects)",
    "10-clipped-avatar.svg": "unsupported SVG element <clipPath>: draw the visible shape as a path instead",
    "11-css-classes.svg": "unsupported SVG element <style>: put fill and stroke on the shapes",
    "12-status-badge.svg": "Vector"
  })
})

test("path data: relative commands, shorthands and packed arc flags become absolute M/L/Q/C/Z", () => {
  const cmds = parsePath("m10 10h5v5H10zM0 0q5 5 10 0t10 0c1 1 2 2 3 3s4 4 5 5a2 2 0 011 1")
  expect(cmds.map((c) => c.c).join("")).toBe("MLLLZMQQCCC")
  expect(cmds[1]!.p).toEqual([15, 10])
  expect(cmds[2]!.p).toEqual([15, 15])
  // T reflects the previous control point.
  expect(cmds[7]!.p).toEqual([15, -5, 20, 0])
  // S reflects the previous C's second control point.
  expect(cmds[9]!.p.slice(0, 2)).toEqual([24, 4])
  // The arc ends where it should.
  expect(cmds[10]!.p.slice(4).map((v) => Math.round(v * 1000) / 1000)).toEqual([29, 9])
  expect(() => parsePath("10 10")).toThrow()
})

test("a half-circle arc is two cubic segments on the circle", () => {
  const v = vector(`<svg viewBox="0 0 20 20"><path d="M0 10A10 10 0 0 1 20 10"/></svg>`)
  const d = v.items[0]!._tag === "Path" ? v.items[0]!.d : ""
  expect(d.split(" C ").length).toBe(3)
  expect(d.endsWith("20 10")).toBe(true)
  expect(isPathData(d)).toBe(true)
})

test("transforms are multiplied into the coordinates; stroke widths scale", () => {
  expect(parseTransform("translate(10,5) scale(2)")).toEqual([2, 0, 0, 2, 10, 5])
  const v = vector(`<svg viewBox="0 0 100 100"><g transform="translate(10 10)"><rect width="10" height="10" transform="scale(2)" stroke="red" stroke-width="1"/></g></svg>`)
  expect(v.items[0]).toMatchObject({ d: "M 10 10 L 30 10 L 30 30 L 10 30 Z", strokeWidth: 2, stroke: { _tag: "Color", color: "#ff0000" }, fill: { _tag: "Color", color: "#000000" } })
  expect(() => parseTransform("perspective(3)")).toThrow()
})

test("styles inherit; style= overrides attributes; group opacity folds into each shape", () => {
  const v = vector(`<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" data-tone="accent"><g opacity="0.5" style="stroke-width:3"><circle cx="5" cy="5" r="2" style="stroke-opacity:.5"/><line x1="0" y1="0" x2="10" y2="10" stroke="var(--danger)" stroke-dasharray="2"/></g></svg>`)
  expect(v.items[0]).toMatchObject({ stroke: { _tag: "Tone", tone: "accent" }, strokeOpacity: 0.25, strokeWidth: 3 })
  expect(v.items[0]).not.toHaveProperty("fill")
  expect(v.items[1]).toMatchObject({ stroke: { _tag: "Tone", tone: "danger" }, dash: [2, 2], strokeOpacity: 0.5 })
})

test("colours: hex, rgb(a), hsl, names, alpha folded into opacity, widget colours", () => {
  const fills = (f: string) => vector(`<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="${f}"/></svg>`).items[0]
  expect(fills("#abc")).toMatchObject({ fill: { color: "#aabbcc" } })
  expect(fills("rgba(255, 0, 0, .5)")).toMatchObject({ fill: { color: "#ff0000" }, fillOpacity: 0.5 })
  expect(fills("hsl(120, 100%, 25%)")).toMatchObject({ fill: { color: "#008000" } })
  expect(fills("rebeccapurple")).toMatchObject({ fill: { color: "#663399" } })
  expect(fills("var(--bg)")).toMatchObject({ fill: { _tag: "Tone", tone: "background" } })
  expect(fills("var(--muted)")).toMatchObject({ fill: { _tag: "Tone", tone: "muted" } })
  expect(vector(`<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="none"/></svg>`).items).toEqual([])
  expect(reason(`<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="var(--brand)"/></svg>`)).toContain("unknown colour variable")
})

test("gradients move into viewBox units", () => {
  const v = vector(`<svg viewBox="0 0 100 100"><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="50%" stop-color="#000" stop-opacity=".5"/></linearGradient><rect x="10" y="20" width="50" height="40" fill="url(#g)"/></svg>`)
  expect(v.items[0]).toMatchObject({
    fill: { _tag: "Linear", x1: 10, y1: 20, x2: 10, y2: 60, stops: [{ offset: 0, color: { color: "#ffffff" } }, { offset: 0.5, opacity: 0.5 }] }
  })
  const r = vector(`<svg viewBox="0 0 100 100"><radialGradient id="r" gradientUnits="userSpaceOnUse" cx="50" cy="50" r="10"><stop offset="0" stop-color="red"/></radialGradient><g transform="scale(2)"><circle cx="25" cy="25" r="20" fill="url(#r)"/></g></svg>`)
  expect(r.items[0]).toMatchObject({ fill: { _tag: "Radial", cx: 100, cy: 100, r: 20 } })
})

test("text: position, size, anchor, baseline; uniform scales fold in, rotations keep a matrix", () => {
  const v = vector(`<svg viewBox="0 0 100 100"><g transform="translate(10 10) scale(2)"><text x="5" y="5" font-size="10" font-weight="bold" text-anchor="middle" dominant-baseline="central" fill="currentColor">Hi &amp; bye</text></g><text transform="rotate(90)" font-family="Verdana">Up</text></svg>`)
  expect(v.items[0]).toEqual({ _tag: "Text", text: "Hi & bye", x: 20, y: 20, size: 20, weight: 700, anchor: "middle", baseline: "middle", fill: { _tag: "Tone", tone: "default" } })
  expect(v.items[1]).toMatchObject({ text: "Up", size: 16, transform: [0, 1, -1, 0, 0, 0] })
  expect(reason(`<svg viewBox="0 0 10 10"><text>a<tspan>b</tspan></text></svg>`)).toContain("<tspan>")
})

test("label from aria-label or <title>; size from width and height (units too)", () => {
  expect(vector(`<svg viewBox="0 0 10 10" aria-label="Sun"></svg>`).label).toBe("Sun")
  expect(vector(`<svg viewBox="0 0 10 10"><title>Moon</title></svg>`).label).toBe("Moon")
  expect(vector(`<svg viewBox="0 0 10 10" aria-hidden="true" aria-label="x"></svg>`).label).toBeUndefined()
  expect(vector(`<svg width="24" height="12"></svg>`)).toMatchObject({ viewBox: [0, 0, 24, 12], width: 24, height: 12 })
  expect(vector(`<svg viewBox="0 0 10 10" width="1em" height="100%"></svg>`)).toMatchObject({ width: 15 })
  expect(vector(`<svg viewBox="0 0 10 10" width="10mm"></svg>`).width).toBeCloseTo(37.795, 2)
})

test("anything outside the subset says why, and what to use instead", () => {
  expect(reason(`<svg></svg>`)).toContain("needs a viewBox")
  expect(reason(`<svg viewBox="0 0 1 1"><image href="x.png"/></svg>`)).toContain("use <img> outside the SVG")
  expect(reason(`<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>`)).toContain("scripts never run")
  expect(reason(`<svg viewBox="0 0 1 1"><rect width="1" height="1" onclick="x()"/></svg>`)).toContain("event handler")
  expect(reason(`<svg viewBox="0 0 1 1"><path d="M0 0L1 1" marker-end="url(#a)"/></svg>`)).toContain("markers")
  expect(reason(`<svg viewBox="0 0 1 1"><rect width="1" height="1" mask="url(#m)"/></svg>`)).toContain("draw the visible shape")
  expect(reason(`<svg viewBox="0 0 1 1"><animate/></svg>`)).toContain("don't animate")
  expect(reason(`<svg viewBox="0 0 1 1" preserveAspectRatio="none"></svg>`)).toContain("preserveAspectRatio")
  expect(reason(`<svg viewBox="0 0 1 1"><rect width="50%" height="1"/></svg>`)).toContain("percentages")
  expect(reason(`<svg viewBox="0 0 1 1"><rect width="1" height="1" style="mix-blend-mode:multiply"/></svg>`)).toContain("mix-blend-mode")
  expect(reason(`<svg viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(401)}</svg>`)).toContain("more than 400")
})

test("the dialect: <svg> in the subset is a Vector, the rest stays Html; no markup survives", () => {
  const w = parse(`<ow-widget><svg viewBox="0 0 10 10" aria-label="&lt;b&gt;"><path d="M0 0L10 10" stroke="red" data-x="&quot;><script>"/></svg><svg viewBox="0 0 1 1"><foreignObject><div>hi</div></foreignObject></svg></ow-widget>`)
  const kids = w.root._tag === "Stack" ? w.root.children : []
  expect(kids.map((k) => k._tag)).toEqual(["Vector", "Html"])
  const json = JSON.stringify(Schema.encodeSync(Widget)(w).root)
  expect(JSON.stringify(kids[0])).not.toContain("script")
  expect(json).toContain(`"label":"<b>"`)
})

test("streaming: every prefix of an <svg> parses to a valid widget", () => {
  const src = readFileSync(new URL("./fixtures/svg/04-weather-illustration.svg", import.meta.url), "utf8")
  const html = `<ow-widget title="x"><p>Now</p>${src}</ow-widget>`
  for (let i = 1; i <= html.length; i += 5) {
    const w = parse(html.slice(0, i))
    expect(() => Schema.decodeUnknownSync(Widget)(Schema.encodeSync(Widget)(w))).not.toThrow()
  }
})

test("charts: area, series, labels, axis, threshold, range; gaps are kept", () => {
  const w = parse(`<figure data-chart="area" data-name="Today" data-tone="accent" data-points="1,,3" data-labels="a,,c" data-axis data-threshold="2" data-threshold-label="Goal" data-threshold-tone="success" data-min="0" data-max="5" aria-label="T"><ow-series name="Before" points="2,2,2" data-tone="muted"></ow-series></figure>`)
  expect(w.root).toEqual({
    _tag: "Chart",
    kind: "area",
    label: "T",
    name: "Today",
    points: [1, null, 3],
    tone: "accent",
    series: [{ name: "Before", points: [2, 2, 2], tone: "muted" }],
    xLabels: ["a", "", "c"],
    yAxis: true,
    threshold: { value: 2, label: "Goal", tone: "success" },
    min: 0,
    max: 5
  })
  // Without data-points the first series is the primary one; old charts decode unchanged.
  const s = parse(`<div data-chart="bar"><ow-series name="A" points="1,2"></ow-series><ow-series name="B" points="3,4"></ow-series></div>`)
  expect(s.root).toEqual({ _tag: "Chart", kind: "bar", name: "A", points: [1, 2], series: [{ name: "B", points: [3, 4] }] })
  expect(Schema.decodeUnknownSync(Node)({ _tag: "Chart", kind: "line", points: [1, null, 2] })).toBeDefined()
})
