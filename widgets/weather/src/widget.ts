/**
 * Weather — current conditions, today's high and low, the temperature over
 * the next hours and the chance of rain, from Open-Meteo (free, no API key).
 * Uses Effect's HttpClient with fetch, so the loader also runs in a browser.
 */
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Adapters, type Ir, type Source } from "@omniwidget/core"

export const Settings = Schema.Struct({
  place: Schema.NonEmptyString,
  latitude: Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 })),
  longitude: Schema.Finite.check(Schema.isBetween({ minimum: -180, maximum: 180 })),
  units: Schema.Literals(["celsius", "fahrenheit"])
})
export type Settings = typeof Settings.Type

export interface Hour {
  readonly at: number
  readonly temp: number
  /** Chance of precipitation, 0–100. */
  readonly precip: number
  readonly code: number
}

export interface WeatherData {
  readonly place: string
  readonly units: "celsius" | "fahrenheit"
  readonly timeZone: string
  readonly current: {
    readonly temp: number
    readonly feelsLike: number
    readonly code: number
    readonly isDay: boolean
    readonly wind: number
    readonly humidity: number
  }
  readonly today: { readonly high: number; readonly low: number; readonly precip: number }
  /** From the current hour on, at least 24 entries when the API has them. */
  readonly hourly: ReadonlyArray<Hour>
}

const Nums = Schema.Array(Schema.NullOr(Schema.Finite))
/** The subset of Open-Meteo's /v1/forecast response the widget reads. */
export const Forecast = Schema.Struct({
  timezone: Schema.String,
  current: Schema.Struct({
    time: Schema.Finite,
    temperature_2m: Schema.Finite,
    apparent_temperature: Schema.Finite,
    weather_code: Schema.Finite,
    is_day: Schema.Finite,
    wind_speed_10m: Schema.Finite,
    relative_humidity_2m: Schema.Finite
  }),
  hourly: Schema.Struct({
    time: Schema.Array(Schema.Finite),
    temperature_2m: Nums,
    precipitation_probability: Nums,
    weather_code: Nums
  }),
  daily: Schema.Struct({
    temperature_2m_max: Nums,
    temperature_2m_min: Nums,
    precipitation_probability_max: Nums
  })
})
export type Forecast = typeof Forecast.Type

export const forecastUrl = (s: Settings) => {
  // Two decimals is about 1 km: plenty for weather, and less precise to share.
  const round = (v: number) => (Math.round(v * 100) / 100).toString()
  const params = new URLSearchParams({
    latitude: round(s.latitude),
    longitude: round(s.longitude),
    current: "temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m",
    hourly: "temperature_2m,precipitation_probability,weather_code",
    daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "2",
    timeformat: "unixtime",
    temperature_unit: s.units,
    wind_speed_unit: s.units === "fahrenheit" ? "mph" : "kmh"
  })
  return `https://api.open-meteo.com/v1/forecast?${params}`
}

/** Open-Meteo's response → what the views need. */
export const fromForecast = (s: Settings, f: Forecast): WeatherData => {
  const nowSec = f.current.time
  const hours: Array<Hour> = []
  f.hourly.time.forEach((t, i) => {
    // Keep the hour that contains "now" and everything after it.
    if (t + 3600 <= nowSec) return
    const temp = f.hourly.temperature_2m[i]
    if (temp === null || temp === undefined) return
    hours.push({ at: t * 1000, temp, precip: f.hourly.precipitation_probability[i] ?? 0, code: f.hourly.weather_code[i] ?? 0 })
  })
  return {
    place: s.place,
    units: s.units,
    timeZone: f.timezone,
    current: {
      temp: f.current.temperature_2m,
      feelsLike: f.current.apparent_temperature,
      code: f.current.weather_code,
      isDay: f.current.is_day === 1,
      wind: f.current.wind_speed_10m,
      humidity: f.current.relative_humidity_2m
    },
    today: {
      high: f.daily.temperature_2m_max[0] ?? f.current.temperature_2m,
      low: f.daily.temperature_2m_min[0] ?? f.current.temperature_2m,
      precip: f.daily.precipitation_probability_max[0] ?? 0
    },
    hourly: hours.slice(0, 24)
  }
}

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
  const forecast = yield* HttpClientRequest.get(forecastUrl(settings)).pipe(
    HttpClientRequest.acceptJson,
    client.execute,
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Forecast)),
    Effect.timeout("15 seconds"),
    Effect.mapError((cause) => new Adapters.AdapterError({ adapter: "weather", message: "Could not load the forecast from Open-Meteo", cause }))
  )
  return fromForecast(settings, forecast)
})

