import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Adapters, Ir, Source } from "@omniwidget/core"
import { SunWidget } from "@omniwidget/widget-sun"
import * as ACData from "adaptivecards-templating"
import { AdaptiveCardsOutput, capabilities, makeOutput, sourceTemplate, toCard, widgetTemplate } from "../src/index.ts"
import type { Element } from "../src/Card.ts"
import { escapeMarkdown } from "../src/Output.ts"
import { pngSize, solid } from "../src/Png.ts"
import { kitchenSink } from "./fixtures/kitchen-sink.ts"
import { sunAt, validate } from "./helpers.ts"

const noon = sunAt("2026-12-15T15:13:00Z")
const sun = (size: Ir.Size, data = noon) => Source.render(SunWidget, data, size)

/** Every element in a card, depth first (fallbacks included). */
const elements = (value: unknown): Array<Element> => {
  if (Array.isArray(value)) return value.flatMap(elements)
  if (typeof value !== "object" || value === null) return []
  const own = "type" in value && typeof value.type === "string" ? [value as Element] : []
  return [...own, ...Object.values(value).flatMap(elements)]
}

const withoutIds = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(withoutIds)
    : typeof v === "object" && v !== null
    ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "id").map(([k, x]) => [k, withoutIds(x)]))
    : v

describe("schema validation (official 1.5 and 1.6 JSON schemas)", () => {
  for (const version of ["1.5", "1.6"] as const) {
    test(`sun widget, every size, ${version}`, async () => {
      for (const size of SunWidget.sizes) {
        const card = toCard(sun(size), { version })
        expect(card.version).toBe(version)
        expect(await validate(card, version)).toEqual([])
      }
    })
    test(`every node kind, both prompt modes, ${version}`, async () => {
      for (const prompt of ["submit", "execute"] as const) {
        expect(await validate(toCard(kitchenSink, { version, prompt }), version)).toEqual([])
      }
    })
  }

  test("container-style bars", async () => {
    expect(await validate(toCard(kitchenSink, { bars: "styles" }))).toEqual([])
    expect(await validate(toCard(sun("small"), { bars: "styles" }))).toEqual([])
  })

  test("raster graphics with snapshots", async () => {
    const card = toCard(kitchenSink, { graphics: "raster", snapshot: () => "data:image/png;base64,iVBORw0KGgo=" })
    expect(await validate(card)).toEqual([])
    expect(elements(card).filter((e) => e.type === "Image").length).toBeGreaterThan(5)
  })

  test("Teams elements are outside the official schema, but each carries a valid standard fallback", async () => {
    const card = toCard(kitchenSink, { teams: true })
    const teams = elements(card).filter((e) => ["Chart.Line", "Chart.VerticalBar", "ProgressBar", "Badge"].includes(e.type))
    expect(new Set(teams.map((e) => e.type))).toEqual(new Set(["Chart.Line", "Chart.VerticalBar", "ProgressBar", "Badge"]))
    expect(await validate(card)).not.toEqual([])
    // What a standard renderer does: replace each unknown element by its fallback.
    const downgrade = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(downgrade)
        : typeof v === "object" && v !== null
        ? "fallback" in v && teams.includes(v as unknown as Element)
          ? downgrade(v.fallback)
          : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, downgrade(x)]))
        : v
    expect(await validate(downgrade(card))).toEqual([])
  })
})

