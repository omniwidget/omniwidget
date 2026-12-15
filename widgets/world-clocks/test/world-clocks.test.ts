import { expect, test } from "bun:test"
import { Clock, Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { cityTime, dayLabel, hoursLabel, offsetLabel, utcOffsetMinutes, WorldClocksWidget } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

const NOW = Date.parse("2026-12-15T15:13:00Z")
const fixed = (ms: number): Clock.Clock => ({
  currentTimeMillisUnsafe: () => ms,
  currentTimeMillis: Effect.succeed(ms),
  currentTimeNanosUnsafe: () => BigInt(ms) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(ms) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => 0n,
  monotonicTimeNanos: Effect.succeed(0n),
  sleep: () => Effect.void
})

test("UTC offsets, including half hours", () => {
  expect(utcOffsetMinutes(NOW, "Asia/Tokyo")).toBe(540)
  expect(utcOffsetMinutes(NOW, "America/New_York")).toBe(-300)
  expect(utcOffsetMinutes(NOW, "Asia/Kolkata")).toBe(330)
})

test("labels", () => {
  expect(hoursLabel(0)).toBe("")
  expect(hoursLabel(-180)).toBe("−3h")
  expect(hoursLabel(630)).toBe("+10:30")
  expect(dayLabel(1)).toBe("Tomorrow")
  expect(dayLabel(-1)).toBe("Yesterday")
  expect(dayLabel(0)).toBe("Today")
})

test("Tokyo is tomorrow and at night when it's morning in New York", () => {
  const tokyo = cityTime(NOW, "America/New_York", { name: "Tokyo", timeZone: "Asia/Tokyo", latitude: 35.68, longitude: 139.69 })
  expect(tokyo.dayOffset).toBe(1)
  expect(tokyo.offsetMinutes).toBe(14 * 60)
  expect(tokyo.isDay).toBe(false)
  expect(offsetLabel(tokyo)).toBe("Tomorrow, +14h")
  const london = cityTime(NOW, "America/New_York", { name: "London", timeZone: "Europe/London", latitude: 51.51, longitude: -0.13 })
  expect(london.isDay).toBe(true)
  expect(london.dayTo).toBeLessThan(0.7) // London sunset before 4 PM in December
})

test("without coordinates, day is 6 AM to 6 PM", () => {
  const c = cityTime(NOW, "UTC", { name: "Somewhere", timeZone: "UTC" })
  expect([c.dayFrom, c.dayTo, c.isDay]).toEqual([0.25, 0.75, true])
})

test("every size builds into a valid widget", async () => {
  for (const size of WorldClocksWidget.sizes) {
    const w = await runPromise(Source.build(WorldClocksWidget, size).pipe(Effect.provideService(Clock.Clock, fixed(NOW))))
    expect(w.size).toBe(size)
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
  }
})

test("city names are escaped", () => {
  const d = { ...WorldClocksWidget.sample!, cities: [{ ...WorldClocksWidget.sample!.cities[0]!, name: "<b>Évry & co</b>" }] }
  const html = WorldClocksWidget.view(d, "large")
  expect(html).toContain("&lt;b&gt;Évry &amp; co&lt;/b&gt;")
  expect(JSON.stringify(Source.render(WorldClocksWidget, d, "large"))).toContain("<b>Évry & co</b>")
})

test("invalid settings are rejected", async () => {
  const bad = [
    { ...WorldClocksWidget.defaults, cities: [WorldClocksWidget.defaults.cities[0]] },
    { ...WorldClocksWidget.defaults, homeTimeZone: "Mars/Olympus" },
    { ...WorldClocksWidget.defaults, cities: [{ name: "X", timeZone: "Nowhere/Here" }, { name: "Y", timeZone: "UTC" }] }
  ]
  for (const settings of bad) {
    const r = await runPromise(Effect.result(Source.build(WorldClocksWidget, "small", settings)))
    expect(r._tag).toBe("Failure")
  }
})
