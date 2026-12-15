import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Adapters, Ir, type Source } from "@omniwidget/core"
import { loadCard, MAX_ITEMS, RaycastOutput, rangeFraction, type RaycastCard, toRaycast } from "../src/index.ts"
import { sunAt } from "./fixtures.ts"

const widget = (root: Ir.Node, extra: Partial<{ title: string; appearance: { background: string } }> = {}) =>
  new Ir.Widget({ id: "w", title: extra.title ?? "Test", size: "medium", root, ...(extra.appearance ? { appearance: extra.appearance } : {}) })
const col = (...children: Array<Ir.Node>): Ir.Node => ({ _tag: "Stack", direction: "vertical", children })
const row = (...children: Array<Ir.Node>): Ir.Node => ({ _tag: "Stack", direction: "horizontal", children })
const text = (t: string, style?: "display" | "title" | "headline" | "body" | "caption" | "mono", tone?: Ir.Tone): Ir.Node => ({
  _tag: "Text",
  text: t,
  ...(style ? { style } : {}),
  ...(tone ? { tone } : {})
})
const card = <T extends RaycastCard["template"]>(c: RaycastCard, template: T) => {
  expect(c.template).toBe(template)
  return c as Extract<RaycastCard, { template: T }>
}
/** Cards must be plain JSON: Raycast gets them through a React component, tests snapshot them. */
const roundTrips = (c: RaycastCard) => expect(JSON.parse(JSON.stringify(c))).toEqual(c)

describe("sun widget", () => {
  for (const size of ["small", "medium", "large"] as const) {
    test(`${size} maps to a stable card`, async () => {
      const c = toRaycast(await sunAt(size))
      roundTrips(c)
      expect(JSON.stringify(c, null, 2)).toMatchSnapshot()
    })
  }

  test("small and medium are stats; the day bar becomes a ring", async () => {
    const small = card(toRaycast(await sunAt("small")), "Stats")
    expect(small.items[0]).toMatchObject({ title: "Sunset", value: "4:42 PM" })
    expect(small.items[1]?.fraction).toBeGreaterThan(0)
    expect(small.items[1]?.tooltip).toBe("8h 57m of day")
    const medium = card(toRaycast(await sunAt("medium")), "Stats")
    expect(medium.items.map((i) => i.title)).toEqual(["Sunset · Toronto", "Daylight", "7:45 AM – 4:42 PM"])
  })

  test("large is a list in rows, headline first", async () => {
    const large = card(toRaycast(await sunAt("large")), "List")
    expect(large.layout).toBe("rows")
    expect(large.items[0]).toMatchObject({ title: "Sunset", accessories: [{ text: "4:42 PM" }] })
    expect(large.items.map((i) => i.title)).toContain("Tomorrow")
    expect(large.losses.some((l) => l.includes("Next 2 weeks"))).toBe(true)
  })
})