describe("mapping", () => {
  test("capabilities are honest: Html is never drawn, graphics can be left to snapshots", () => {
    expect(AdaptiveCardsOutput.capabilities.nodes.has("Html")).toBe(false)
    expect(AdaptiveCardsOutput.capabilities.nodes.has("Raster")).toBe(true)
    expect(capabilities({ graphics: "raster" }).nodes.has("Chart")).toBe(false)
  })

  test("text styles follow the Windows widgets type ramp; tones map to colors", () => {
    const card = toCard(kitchenSink)
    const byText = (t: string) => elements(card).find((e) => e.type === "TextBlock" && e.text === t)
    expect(byText("Display \\*bold?\\*")).toMatchObject({ size: "extraLarge", weight: "bolder" })
    expect(byText("Title")).toMatchObject({ size: "large", weight: "bolder", style: "heading", color: "accent" })
    expect(byText("Headline")).toMatchObject({ weight: "bolder", color: "good" })
    expect(byText("\\- not a list item")).toMatchObject({ color: "attention" })
    expect(byText("caption \\[x\\](y)")).toMatchObject({ size: "small", isSubtle: true })
    expect(byText("npm run build")).toMatchObject({ fontType: "monospace" })
  })

  test("Markdown is escaped only where it would format", () => {
    expect(escapeMarkdown("1. a *b* _c_")).toBe("1\\. a \\*b\\* \\_c\\_")
    expect(escapeMarkdown("- item")).toBe("\\- item")
    expect(escapeMarkdown("# 1 in class")).toBe("\\# 1 in class")
    expect(escapeMarkdown("~~old~~")).toBe("\\~\\~old\\~\\~")
    expect(escapeMarkdown("see [docs](https://x)")).toBe("see \\[docs\\](https://x)")
    for (const plain of ["4:42 PM", "snake_case", "5 * 3 = 15", "−32s vs yesterday"]) expect(escapeMarkdown(plain)).toBe(plain)
  })

  test("image bars: solid PNGs proportioned for the nominal width", () => {
    const url = solid([10, 100, 214, 255], 166, 8)
    expect(pngSize(url)).toEqual({ width: 166, height: 8 })
    expect(url.length).toBeLessThan(400)
    const card = toCard(sun("medium"))
    const range = elements(card).find((e) => e.type === "Container" && String(e.id).startsWith("ow-range-"))
    const bars = elements(range).filter((e) => e.type === "Image")
    expect(bars.map((b) => pngSize(String(b.url))!.height)).toEqual([8, 8, 8, 8, 8])
    expect(bars.reduce((w, b) => w + pngSize(String(b.url))!.width, 0)).toBeCloseTo(332, -1)
  })

  test("horizontal stacks become ColumnSets; justify between widens the first column", () => {
    const card = toCard(sun("medium"))
    const row = card.body[0]!
    expect(row.type).toBe("ColumnSet")
    expect((row.columns as Array<Element>).map((c) => c.width)).toEqual(["stretch", "auto"])
  })

  test("adjacent Stats become one FactSet, adjacent Buttons one ActionSet; Run is dropped", () => {
    const card = toCard(kitchenSink)
    const facts = elements(card).filter((e) => e.type === "FactSet")
    expect(facts).toHaveLength(1)
    expect(facts[0]!.facts).toEqual([{ title: "Pass rate", value: "98% (+2%)" }, { title: "Queue", value: "3" }])
    const sets = elements(card).filter((e) => e.type === "ActionSet")
    expect(sets).toHaveLength(1)
    expect((sets[0]!.actions as Array<Element>).map((a) => a.type)).toEqual(["Action.OpenUrl", "Action.Submit"])
  })

  test("Prompt → Action.Submit data, or Action.Execute with a verb for widget hosts", () => {
    const submit = elements(toCard(kitchenSink)).find((e) => e.type === "Action.Submit" && e.title === "Ask")
    expect(submit?.data).toEqual({ omniwidget: "prompt", text: "Why did the last build fail?" })
    const execute = elements(toCard(kitchenSink, { prompt: "execute" })).find((e) => e.type === "Action.Execute" && e.title === "Ask")
    expect(execute).toMatchObject({ verb: "omniwidget.prompt", data: { omniwidget: "prompt", text: "Why did the last build fail?" } })
  })

  test("Html and Raster: a snapshot image when the host has one, else their text", () => {
    const plain = elements(toCard(kitchenSink)).filter((e) => e.type === "TextBlock" && e.isSubtle && e.wrap)
    expect(plain.map((e) => e.text)).toEqual(["Live map", "Snapshot me"])
    const snap = elements(toCard(kitchenSink, { snapshot: (n) => (n._tag === "Html" ? "https://x/map.png" : undefined) }))
    expect(snap.find((e) => e.type === "Image" && e.url === "https://x/map.png")).toMatchObject({ altText: "Live map" })
  })

  test("registers as an output adapter", async () => {
    const card = await Effect.runPromise(
      Effect.gen(function*() {
        const adapters = yield* Adapters.Adapters
        const out = yield* adapters.output("adaptive-cards")
        return yield* out.render(sun("small"))
      }).pipe(Effect.provide(Adapters.Adapters.make({ output: [makeOutput({ version: "1.6" })] })))
    )
    expect(card).toMatchObject({ type: "AdaptiveCard", version: "1.6" })
  })
})

