import { expect, test } from "bun:test"
import { Schema } from "effect"
import { parse, parseCondition, parseSet } from "../src/HtmlDialect.ts"
import { type Condition, type SetState, StateVar, Widget } from "../src/Ir.ts"
import * as State from "../src/State.ts"
// The cases WidgetState in Swift checks too (apps/swift-render/Tests).
import cases from "./fixtures/state/cases.json" with { type: "json" }

const SOURCE = `<ow-widget title="Days" size="large">
  <ow-state name="page" value="0"></ow-state>
  <ow-state name="tab" options="day, week" value="week"></ow-state>
  <ow-state name="open" value="false"></ow-state>
  <div data-direction="horizontal"><h3>Days</h3><button data-set="page-1">‹</button><button data-set="page+1">›</button></div>
  <ul data-page="page" data-page-size="3"><li>1</li><li>2</li><li>3</li><li>4</li><li>5</li><li>6</li><li>7</li></ul>
  <p data-show-if="tab == 'day'">Today</p>
  <section data-show-if="tab=='week'"><p>This</p><p>week</p></section>
  <button data-set="tab=day">Day</button>
  <button data-set="!open">More</button>
  <small data-show-if="open">Details</small>
</ow-widget>`

const roundTrip = (w: Widget) => Schema.decodeUnknownSync(Widget)(JSON.parse(JSON.stringify(Schema.encodeSync(Widget)(w))))

test("data-set and data-show-if syntax", () => {
  expect(parseSet("page+1")).toEqual({ _tag: "SetState", name: "page", op: "inc" })
  expect(parseSet("page - 1")).toEqual({ _tag: "SetState", name: "page", op: "dec" })
  expect(parseSet("page++")).toEqual({ _tag: "SetState", name: "page", op: "inc" })
  expect(parseSet("!open")).toEqual({ _tag: "SetState", name: "open", op: "toggle" })
  expect(parseSet("tab='week'")).toEqual({ _tag: "SetState", name: "tab", op: "set", value: "week" })
  expect(parseSet("tab=week")).toEqual({ _tag: "SetState", name: "tab", op: "set", value: "week" })
  expect(parseSet("page=2")).toEqual({ _tag: "SetState", name: "page", op: "set", value: 2 })
  expect(parseSet("1page+1")).toBeUndefined()
  expect(parseCondition("tab == 'day'")).toEqual({ name: "tab", equals: "day" })
  expect(parseCondition("page===0")).toEqual({ name: "page", equals: 0 })
  expect(parseCondition("open")).toEqual({ name: "open", equals: true })
  expect(parseCondition("!open")).toEqual({ name: "open", equals: false })
  expect(parseCondition("a > 1")).toBeUndefined()
})

test("the dialect declares state; a paging variable gets its max from the list", () => {
  const w = roundTrip(parse(SOURCE))
  expect(w.state).toEqual([
    { name: "page", type: "number", default: 0, min: 0, max: 2 },
    { name: "tab", type: "string", default: "week", options: ["day", "week"] },
    { name: "open", type: "boolean", default: false }
  ])
  const json = JSON.stringify(w.root)
  expect(json).toContain(`"page":{"name":"page","size":3}`)
  expect(json).toContain(`"when":{"name":"tab","equals":"day"}`)
})

test("resolve draws one state as a plain widget", () => {
  const w = parse(SOURCE)
  const texts = (x: Widget) => JSON.stringify(x.root).match(/"(text|title|label)":"[^"]*"/g)
  const first = State.resolve(w)
  expect(first.state).toBeUndefined()
  expect(State.usesState(first)).toBe(false)
  expect(texts(first)).toEqual([`"text":"Days"`, `"title":"1"`, `"title":"2"`, `"title":"3"`, `"text":"This"`, `"text":"week"`])
  const later = State.resolve(w, { page: 2, tab: "day", open: true }, { actions: "keep" })
  expect(texts(later)).toEqual([
    `"text":"Days"`, `"label":"‹"`, `"label":"›"`, `"title":"7"`, `"text":"Today"`, `"label":"Day"`, `"label":"More"`, `"text":"Details"`
  ])
  expect(() => roundTrip(later)).not.toThrow()
})