// ── views ──────────────────────────────────────────────────────────────────

type Kind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm"

/** WMO weather interpretation codes, as Open-Meteo returns them. */
export const condition = (code: number): { readonly label: string; readonly kind: Kind } => {
  if (code === 0) return { label: "Clear", kind: "clear" }
  if (code === 1) return { label: "Mostly clear", kind: "clear" }
  if (code === 2) return { label: "Partly cloudy", kind: "partly" }
  if (code === 3) return { label: "Overcast", kind: "cloudy" }
  if (code === 45 || code === 48) return { label: "Fog", kind: "fog" }
  if (code >= 51 && code <= 57) return { label: code >= 56 ? "Freezing drizzle" : "Drizzle", kind: "drizzle" }
  if (code >= 61 && code <= 67) return { label: code >= 66 ? "Freezing rain" : code === 65 ? "Heavy rain" : "Rain", kind: "rain" }
  if (code >= 71 && code <= 77) return { label: code === 77 ? "Snow grains" : code === 75 ? "Heavy snow" : "Snow", kind: "snow" }
  if (code >= 80 && code <= 82) return { label: code === 82 ? "Violent showers" : "Showers", kind: "rain" }
  if (code === 85 || code === 86) return { label: "Snow showers", kind: "snow" }
  if (code >= 95) return { label: code === 95 ? "Thunderstorm" : "Thunder and hail", kind: "storm" }
  return { label: "Unknown", kind: "cloudy" }
}

/** Emoji for list rows, where only text fits. */
const symbol = (kind: Kind, isDay: boolean) => {
  switch (kind) {
    case "clear":
      return isDay ? "☀️" : "🌙"
    case "partly":
      return isDay ? "⛅️" : "☁️"
    case "cloudy":
      return "☁️"
    case "fog":
      return "🌫️"
    case "drizzle":
      return "🌦️"
    case "rain":
      return "🌧️"
    case "snow":
      return "🌨️"
    case "storm":
      return "⛈️"
  }
}

// Condition icons as vector graphics (drawn natively everywhere that can, see
// docs/html-dialect.md, "Vector graphics"). 24 × 24; the cloud is the widget's
// foreground colour, so it works on every sky palette.
const SUN = `<circle cx="12" cy="12" r="4.5" fill="#FFC93C"/><g stroke="#FFC93C" stroke-width="2" stroke-linecap="round"><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></g>`
const MOON = `<path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1z" fill="#F4E7B5"/>`
const cloud = (dy: number) =>
  `<path transform="translate(0 ${dy})" d="M7.5 19h10a4.25 4.25 0 0 0 .6-8.46A6 6 0 0 0 6.6 9.7 4.7 4.7 0 0 0 7.5 19z" fill="currentColor"/>`
const SMALL_SUN = `<g transform="translate(-2.5 -3) scale(.62)">${SUN}</g>`
const SMALL_MOON = `<g transform="translate(-1 -2) scale(.6)">${MOON}</g>`