describe("each node kind", () => {
  test("Text only → Status: the most prominent line is the title", () => {
    const c = card(toRaycast(widget(col(text("All systems operational", "title"), text("API", "caption"), text("checked 9:41")))), "Status")
    expect(c.title).toBe("All systems operational")
    expect(c.subtitle).toBe("API · checked 9:41")
    roundTrips(c)
  })

  test("Stack: a muted label over a big value is a stat; a horizontal row of texts is one line", () => {
    const c = card(toRaycast(widget(col(text("Sunset", "body", "muted"), row(text("4:42", "display"), text("PM", "headline")), text("in 2 hrs", "body", "muted")))), "Stats")
    expect(c.items).toEqual([{ id: "sunset", title: "Sunset", value: "4:42 PM", tooltip: "in 2 hrs" }])
  })

  test("Stat → Stats item; delta goes to the tooltip, tone is reported lost", () => {
    const c = card(toRaycast(widget({ _tag: "Stat", label: "Open PRs", value: "12", delta: "+3", tone: "warning" })), "Stats")
    expect(c.items).toEqual([{ id: "open-prs", title: "Open PRs", value: "12", tooltip: "+3" }])
    expect(c.losses.some((l) => l.includes("tone"))).toBe(true)
  })

  test("Gauge → Gauges item with fraction and colour; bar variant drawn as ring", () => {
    const c = card(toRaycast(widget({ _tag: "Gauge", label: "Disk", value: 0.93, variant: "bar", tone: "danger" })), "Gauges")
    expect(c.variant).toBe("ring")
    expect(c.items).toEqual([{ id: "disk", title: "Disk", value: "93%", fraction: 0.93, color: "raycast-red" }])
    expect(c.losses).toContain(`bar gauge "Disk" drawn as a ring`)
  })

  test("Chart → Charts item; bar charts become lines; nearby stats become accessories", () => {
    const c = card(toRaycast(widget(col(
      { _tag: "Chart", kind: "bar", label: "Requests", points: [1, null, 3] },
      { _tag: "Stat", label: "now", value: "3 rps", tone: "success" }
    ))), "Charts")
    expect(c.items).toEqual([{
      id: "requests",
      title: "Requests",
      points: [1, null, 3],
      accessories: [{ text: { value: "3 rps", color: "raycast-green" }, tooltip: "now" }]
    }])
    expect(c.losses.some((l) => l.includes("drawn as a line"))).toBe(true)
  })

  test("List → List items with subtitle, accessory, icon and actions; Run is omitted", () => {
    const c = card(toRaycast(widget({
      _tag: "List",
      items: [
        { title: "PR 1", subtitle: "repo", accessory: "2h", icon: "🟢", action: { _tag: "OpenUrl", url: "https://example.com/1" } },
        { title: "Ask", action: { _tag: "Prompt", text: "Summarise PR 1" } },
        { title: "Deploy", action: { _tag: "Run", command: "make deploy" } },
        { title: "PR 1" }
      ]
    })), "List")
    expect(c.layout).toBe("tiles")
    expect(c.items).toEqual([
      {
        id: "pr-1",
        title: "PR 1",
        subtitle: "repo",
        accessories: [{ text: "2h" }],
        icon: "🟢",
        actions: [{ kind: "OpenInBrowser", title: "PR 1", url: "https://example.com/1" }]
      },
      { id: "ask", title: "Ask", actions: [{ kind: "CopyToClipboard", title: "Copy Prompt: Ask", content: "Summarise PR 1" }] },
      { id: "deploy", title: "Deploy" },
      { id: "pr-1-2", title: "PR 1" }
    ])
    expect(c.losses.some((l) => l.startsWith(`Run action "Deploy"`))).toBe(true)
  })

  test("Range → Gauges item: how far the marker is through the highlighted window", () => {
    const range: typeof Ir.Range.Type = {
      _tag: "Range",
      spans: [{ from: 0.2, to: 0.8, emphasis: "low" }, { from: 0.25, to: 0.75, emphasis: "high" }],
      marker: 0.5,
      labels: [{ at: 0.75, text: "6 PM" }, { at: 0.25, text: "6 AM" }]
    }
    const c = card(toRaycast(widget(range, { title: "Day" })), "Gauges")
    expect(c.items).toEqual([{ id: "day", title: "Day", value: "50%", fraction: 0.5, subtitle: "6 AM – 6 PM" }])
    expect(rangeFraction({ ...range, marker: 0.1 })).toBe(0)
    expect(rangeFraction({ ...range, marker: 0.9 })).toBe(1)
    const { marker: _, ...noMarker } = range
    expect(rangeFraction(noMarker)).toBeCloseTo(0.5)
  })

  test("Image, Html and Raster are dropped and reported", () => {
    const c = card(toRaycast(widget(col(
      { _tag: "Image", src: "a.png" },
      { _tag: "Html", html: "<svg/>" },
      { _tag: "Raster", of: { _tag: "Text", text: "x" } }
    ), { title: "Pics" })), "Status")
    expect(c.title).toBe("Pics")
    expect(c.losses).toEqual([
      "1 Image node dropped (no template can show Image)",
      "1 Html node dropped (no template can show Html)",
      "Raster nodes dropped (Raycast templates can't show snapshots)"
    ])
  })

  test("Badge → part of a Status, or a coloured accessory next to list text", () => {
    const s = card(toRaycast(widget(col({ _tag: "Badge", label: "Passing", tone: "success" }))), "Status")
    expect(s.title).toBe("Passing")
    const l = card(toRaycast(widget(col(
      row(text("main", "headline")),
      { _tag: "List", items: [{ title: "a" }] }
    ))), "List")
    expect(l.items.map((i) => i.title)).toEqual(["a"]) // "main" was read as the list's heading
    const g = card(toRaycast(widget(col(
      col(text("Build"), { _tag: "Badge", label: "red", tone: "danger" }),
      { _tag: "List", items: [{ title: "a" }] }
    ))), "List")
    expect(g.items[0]).toEqual({ id: "build", title: "Build", accessories: [{ text: { value: "red", color: "raycast-red" } }] })
  })

  test("Button → card actions: OpenUrl opens, Prompt copies, Run is omitted", () => {
    const c = toRaycast(widget(col(
      text("Status", "title"),
      { _tag: "Button", label: "Open", action: { _tag: "OpenUrl", url: "https://example.com" } },
      { _tag: "Button", label: "Ask", action: { _tag: "Prompt", text: "What's up?" } },
      { _tag: "Button", label: "Kill", action: { _tag: "Run", command: "kill -9 1" } }
    )))
    expect(c.actions).toEqual([
      { kind: "OpenInBrowser", title: "Open", url: "https://example.com" },
      { kind: "CopyToClipboard", title: "Copy Prompt: Ask", content: "What's up?" }
    ])
    expect(c.losses).toContain(`Run action "Kill" omitted (widgets don't run shell commands)`)
  })

  test(`more than ${MAX_ITEMS} items are cut to Raycast's limit`, () => {
    const c = card(toRaycast(widget({ _tag: "List", items: Array.from({ length: 15 }, (_, i) => ({ title: `#${i}` })) })), "List")
    expect(c.items).toHaveLength(MAX_ITEMS)
    expect(c.layout).toBe("rows")
    expect(c.losses).toContain("3 item(s) past Raycast's limit of 12 dropped")
  })

  test("appearance is reported lost; stale marks readings", () => {
    const c = card(toRaycast(widget({ _tag: "Stat", label: "a", value: "1" }, { appearance: { background: "#000" } }), { stale: true, staleNote: "old" }), "Stats")
    expect(c.items[0]).toMatchObject({ isStale: true, tooltip: "old" })
    expect(c.losses[0]).toContain("appearance")
  })
})

