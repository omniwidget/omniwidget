import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { sunDay } from "../src/solar.ts"
import { SunWidget } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

const toronto = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Toronto", hour: "numeric", minute: "2-digit" }).format(ms)

test("Toronto on 2026-12-15 matches the reference widget (7:45 AM – 4:42 PM)", () => {
  const day = sunDay(Date.parse("2026-12-15T15:13:00Z"), 43.6532, -79.3832)
  expect(toronto(day.sunrise!)).toBe("7:45 AM")
  expect(toronto(day.sunset!)).toBe("4:42 PM")
  expect(day.dawn!).toBeLessThan(day.sunrise!)
  expect(day.dusk!).toBeGreaterThan(day.sunset!)
})

test("polar night has no sunrise", () => {
  const day = sunDay(Date.parse("2026-12-21T12:00:00Z"), 78.22, 15.65)
  expect(day.sunrise).toBeUndefined()
})

test("every size builds into a valid widget", async () => {
  for (const size of SunWidget.sizes) {
    const w = await runPromise(Source.build(SunWidget, size))
    expect(w.size).toBe(size)
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
  }
})

test("invalid settings are rejected", async () => {
  const r = await runPromise(Effect.result(Source.build(SunWidget, "small", { place: "x" })))
  expect(r._tag).toBe("Failure")
})