export const icon = (kind: Kind, isDay: boolean, size: number, label: string): string => {
  const body = (() => {
    switch (kind) {
      case "clear":
        return isDay ? SUN : MOON
      case "partly":
        return `${isDay ? SMALL_SUN : SMALL_MOON}${cloud(1)}`
      case "cloudy":
        return cloud(0)
      case "fog":
        return `${cloud(-3)}<path d="M4 19.5h16M6 22.5h12" stroke="currentColor" stroke-opacity=".7" stroke-width="1.6" stroke-linecap="round"/>`
      case "drizzle":
        return `${cloud(-3)}<path d="M9 19v1.5M15 19v1.5M12 21v1.5" stroke="#8EC5FF" stroke-width="1.8" stroke-linecap="round"/>`
      case "rain":
        return `${cloud(-3)}<path d="M8.5 18.5l-1 3M12.5 18.5l-1 3M16.5 18.5l-1 3" stroke="#8EC5FF" stroke-width="1.8" stroke-linecap="round"/>`
      case "snow":
        return `${cloud(-3)}<g fill="currentColor"><circle cx="8.5" cy="20" r="1.1"/><circle cx="12" cy="22" r="1.1"/><circle cx="15.5" cy="20" r="1.1"/></g>`
      case "storm":
        return `${cloud(-3)}<path d="M12.8 15.5l-3 4.3h2.6l-1.2 3.7 3.9-5.1h-2.7l1.4-2.9z" fill="#FFC93C"/>`
    }
  })()
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-label="${esc(label)}">${body}</svg>`
}

/** Background and text colors that follow the sky. */
export const palette = (d: WeatherData) => {
  const kind = condition(d.current.code).kind
  if (kind === "snow") return { background: "#DCE6F0", foreground: "#1F2A37" }
  if (!d.current.isDay) return { background: "#1C2541", foreground: "#EEF2FF" }
  if (kind === "clear" || kind === "partly") return { background: "#3B82C4", foreground: "#FFFFFF" }
  if (kind === "rain" || kind === "storm" || kind === "drizzle") return { background: "#4B5A6E", foreground: "#F1F5F9" }
  return { background: "#7D8B9C", foreground: "#FFFFFF" }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const deg = (t: number) => `${Math.round(t) < 0 ? "−" : ""}${Math.abs(Math.round(t))}°`
const hourLabel = (ms: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric" }).format(ms).replace(/\u202f/g, " ")

/** The highest chance of rain over the next 12 hours, in percent. */
export const rainSoon = (d: WeatherData) => Math.round(Math.max(0, ...d.hourly.slice(0, 12).map((h) => h.precip)))

export const view = (d: WeatherData, size: Ir.Size): string => {
  const { background, foreground } = palette(d)
  const open = `<ow-widget title="Weather" background="${background}" foreground="${foreground}">`
  const c = condition(d.current.code)
  const art = (size: number) => icon(c.kind, d.current.isDay, size, c.label)
  const place = esc(d.place)
  const hiLo = `H:${deg(d.today.high)} L:${deg(d.today.low)}`
  const next = (n: number) => d.hourly.slice(0, n)
  const range = (hs: ReadonlyArray<Hour>) =>
    hs.length ? `${deg(Math.min(...hs.map((h) => h.temp)))} – ${deg(Math.max(...hs.map((h) => h.temp)))}` : ""
  /** Hour labels every 6 hours. */
  const hours = (n: number) => next(n).map((h, i) => (i % 6 === 0 ? hourLabel(h.at, d.timeZone) : "")).join(",")
  const tempChart = (n: number, labels = false) =>
    `<figure data-chart="area" data-points="${next(n).map((h) => h.temp.toFixed(1)).join(",")}"${labels ? ` data-labels="${hours(n)}"` : ""} aria-label="Next ${n} hours · ${range(next(n))}"></figure>`
  const top = `<div data-direction="horizontal" data-justify="between" data-align="start">
      <div data-gap="0"><p data-tone="muted">${place}</p><span data-style="display">${deg(d.current.temp)}</span></div>
      <div data-gap="2" data-align="end"><div data-direction="horizontal" data-gap="5">${art(20)}<strong>${c.label}</strong></div><p data-tone="muted">${hiLo}</p><p data-tone="muted">Rain ${rainSoon(d)}%</p></div>
    </div>`
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-gap="0"><p>${place}</p><span data-style="display">${deg(d.current.temp)}</span></div>
        <div data-gap="0"><div data-direction="horizontal" data-gap="5">${art(18)}<p>${c.label}</p></div><p data-tone="muted">${hiLo}</p></div>
      </div></ow-widget>`
    case "medium":
    case "wide":
      return `${open}<div data-justify="between">${top}${tempChart(12)}</div></ow-widget>`
    case "large":
      return `${open}<div data-justify="between">
        ${top}
        <small data-tone="muted">Feels like ${deg(d.current.feelsLike)} · Wind ${Math.round(d.current.wind)} ${d.units === "fahrenheit" ? "mph" : "km/h"} · Humidity ${Math.round(d.current.humidity)}%</small>
        <ow-state name="chart" options="temp,rain" value="temp"></ow-state>
        <div data-gap="6">
          <div data-direction="horizontal" data-gap="6"><button data-set="chart=temp">Temperature</button><button data-set="chart=rain">Rain</button></div>
          <div data-show-if="chart == 'temp'">${tempChart(24, true)}</div>
          <figure data-show-if="chart == 'rain'" data-chart="bar" data-points="${next(24).map((h) => Math.round(h.precip)).join(",")}" data-labels="${hours(24)}" aria-label="Chance of rain · up to ${Math.round(Math.max(0, ...next(24).map((h) => h.precip)))}%"></figure>
        </div>
        <ul>${d.hourly.filter((_, i) => i > 0 && i % 3 === 0).slice(0, 3).map((h) => {
          const hc = condition(h.code)
          return `<li data-accessory="${deg(h.temp)}">${hourLabel(h.at, d.timeZone)}<small>${symbol(hc.kind, true)} ${hc.label}${h.precip >= 20 ? ` · ${Math.round(h.precip)}%` : ""}</small></li>`
        }).join("")}</ul>
      </div></ow-widget>`
  }
}

