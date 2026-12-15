import { expect, test } from "bun:test"
import { Clock, Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { CountdownWidget, daysUntil, order, progress, relevance, remaining, toInstant } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

const NOW = Date.parse("2026-12-15T15:13:00Z")
const TZ = "America/New_York"
const fixed = (ms: number): Clock.Clock => ({
  currentTimeMillisUnsafe: () => ms,
  currentTimeMillis: Effect.succeed(ms),
  currentTimeNanosUnsafe: () => BigInt(ms) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(ms) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => 0n,
  monotonicTimeNanos: Effect.succeed(0n),
  sleep: () => Effect.void
})
const nodes = (n: Ir.Node): ReadonlyArray<Ir.Node> =>
  n._tag === "Stack" ? [n, ...n.children.flatMap(nodes)] : n._tag === "Raster" ? [n, ...nodes(n.of)] : [n]

test("dates are wall-clock time in the widget's zone", () => {
  expect(new Date(toInstant("2027-03-14", TZ)).toISOString()).toBe("2027-03-14T05:00:00.000Z")
  expect(new Date(toInstant("2027-07-01T09:30", TZ)).toISOString()).toBe("2027-07-01T13:30:00.000Z")
  expect(toInstant("2027-07-01T09:30", "Asia/Tokyo")).toBe(Date.parse("2027-07-01T00:30:00Z"))
})

test("days, hours and the past", () => {
  const at = (date: string) => ({ name: "x", at: toInstant(date, TZ) })
  expect(daysUntil(NOW, toInstant("2026-12-18", TZ), TZ)).toBe(3)
  expect(remaining(NOW, at("2026-12-18"), TZ)).toEqual({ value: "3", unit: "days" })
  expect(remaining(NOW, at("2026-12-16T06:00"), TZ)).toEqual({ value: "19", unit: "hours" })
  expect(remaining(NOW, at("2026-12-15T23:00"), TZ)).toEqual({ value: "12", unit: "hours" })
  expect(remaining(NOW, at("2026-12-12"), TZ)).toEqual({ value: "3", unit: "days ago" })
  expect(remaining(NOW, at("2027-12-15"), TZ)).toEqual({ value: "365", unit: "days" })
})

test("progress runs from start to the date, clamped", () => {
  const e = { name: "x", start: NOW - 3 * 86_400_000, at: NOW + 1 * 86_400_000 }
  expect(progress(NOW, e)).toBeCloseTo(0.75)
  expect(progress(NOW, { name: "y", at: NOW + 1000 })).toBeUndefined()
  expect(progress(NOW, { ...e, start: NOW + 1000 })).toBe(0)
})

test("upcoming first, soonest first; past last", () => {
  const evs = [
    { name: "later", at: NOW + 5e9 },
    { name: "past", at: NOW - 5e9 },
    { name: "soon", at: NOW + 1e8 }
  ]
  expect(order(NOW, evs).map((e) => e.name)).toEqual(["soon", "later", "past"])
})

test("every size builds, and the plan button sends a prompt", async () => {
  for (const size of CountdownWidget.sizes) {
    const w = await runPromise(
      Source.build(CountdownWidget, size, { ...CountdownWidget.defaults, timeZone: TZ }).pipe(Effect.provideService(Clock.Clock, fixed(NOW)))
    )
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
    expect(nodes(w.root).some((n) => n._tag === "Range")).toBe(true)
    if (size !== "small") {
      const button = nodes(w.root).find((n) => n._tag === "Button")
      expect(button?._tag === "Button" && button.action._tag === "Prompt" && button.action.text).toContain("Help me plan what's left before Q4 board review")
    }
  }
})

test("event names are escaped, also inside the prompt", () => {
  const d = { ...CountdownWidget.sample!, events: [{ name: `"Launch" <v2> & party`, at: NOW + 5e9 }] }
  const w = Source.render(CountdownWidget, d, "medium")
  const json = JSON.stringify(Schema.encodeSync(Ir.Widget)(w))
  expect(json).toContain(`\\"Launch\\" <v2> & party`)
})

test("invalid settings are rejected", async () => {
  for (const settings of [
    { events: [], timeZone: "local" },
    { events: [{ name: "x", date: "2027-13-45" }], timeZone: "local" },
    { events: [{ name: "x", date: "next tuesday" }], timeZone: "local" },
    { events: [{ name: "x", date: "2027-01-01" }], timeZone: "Atlantis/Central" }
  ]) {
    const r = await runPromise(Effect.result(Source.build(CountdownWidget, "small", settings)))
    expect(r._tag).toBe("Failure")
  }
})

test("relevance rises as the next event nears, for Smart Stacks", () => {
  const HOUR = 3_600_000
  const at = (h: number) => relevance(NOW, { name: "x", at: NOW + h * HOUR })
  expect(at(2)).toBe(1)
  expect(at(-6)).toBe(1)
  expect(at(-13)).toBe(0)
  expect(at(36)).toBe(0.5)
  expect(at(7 * 24)).toBeLessThan(0.2)
  expect(at(30 * 24)).toBeLessThan(at(7 * 24))
  expect(relevance(NOW, undefined)).toBe(0)
  const widget = Source.render(CountdownWidget, CountdownWidget.sample!, "medium")
  expect(widget.relevance).toBe(relevance(NOW, CountdownWidget.sample!.events[0]))
  expect(widget.relevance).toBeGreaterThan(0.2)
})