describe("template + data (Adaptive Cards Templating)", () => {
  const expand = (template: unknown, data: unknown, size?: string) =>
    new ACData.Template(template).expand({ $root: data, ...(size ? { $host: { widgetSize: size } } : {}) } as never)

  test("one widget: expanding the template with its data gives the plain card", () => {
    for (const w of [sun("large"), kitchenSink]) {
      const { template, data } = widgetTemplate(w)
      expect(JSON.stringify(template)).not.toMatch(/Toronto|deploy-web/) // texts live in the data
      expect(expand(template, data)).toEqual(toCard(w))
    }
  })

  test("a source: one template for all sizes, picked by $host.widgetSize", async () => {
    const { template, data } = sourceTemplate(SunWidget, noon)
    expect(Object.keys(data)).toEqual(["small", "medium", "large"])
    for (const size of SunWidget.sizes) {
      const card = expand(template, data, size) as { body: Array<Element> }
      expect(card.body).toHaveLength(1)
      const direct = toCard(sun(size), { prompt: "execute" })
      // ids are numbered across sizes in the template, so only they differ
      expect(withoutIds(card.body[0]!.items)).toEqual(withoutIds(direct.body))
      expect(await validate(card)).toEqual([])
    }
  })

  test("the template stays the same through the day; only data changes", () => {
    const times = ["2026-12-15T11:00:00Z", "2026-12-15T15:13:00Z", "2026-12-15T23:30:00Z", "2026-06-21T12:00:00Z"]
    const results = times.map((t) => sourceTemplate(SunWidget, sunAt(t)))
    for (const r of results.slice(1)) {
      expect(r.template).toEqual(results[0]!.template)
      expect(r.data).not.toEqual(results[0]!.data)
    }
  })
})

describe("vectors and richer charts", () => {
  const w = (root: Ir.Node) => new Ir.Widget({ id: "v", title: "V", size: "medium", root })

  test("a vector is lowered: snapshot if the host has one, else its label as text", async () => {
    const icon: Ir.Node = { _tag: "Vector", viewBox: [0, 0, 24, 24], label: "Sunny", items: [] }
    expect(capabilities().nodes.has("Vector")).toBe(false)
    const plain = toCard(w(icon))
    expect(JSON.stringify(plain.body)).toContain(`"text":"Sunny"`)
    const snap = toCard(w(icon), { snapshot: () => "data:image/png;base64,AAAA" })
    expect(elements(snap.body).some((e) => e.type === "Image" && e.altText === "Sunny")).toBe(true)
    expect(await validate(plain, "1.5")).toEqual([])
  })

  test("Teams line charts carry every series and the x labels", async () => {
    const chart: Ir.Node = { _tag: "Chart", kind: "area", label: "Visitors", name: "Now", points: [1, 2], series: [{ name: "Before", points: [2, null] }], xLabels: ["M", "T"] }
    const card = toCard(w(chart), { teams: true })
    const line = elements(card.body).find((e) => e.type === "Chart.Line") as unknown as { data: Array<{ legend: string; values: Array<{ x: unknown; y: unknown }> }> }
    expect(line.data.map((d) => d.legend)).toEqual(["Now", "Before"])
    expect(line.data[1]!.values).toEqual([{ x: "M", y: 2 }])
  })
})
