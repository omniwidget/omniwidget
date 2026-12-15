/**
 * Sunrise & Sunset — the dogfood widget. One source; small, medium and large
 * views written in the omniwidget HTML dialect.
 */
import { Clock, Effect, Schema } from "effect"
import type { Ir, Source } from "@omniwidget/core"
import { sunDay } from "./solar.ts"

export const Settings = Schema.Struct({
  place: Schema.String,
  latitude: Schema.Finite,
  longitude: Schema.Finite,
  timeZone: Schema.String,
  /** When off, the location is rounded to about 1 km. */
  exactLocation: Schema.Boolean
})
export type Settings = typeof Settings.Type

export interface SunData {
  readonly place: string
  readonly event: "Sunrise" | "Sunset"
  readonly eventAt: number
  readonly now: number
  readonly timeZone: string
  readonly sunrise: number
  readonly sunset: number
  readonly dawn: number
  readonly dusk: number
  readonly daylightMs: number
  readonly daylightDeltaMs: number
  readonly days: ReadonlyArray<{ readonly at: number; readonly sunrise: number; readonly sunset: number }>
}

const DAY = 86_400_000

const parts = (ms: number, timeZone: string) => {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "numeric", minute: "2-digit", hour12: true
  }).formatToParts(ms)
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? ""
  return { clock: `${get("hour")}:${get("minute")}`, period: get("dayPeriod").toUpperCase() }
}
const clock = (ms: number, tz: string) => parts(ms, tz).clock
const clockWithPeriod = (ms: number, tz: string) => {
  const p = parts(ms, tz)
  return `${p.clock} ${p.period}`
}
/** Fraction of the local day (0 at midnight, 1 at the next). */
const dayFraction = (ms: number, timeZone: string) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms)
  const h = Number(p.find((x) => x.type === "hour")?.value)
  const m = Number(p.find((x) => x.type === "minute")?.value)
  return (h * 60 + m) / 1440
}
const dayLabel = (ms: number, i: number, timeZone: string) =>
  i === 0 ? "Today" : i === 1 ? "Tomorrow" : new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(ms)
const hm = (ms: number) => {
  const mins = Math.round(ms / 60_000)
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}
const until = (ms: number) => {
  const mins = Math.max(0, Math.round(ms / 60_000))
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return h > 0 && m === 0 ? `in ${h} hr${h === 1 ? "" : "s"}` : h > 0 ? `in ${h} hr${h === 1 ? "" : "s"}, ${m} min${m === 1 ? "" : "s"}` : `in ${m} min${m === 1 ? "" : "s"}`
}
const signedSeconds = (ms: number) => {
  const s = Math.round(ms / 1000)
  return `${s < 0 ? "−" : "+"}${Math.abs(s)}s`
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const round = (v: number) => (settings.exactLocation ? v : Math.round(v * 100) / 100)
  const lat = round(settings.latitude)
  const lon = round(settings.longitude)
  const day = (at: number) => {
    const s = sunDay(at, lat, lon)
    return {
      at,
      sunrise: s.sunrise ?? s.noon,
      sunset: s.sunset ?? s.noon,
      dawn: s.dawn ?? s.sunrise ?? s.noon,
      dusk: s.dusk ?? s.sunset ?? s.noon
    }
  }
  const today = day(now)
  const yesterday = day(now - DAY)
  const tomorrow = day(now + DAY)
  const [event, eventAt] = now < today.sunrise
    ? ["Sunrise", today.sunrise] as const
    : now < today.sunset
    ? ["Sunset", today.sunset] as const
    : ["Sunrise", tomorrow.sunrise] as const
  const daylightMs = today.sunset - today.sunrise
  return {
    place: settings.place,
    event,
    eventAt,
    now,
    timeZone: settings.timeZone,
    ...today,
    daylightMs,
    daylightDeltaMs: daylightMs - (yesterday.sunset - yesterday.sunrise),
    days: Array.from({ length: 14 }, (_, i) => day(now + i * DAY))
  } satisfies SunData
})

const bigTime = (ms: number, tz: string) => {
  const p = parts(ms, tz)
  return `<div data-direction="horizontal" data-align="baseline" data-gap="6"><span data-style="display">${p.clock}</span><strong>${p.period}</strong></div>`
}

const dayBar = (d: SunData, withLabels: boolean) => {
  const f = (ms: number) => dayFraction(ms, d.timeZone).toFixed(4)
  return `<ow-range marker="${f(d.now)}">
    <ow-span from="${f(d.dawn)}" to="${f(d.dusk)}" emphasis="low"></ow-span>
    <ow-span from="${f(d.sunrise)}" to="${f(d.sunset)}" emphasis="high"></ow-span>
    ${withLabels ? `<ow-label at="${f(d.sunrise)}">${clockWithPeriod(d.sunrise, d.timeZone)}</ow-label><ow-label at="${f(d.sunset)}">${clockWithPeriod(d.sunset, d.timeZone)}</ow-label>` : ""}
  </ow-range>`
}

export const view = (d: SunData, size: Ir.Size): string => {
  const open = `<ow-widget title="Sunrise &amp; Sunset" background="#A7CDEF" foreground="#11243B">`
  const place = esc(d.place)
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-gap="0"><p data-tone="muted">${d.event}</p>${bigTime(d.eventAt, d.timeZone)}</div>
        ${dayBar(d, false)}
        <p data-tone="muted">${hm(d.daylightMs)} of day</p>
      </div></ow-widget>`
    case "medium":
    case "wide":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between" data-align="start">
          <div data-gap="0"><p data-tone="muted">${d.event} · ${place}</p>${bigTime(d.eventAt, d.timeZone)}</div>
          <div data-gap="0" data-align="end"><p data-tone="muted">Daylight</p><h2>${hm(d.daylightMs)}</h2></div>
        </div>
        ${dayBar(d, true)}
      </div></ow-widget>`
    case "large":
      return `${open}<div data-gap="14">
        <div data-direction="horizontal" data-justify="between" data-align="start">
          <div data-gap="0"><p data-tone="muted">${d.event}</p>${bigTime(d.eventAt, d.timeZone)}<p data-tone="muted">${until(d.eventAt - d.now)}</p></div>
          <div data-gap="4" data-align="end"><strong>${place}</strong><p data-tone="muted">${hm(d.daylightMs)} daylight</p><p data-tone="muted">${signedSeconds(d.daylightDeltaMs)} vs yesterday</p></div>
        </div>
        ${dayBar(d, true)}
        <ow-state name="page" value="0"></ow-state>
        <div data-direction="horizontal" data-justify="between">
          <h3>Next 2 weeks</h3>
          <div data-direction="horizontal" data-gap="4"><button data-set="page-1" aria-label="Earlier">‹</button><button data-set="page+1" aria-label="Later">›</button></div>
        </div>
        <ul data-page="page" data-page-size="4">${d.days.map((day, i) =>
          `<li data-accessory="${hm(day.sunset - day.sunrise)}">${dayLabel(day.at, i, d.timeZone)}<small>${clock(day.sunrise, d.timeZone)} – ${clock(day.sunset, d.timeZone)}</small></li>`
        ).join("")}</ul>
      </div></ow-widget>`
  }
}

export const SunWidget: Source.WidgetSource<Settings, SunData> = {
  id: "sunrise-sunset",
  title: "Sunrise & Sunset",
  sizes: ["small", "medium", "large"],
  refresh: 60,
  config: Settings,
  defaults: {
    place: "Toronto",
    latitude: 43.6532,
    longitude: -79.3832,
    timeZone: "America/Toronto",
    exactLocation: false
  },
  load,
  view
}
