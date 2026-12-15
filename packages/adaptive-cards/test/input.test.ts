import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Adapters, Ir, Source, State } from "@omniwidget/core"
import { SunWidget } from "@omniwidget/widget-sun"
import { AdaptiveCardsInput, closeJson, read, toCard } from "../src/index.ts"
import { kitchenSink } from "./fixtures/kitchen-sink.ts"
import { expectedAfterRoundTrip, sunAt } from "./helpers.ts"

const json = (w: Ir.Widget) => Schema.encodeSync(Ir.Widget)(w)
const decoded = (source: unknown, options?: Parameters<typeof read>[1]) => {
  const r = read(source, options)
  if (r instanceof Adapters.AdapterError) throw r
  return r
}

describe("round trip IR → card → IR", () => {
  const data = sunAt("2026-12-15T15:13:00Z")
  for (const size of SunWidget.sizes) {
    test(`sun widget, ${size}: text, structure, ranges and lists survive`, () => {
      const w = Source.render(SunWidget, data, size)
      const back = decoded(toCard(w))
      expect(back.warnings).toEqual([])
      expect(back.widget.title).toBe(w.title)
      // State: the card holds every page, the reader sees the visible one (the defaults).
      const shown = State.resolve(w)
      expect(json(back.widget).root).toEqual(json(new Ir.Widget({ ...shown, root: expectedAfterRoundTrip(shown.root)! })).root)
    })
  }

  test("every node kind, with only the documented losses", () => {
    const back = decoded(toCard(kitchenSink), { id: "kitchen-sink", size: "large" })
    expect(back.warnings).toEqual([])
    const expected = new Ir.Widget({ ...kitchenSink, root: expectedAfterRoundTrip(kitchenSink.root)! })
    expect(json(back.widget)).toEqual(json(expected))
  })

  test("container-style bars read back the same", () => {
    const back = decoded(toCard(kitchenSink, { bars: "styles" }), { id: "kitchen-sink", size: "large" })
    expect(json(back.widget)).toEqual(json(new Ir.Widget({ ...kitchenSink, root: expectedAfterRoundTrip(kitchenSink.root)! })))
  })

  test("Teams elements read back too (charts lose gaps, gauges their label in standard hosts)", () => {
    const back = decoded(toCard(kitchenSink, { teams: true, prompt: "execute" }))
    const root = back.widget.root
    const kinds = root._tag === "Stack" ? root.children.map((n) => n._tag) : []
    expect(kinds.filter((k) => k === "Chart")).toHaveLength(2)
    expect(kinds.filter((k) => k === "Gauge")).toHaveLength(2)
    const prompt = root._tag === "Stack" ? root.children.find((n) => n._tag === "Button" && n.label === "Ask") : undefined
    expect(prompt).toEqual({ _tag: "Button", label: "Ask", action: { _tag: "Prompt", text: "Why did the last build fail?" } })
  })
})