// A fictional but plausible December afternoon in Lisbon.
const SAMPLE_START = Date.parse("2026-12-15T15:00:00Z")
const sampleTemps = [14.2, 14.0, 13.4, 12.6, 12.0, 11.6, 11.3, 11.0, 10.8, 10.6, 10.4, 10.1, 9.9, 9.8, 9.6, 9.5, 9.6, 10.2, 11.1, 12.3, 13.4, 14.1, 14.6, 14.8]
const samplePrecip = [10, 15, 25, 40, 55, 65, 70, 60, 45, 30, 20, 15, 10, 10, 5, 5, 5, 5, 0, 0, 0, 5, 5, 10]
const sampleCodes = [2, 3, 3, 61, 61, 63, 63, 61, 61, 3, 3, 3, 2, 2, 1, 1, 1, 1, 0, 0, 1, 1, 2, 2]

export const WeatherWidget: Source.WidgetSource<Settings, WeatherData> = {
  id: "weather",
  title: "Weather",
  sizes: ["small", "medium", "large"],
  refresh: 900,
  config: Settings,
  defaults: { place: "Lisbon", latitude: 38.72, longitude: -9.14, units: "celsius" },
  load,
  view,
  sample: {
    place: "Lisbon",
    units: "celsius",
    timeZone: "Europe/Lisbon",
    current: { temp: 14.2, feelsLike: 12.9, code: 2, isDay: true, wind: 18, humidity: 72 },
    today: { high: 15.1, low: 9.5, precip: 70 },
    hourly: sampleTemps.map((temp, i) => ({
      at: SAMPLE_START + i * 3_600_000,
      temp,
      precip: samplePrecip[i] ?? 0,
      code: sampleCodes[i] ?? 0
    }))
  }
}
