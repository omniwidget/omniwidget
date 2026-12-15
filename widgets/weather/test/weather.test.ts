import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { condition, Forecast, forecastUrl, fromForecast, palette, WeatherWidget } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

const settings = { place: "Testville", latitude: 38.72339, longitude: -9.13919, units: "celsius" as const }
const T0 = Date.parse("2026-12-15T14:00:00Z") / 1000
const forecast: typeof Forecast.Type = {
  timezone: "Europe/Lisbon",
  current: { time: T0 + 2700, temperature_2m: 14.2, apparent_temperature: 12.9, weather_code: 61, is_day: 1, wind_speed_10m: 18, relative_humidity_2m: 72 },
  hourly: {
    time: Array.from({ length: 30 }, (_, i) => T0 - 3600 + i * 3600),
    temperature_2m: Array.from({ length: 30 }, (_, i) => (i === 5 ? null : 10 + i / 10)),
    precipitation_probability: Array.from({ length: 30 }, (_, i) => (i === 4 ? null : i)),
    weather_code: Array.from({ length: 30 }, () => 3)
  },
  daily: { temperature_2m_max: [15.1, 16], temperature_2m_min: [9.5, 8], precipitation_probability_max: [70, 10] }
}

test("the request rounds coordinates and asks for the chosen units", () => {
  const url = new URL(forecastUrl({ ...settings, units: "fahrenheit" }))
  expect(url.host).toBe("api.open-meteo.com")
  expect(url.searchParams.get("latitude")).toBe("38.72")
  expect(url.searchParams.get("longitude")).toBe("-9.14")
  expect(url.searchParams.get("temperature_unit")).toBe("fahrenheit")
  expect(url.searchParams.get("wind_speed_unit")).toBe("mph")
})

test("hourly starts at the current hour and skips missing temperatures", () => {
  const d = fromForecast(settings, forecast)
  expect(d.hourly[0]!.at).toBe(T0 * 1000)
  expect(d.hourly.some((h) => Number.isNaN(h.temp))).toBe(false)
  expect(d.hourly.length).toBe(24)
  expect(d.hourly.find((h) => h.at === (T0 + 3 * 3600) * 1000)?.precip).toBe(0)
  expect(d.today).toEqual({ high: 15.1, low: 9.5, precip: 70 })
  expect(d.current.isDay).toBe(true)
})

test("WMO codes and the sky palette", () => {
  expect(condition(0).label).toBe("Clear")
  expect(condition(63).kind).toBe("rain")
  expect(condition(75).label).toBe("Heavy snow")
  expect(condition(99).kind).toBe("storm")
  const d = fromForecast(settings, forecast)
  expect(palette(d).background).toBe("#4B5A6E")
  expect(palette({ ...d, current: { ...d.current, isDay: false } }).background).toBe("#1C2541")
})

test("decodes the response shape and rejects a broken one", () => {
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Forecast))
  expect(decode(JSON.stringify(forecast)).timezone).toBe("Europe/Lisbon")
  expect(() => decode(JSON.stringify({ ...forecast, current: { time: "soon" } }))).toThrow()
})

test("every size renders to a valid widget with a vector condition icon; medium and large chart the temperature", () => {
  for (const size of WeatherWidget.sizes) {
    const w = Source.render(WeatherWidget, WeatherWidget.sample!, size)
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
    const json = JSON.stringify(w.root)
    expect(json).toContain(`"_tag":"Vector"`)
    expect(json).not.toContain(`"_tag":"Html"`)
    if (size !== "small") expect(json).toContain(`"kind":"area"`)
    if (size === "large") expect(json).toContain(`"kind":"bar"`)
  }
  expect(Source.render(WeatherWidget, { ...WeatherWidget.sample!, place: "<x>" }, "small").root).toBeDefined()
})

test("every condition icon is a native vector, day and night", () => {
  for (const code of [0, 2, 3, 45, 51, 61, 71, 95]) {
    for (const isDay of [true, false]) {
      const s = WeatherWidget.sample!
      const json = JSON.stringify(Source.render(WeatherWidget, { ...s, current: { ...s.current, code, isDay } }, "small").root)
      expect(json).toContain(`"_tag":"Vector"`)
      expect(json).toContain(`"label":"${condition(code).label}"`)
    }
  }
})

test("invalid settings are rejected", async () => {
  for (const s of [{ ...settings, units: "kelvin" }, { ...settings, latitude: 120 }, { ...settings, place: "" }]) {
    const r = await runPromise(Effect.result(Source.build(WeatherWidget, "small", s)))
    expect(r._tag).toBe("Failure")
  }
})

test.skipIf(!process.env.OW_LIVE)("live loader (OW_LIVE=1)", async () => {
  const d = await runPromise(WeatherWidget.load(WeatherWidget.defaults))
  expect(d.hourly.length).toBeGreaterThan(12)
})