test("RaycastOutput is an OutputAdapter that maps", async () => {
  const w = await sunAt("medium")
  expect(await Effect.runPromise(RaycastOutput.render(w))).toEqual(toRaycast(w))
  expect(RaycastOutput.capabilities.nodes.has("Raster")).toBe(false)
})

describe("loadCard", () => {
  const source = (load: Effect.Effect<{ n: number }, Adapters.AdapterError>, sample?: { n: number }): Source.WidgetSource<{}, { n: number }> => ({
    id: "count",
    title: "Count",
    sizes: ["medium"],
    config: Schema.Struct({}),
    defaults: {},
    load: () => load,
    view: (d) => `<dl><dt>Count</dt><dd>${d.n}</dd></dl>`,
    ...(sample ? { sample } : {})
  })
  const fail = Effect.fail(new Adapters.AdapterError({ adapter: "count", message: "offline" }))

  test("live data", async () => {
    const r = await loadCard(source(Effect.succeed({ n: 4 })), "medium")
    expect(r.from).toBe("live")
    expect(card(r.card, "Stats").items).toEqual([{ id: "count", title: "Count", value: "4" }])
  })

  test("falls back to sample data, marked stale", async () => {
    const r = await loadCard(source(fail, { n: 7 }), "medium")
    expect(r.from).toBe("sample")
    expect(card(r.card, "Stats").items[0]).toMatchObject({ value: "7", isStale: true })
    expect(r.error).toContain("offline")
  })

  test("without sample data, says what went wrong", async () => {
    const r = await loadCard(source(fail), "medium")
    expect(card(r.card, "Status").title).toBe("Count couldn't load")
  })
})

describe("widget-local state", () => {
  test("the card shows the current page; state buttons are callback actions, minus no-ops", async () => {
    const { HtmlDialect } = await import("@omniwidget/core")
    const w = HtmlDialect.parse(`<ow-widget title="Days"><ow-state name="page" value="0"></ow-state>
      <div data-direction="horizontal"><h3>Days</h3><button data-set="page-1">‹</button><button data-set="page+1">›</button></div>
      <ul data-page="page" data-page-size="2"><li>a</li><li>b</li><li>c</li></ul></ow-widget>`)
    const first = card(toRaycast(w), "List")
    expect(first.items.map((i) => i.title)).toEqual(["a", "b"])
    expect(first.actions).toEqual([{ kind: "SetState", title: "Next page", set: { _tag: "SetState", name: "page", op: "inc" } }])
    const second = card(toRaycast(w, { state: { page: 1 } }), "List")
    expect(second.items.map((i) => i.title)).toEqual(["c"])
    expect(second.actions.map((a) => a.title)).toEqual(["Previous page"])
    roundTrips(second)
  })
})

describe("vectors and richer charts", () => {
  const icon: Ir.Node = { _tag: "Vector", viewBox: [0, 0, 24, 24], label: "Sunny", items: [{ _tag: "Path", d: "M 0 0 L 24 24", stroke: { _tag: "Tone", tone: "default" } }] }

  test("a vector is dropped and reported with its label", () => {
    const c = toRaycast(widget(col(text("Lisbon", "caption", "muted"), text("14°", "display"), icon)))
    expect(c.losses).toContain(`vector graphic "Sunny" dropped (Raycast templates can't draw vector graphics)`)
    expect(c.losses.some((l) => l.includes("Vector node"))).toBe(false)
  })

  test("every series becomes a chart; area, labels and threshold are reported", () => {
    const c = card(toRaycast(widget(col({
      _tag: "Chart",
      kind: "area",
      label: "Visitors",
      name: "This week",
      points: [1, 2, 3],
      series: [{ name: "Last week", points: [2, 2, 1] }],
      xLabels: ["M", "T", "W"],
      threshold: { value: 2 }
    }))), "Charts")
    expect(c.items.map((i) => [i.title, i.points])).toEqual([["Visitors · This week", [1, 2, 3]], ["Visitors · Last week", [2, 2, 1]]])
    expect(c.losses).toContain(`area chart "Visitors" drawn as a line (Raycast charts are line charts)`)
    expect(c.losses.some((l) => l.includes("threshold"))).toBe(true)
  })
})
