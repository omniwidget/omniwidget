/**
 * Widget-local state in cards: pre-rendered branches switched by
 * Action.ToggleVisibility (default), Action.Execute verbs, or static.
 */
import { describe, expect, test } from "bun:test"
import { Adapters, HtmlDialect, Source } from "@omniwidget/core"
import { SunWidget } from "@omniwidget/widget-sun"
import { read, STATE_VERB, toCard } from "../src/index.ts"
import type { Element } from "../src/Card.ts"
import { sunAt, validate } from "./helpers.ts"

const elements = (value: unknown): Array<Element> => {
  if (Array.isArray(value)) return value.flatMap(elements)
  if (typeof value !== "object" || value === null) return []
  const own = "type" in value && typeof value.type === "string" ? [value as Element] : []
  return [...own, ...Object.values(value).flatMap(elements)]
}

/** What a host does for Action.ToggleVisibility: set `isVisible` on each target. */
const press = (card: unknown, title: string): unknown => {
  const action = elements(card).find((e) =>
    e.type === "Action.ToggleVisibility" && e.title === title && visibleAction(card, e)
  )
  if (!action) throw new Error(`no visible enabled action ${title}`)
  const targets = new Map((action.targetElements as Array<{ elementId: string; isVisible: boolean }>).map((t) => [t.elementId, t.isVisible]))
  const walk = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(walk)
      : typeof v === "object" && v !== null
      ? (() => {
        const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) as Record<string, unknown>
        const id = o.id as string | undefined
        if (id && targets.has(id)) {
          if (targets.get(id)) delete o.isVisible
          else o.isVisible = false
        }
        return o
      })()
      : v
  return walk(card)
}
/** Whether an action sits in no hidden container and is enabled. */
const visibleAction = (card: unknown, action: Element): boolean => {
  const path = (v: unknown, trail: Array<Record<string, unknown>>): Array<Record<string, unknown>> | undefined => {
    if (v === action) return trail
    if (Array.isArray(v)) {
      for (const x of v) {
        const p = path(x, trail)
        if (p) return p
      }
    } else if (typeof v === "object" && v !== null) {
      for (const x of Object.values(v)) {
        const p = path(x, [...trail, v as Record<string, unknown>])
        if (p) return p
      }
    }
    return undefined
  }
  return action.isEnabled !== false && (path(card, []) ?? []).every((o) => o.isVisible !== false)
}

const decoded = (card: unknown) => {
  const r = read(card)
  if (r instanceof Adapters.AdapterError) throw r
  return r
}

const listTitles = (card: unknown) => {
  const root = decoded(card).widget.root
  const find = (n: typeof root): ReadonlyArray<string> =>
    n._tag === "List" ? n.items.map((i) => i.title) : n._tag === "Stack" ? n.children.flatMap(find) : []
  return find(root)
}

const SOURCE = `<ow-widget title="Tabs" size="large">
  <ow-state name="page" value="0"></ow-state>
  <ow-state name="tab" options="day,week" value="day"></ow-state>
  <div data-direction="horizontal"><h3>Items</h3><button data-set="page-1">Prev</button><button data-set="page+1">Next</button></div>
  <ul data-page="page" data-page-size="2"><li>a</li><li>b</li><li>c</li><li>d</li><li>e</li></ul>
  <div data-direction="horizontal"><button data-set="tab=day">Day</button><button data-set="tab=week">Week</button></div>
  <p data-show-if="tab == 'day'">Day view</p>
  <p data-show-if="tab == 'week'">Week view</p>
</ow-widget>`

describe("toggle (default)", () => {
  const card = toCard(HtmlDialect.parse(SOURCE))

  test("is valid against the 1.5 schema", async () => {
    expect(await validate(card)).toEqual([])
  })

  test("pressing buttons pages the list and switches tabs, with no round trip", () => {
    expect(listTitles(card)).toEqual(["a", "b"])
    const texts = (c: unknown) => elements(c).filter((e) => e.type === "TextBlock").map((e) => e.text)
    expect(visibleAction(card, elements(card).find((e) => e.title === "Prev")!)).toBe(false)
    const p2 = press(card, "Next")
    expect(listTitles(p2)).toEqual(["c", "d"])
    const p3 = press(p2, "Next")
    expect(listTitles(p3)).toEqual(["e"])
    expect(listTitles(press(p3, "Prev"))).toEqual(["c", "d"])
    expect(decoded(card).widget.root).toBeDefined()
    const week = press(card, "Week")
    const shown = JSON.stringify(decoded(week).widget.root)
    expect(shown).toContain("Week view")
    expect(shown).not.toContain("Day view")
    expect(texts(card)).toContain("Week view") // every branch is in the card
  })

  test("the sun widget's large card holds every page of the next two weeks", async () => {
    const w = Source.render(SunWidget, sunAt("2026-12-15T15:13:00Z"), "large")
    const c = toCard(w)
    expect(await validate(c)).toEqual([])
    expect(listTitles(c)).toHaveLength(4)
    expect(listTitles(press(press(press(c, "›"), "›"), "›"))).toHaveLength(2)
  })
})

describe("execute and static", () => {
  const w = HtmlDialect.parse(SOURCE)

  test("execute: one state drawn, buttons are Action.Execute verbs the host applies", async () => {
    const card = toCard(w, { state: "execute", values: { page: 1 } })
    expect(await validate(card)).toEqual([])
    expect(listTitles(card)).toEqual(["c", "d"])
    const next = elements(card).find((e) => e.title === "Next")!
    expect(next).toEqual({
      type: "Action.Execute",
      title: "Next",
      verb: STATE_VERB,
      data: { omniwidget: "setState", name: "page", op: "inc" }
    })
    const day = elements(card).find((e) => e.title === "Day")!
    expect(day.isEnabled).toBe(false) // already showing
    expect(JSON.stringify(card)).not.toContain("Week view")
  })

  test("static: the defaults, without state buttons", () => {
    const card = toCard(w, { state: "static" })
    expect(listTitles(card)).toEqual(["a", "b"])
    expect(elements(card).some((e) => e.type.startsWith("Action."))).toBe(false)
  })
})