describe("foreign cards", () => {
  const card = {
    type: "AdaptiveCard",
    version: "1.5",
    fallbackText: "Expense report",
    body: [
      { type: "TextBlock", text: "Expense **report**", Size: "x", size: "Large", weight: "Bolder", wrap: true },
      { type: "TextBlock", text: "Hidden", isVisible: false },
      {
        type: "ColumnSet",
        columns: [
          { type: "Column", width: "auto", items: [{ type: "Image", url: "https://x/a.png", altText: "Avatar", size: "Small", style: "Person" }] },
          { type: "Column", width: "stretch", items: [{ type: "TextBlock", text: "Matt Hidinger", Color: "x", color: "Good" }, { type: "TextBlock", text: "Created", isSubtle: true, spacing: "None" }] }
        ]
      },
      { type: "FactSet", facts: [{ title: "Total", value: "$404.30" }, { title: "Trend", value: "12 (+3)" }] },
      { type: "Input.Text", id: "comment", placeholder: "Comment" },
      { type: "Media", sources: [], fallback: { type: "TextBlock", text: "Video unavailable" } },
      { type: "Table", columns: [], rows: [], fallback: "drop" },
      { type: "RichTextBlock", inlines: ["Plain ", { type: "TextRun", text: "run", weight: "Bolder" }] },
      { type: "ActionSet", actions: [{ type: "Action.ToggleVisibility", title: "More", targetElements: [] }] }
    ],
    actions: [
      { type: "Action.OpenUrl", title: "Open", url: "https://x" },
      { type: "Action.Submit", title: "Approve", data: { id: 1 } },
      { type: "Action.Execute", title: "Ask", verb: "omniwidget.prompt", data: { omniwidget: "prompt", text: "Summarize" } },
      { type: "Action.ShowCard", title: "Comment", card: { type: "AdaptiveCard", body: [] } }
    ]
  }

  test("maps known elements, takes fallbacks, drops the rest with warnings", () => {
    const { widget, warnings } = decoded(card)
    expect(widget.title).toBe("Expense report")
    expect(warnings).toEqual([
      "Dropped unsupported element Input.Text",
      "Dropped unsupported Action.ToggleVisibility",
      "Dropped unsupported Action.ShowCard"
    ])
    expect(json(widget).root).toEqual({
      _tag: "Stack",
      direction: "vertical",
      children: [
        {
          _tag: "Stack",
          direction: "vertical",
          children: [
            { _tag: "Text", text: "Expense **report**", style: "title" },
            {
              _tag: "Stack",
              direction: "horizontal",
              children: [
                { _tag: "Image", src: "https://x/a.png", alt: "Avatar" },
                {
                  _tag: "Stack",
                  direction: "vertical",
                  gap: 0,
                  children: [
                    { _tag: "Text", text: "Matt Hidinger", style: "body", tone: "success" },
                    { _tag: "Text", text: "Created", style: "body", tone: "muted" }
                  ]
                }
              ]
            },
            { _tag: "Stat", label: "Total", value: "$404.30" },
            { _tag: "Stat", label: "Trend", value: "12", delta: "+3" },
            { _tag: "Text", text: "Video unavailable", style: "body" },
            { _tag: "Text", text: "Plain run", style: "body" }
          ]
        },
        { _tag: "Button", label: "Open", action: { _tag: "OpenUrl", url: "https://x" } },
        { _tag: "Button", label: "Approve", action: { _tag: "Prompt", text: "Approve" } },
        { _tag: "Button", label: "Ask", action: { _tag: "Prompt", text: "Summarize" } }
      ]
    })
  })

  test("the adapter decodes JSON text and fails on non-cards", async () => {
    const w = await Effect.runPromise(AdaptiveCardsInput.decode(JSON.stringify(card)))
    expect(w.root._tag).toBe("Stack")
    const bad = await Effect.runPromise(Effect.result(AdaptiveCardsInput.decode({ type: "Foo" })))
    expect(bad._tag).toBe("Failure")
    const notJson = await Effect.runPromise(Effect.result(AdaptiveCardsInput.decode("{\"type\": ")))
    expect(notJson._tag).toBe("Failure")
  })
})

describe("streaming", () => {
  test("closeJson closes a cut-off text at its last complete value", () => {
    expect(closeJson("{\"a\": [1, 2, {\"b\": \"hel")).toEqual({ a: [1, 2, { b: "hel" }] })
    expect(closeJson("{\"a\": [1, 2, {\"b\": tr")).toEqual({ a: [1, 2, {}] })
    expect(closeJson("{\"a\"")).toEqual({})
    expect(closeJson("")).toBeUndefined()
  })

  test("every prefix of a card decodes to a valid widget (partial: true), and the last one is complete", async () => {
    const full = JSON.stringify(toCard(kitchenSink))
    let texts = 0
    for (let i = 1; i <= full.length; i += 11) {
      const w = await Effect.runPromise(AdaptiveCardsInput.decode(full.slice(0, i), { partial: true }))
      expect(() => Schema.decodeUnknownSync(Ir.Widget)(json(w))).not.toThrow()
      texts = JSON.stringify(json(w)).length
    }
    const done = await Effect.runPromise(AdaptiveCardsInput.decode(full, { partial: true }))
    expect(JSON.stringify(json(done)).length).toBeGreaterThanOrEqual(texts)
    expect(json(done).root).toEqual(json(decoded(full).widget).root)
  })
})