test("apply clamps, toggles, and ignores what isn't valid", () => {
  const vars = parse(SOURCE).state
  const v0 = State.defaults(vars)
  expect(v0).toEqual({ page: 0, tab: "week", open: false })
  const dec = { _tag: "SetState", name: "page", op: "dec" } as const
  const inc = { _tag: "SetState", name: "page", op: "inc" } as const
  expect(State.apply(vars, v0, dec).page).toBe(0)
  expect(State.isNoop(vars, v0, dec)).toBe(true)
  expect(State.apply(vars, State.apply(vars, State.apply(vars, v0, inc), inc), inc).page).toBe(2)
  expect(State.apply(vars, v0, { _tag: "SetState", name: "open", op: "toggle" }).open).toBe(true)
  expect(State.apply(vars, v0, { _tag: "SetState", name: "tab", op: "set", value: "month" })).toEqual(v0)
  expect(State.apply(vars, v0, { _tag: "SetState", name: "nope", op: "inc" })).toEqual(v0)
  expect(State.isNoop(vars, v0, { _tag: "SetState", name: "tab", op: "set", value: "week" })).toBe(true)
  // A list that got shorter on refresh: the page is clamped.
  expect(State.normalize(vars, { page: 9, tab: 3 as never })).toEqual({ page: 2, tab: "week", open: false })
})

test("the IR rejects state it can't render everywhere", () => {
  const bad = (state: unknown) => () =>
    Schema.decodeUnknownSync(Widget)({ id: "x", title: "", size: "small", state, root: { _tag: "Text", text: "" } })
  expect(bad([{ name: "p", type: "number", default: 0, min: 0, max: 1000 }])).toThrow()
  expect(bad([{ name: "p", type: "number", default: 5, min: 0, max: 3 }])).toThrow()
  expect(bad([{ name: "t", type: "string", default: "x", options: ["a"] }])).toThrow()
  expect(bad([{ name: "a", type: "boolean", default: true }, { name: "a", type: "boolean", default: false }])).toThrow()
  expect(bad([{ name: "a", type: "boolean", default: true }])).not.toThrow()
})

test("every streaming prefix of a stateful widget is valid", () => {
  for (let i = 1; i <= SOURCE.length; i += 3) {
    const w = parse(SOURCE.slice(0, i))
    expect(() => roundTrip(w)).not.toThrow()
    expect(() => roundTrip(State.resolve(w))).not.toThrow()
  }
})

test("templates pass state through; a paged data-each list sizes its pages from the data", async () => {
  const { renderTemplate } = await import("../src/Template.ts")
  const html = renderTemplate(
    `<ow-widget><ow-state name="p" value="0"></ow-state><ul data-page="p" data-page-size="2"><li data-each="xs">{{this}}</li></ul></ow-widget>`,
    { xs: [1, 2, 3, 4, 5] }
  )
  expect(parse(html).state).toEqual([{ name: "p", type: "number", default: 0, min: 0, max: 2 }])
})


test("shared state cases (same file as the Swift tests)", () => {
  const vars = Schema.decodeUnknownSync(Schema.Array(StateVar))(cases.vars)
  for (const c of cases.normalize) expect(State.normalize(vars, c.values as State.Values)).toEqual(c.expect)
  for (const c of cases.apply) {
    const action = { _tag: "SetState", ...c.action } as SetState
    expect(State.apply(vars, c.values as State.Values, action)).toEqual(c.expect)
    expect(`${JSON.stringify(c.values)} ${JSON.stringify(c.action)} noop: ${State.isNoop(vars, c.values as State.Values, action)}`)
      .toBe(`${JSON.stringify(c.values)} ${JSON.stringify(c.action)} noop: ${c.noop}`)
  }
  for (const c of cases.holds) expect(State.holds(vars, c.values as State.Values, c.when as Condition)).toBe(c.expect)
  for (const c of cases.pages) {
    const widget = new Widget({
      id: "w", title: "", size: "small", state: vars,
      root: { _tag: "List", page: c.page, items: Array.from({ length: c.count }, (_, i) => ({ title: String(i) })) }
    })
    const root = State.resolve(widget, c.values as State.Values).root
    expect(root._tag === "List" ? root.items.map((i) => Number(i.title)) : undefined).toEqual(c.expect)
  }
})
