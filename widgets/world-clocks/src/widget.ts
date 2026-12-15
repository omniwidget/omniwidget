/**
 * World Clocks — the time in 2–4 cities, how far ahead or behind they are of
 * home, and a day bar showing whether it's day or night there. Pure: no I/O,
 * so it runs anywhere, including a browser.
 */
import { Clock, Effect, Schema } from "effect"
import type { Ir, Source } from "@omniwidget/core"
import { sunDay } from "@omniwidget/widget-sun/solar"

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** An IANA time zone such as "Asia/Tokyo". */
export const TimeZone = Schema.String.check(
  Schema.makeFilter(isTimeZone, { expected: "an IANA time zone such as \"Asia/Tokyo\"" })
)

export const City = Schema.Struct({
  name: Schema.NonEmptyString,
  timeZone: TimeZone,
  /** With coordinates the day bar uses real sunrise and sunset; without, 6 AM – 6 PM. */
  latitude: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 }))),
  longitude: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: -180, maximum: 180 })))
})
export type City = typeof City.Type

export const Settings = Schema.Struct({
  /** "local" uses the device's time zone. */
  homeTimeZone: Schema.Union([Schema.Literal("local"), TimeZone]),
  cities: Schema.Array(City).check(Schema.isBetweenLength(2, 4)),
  hour12: Schema.Boolean
})
export type Settings = typeof Settings.Type

export interface CityTime {
  readonly name: string
  readonly timeZone: string
  /** Calendar days ahead of home: −1, 0, +1. */
  readonly dayOffset: number
  /** Minutes ahead of home. */
  readonly offsetMinutes: number
  readonly isDay: boolean
  /** Daylight as fractions of the city's local day. */
  readonly dayFrom: number
  readonly dayTo: number
  readonly nowFraction: number
}

export interface ClocksData {
  readonly now: number
  readonly homeTimeZone: string
  readonly hour12: boolean
  readonly cities: ReadonlyArray<CityTime>
}

const DAY = 86_400_000

const localParts = (ms: number, timeZone: string) => {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23"
  }).formatToParts(ms)
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0)
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") }
}

/** Minutes the zone is ahead of UTC at `ms`. */
export const utcOffsetMinutes = (ms: number, timeZone: string) => {
  const p = localParts(ms, timeZone)
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60_000) * 60_000) / 60_000)
}
const dayNumber = (ms: number, timeZone: string) => {
  const p = localParts(ms, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day) / DAY
}
const dayFraction = (ms: number, timeZone: string) => {
  const p = localParts(ms, timeZone)
  return (p.hour * 60 + p.minute) / 1440
}

export const cityTime = (now: number, home: string, city: City): CityTime => {
  const nowFraction = dayFraction(now, city.timeZone)
  let dayFrom = 0.25
  let dayTo = 0.75
  if (city.latitude !== undefined && city.longitude !== undefined) {
    const sun = sunDay(now, city.latitude, city.longitude)
    if (sun.sunrise !== undefined && sun.sunset !== undefined) {
      dayFrom = dayFraction(sun.sunrise, city.timeZone)
      dayTo = dayFraction(sun.sunset, city.timeZone)
    } else {
      // Polar day or night: northern summer is April–September.
      const month = localParts(now, city.timeZone).month
      const midsummer = (city.latitude > 0) === (month >= 4 && month <= 9)
      dayFrom = midsummer ? 0 : 0.5
      dayTo = midsummer ? 1 : 0.5
    }
  }
  return {
    name: city.name,
    timeZone: city.timeZone,
    dayOffset: dayNumber(now, city.timeZone) - dayNumber(now, home),
    offsetMinutes: utcOffsetMinutes(now, city.timeZone) - utcOffsetMinutes(now, home),
    isDay: dayFrom <= nowFraction && nowFraction < dayTo,
    dayFrom,
    dayTo,
    nowFraction
  }
}

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const home = settings.homeTimeZone === "local" ? new Intl.DateTimeFormat().resolvedOptions().timeZone : settings.homeTimeZone
  return {
    now,
    homeTimeZone: home,
    hour12: settings.hour12,
    cities: settings.cities.map((c) => cityTime(now, home, c))
  } satisfies ClocksData
})

// ── formatting ─────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export const clock = (ms: number, timeZone: string, hour12: boolean) => {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "numeric", minute: "2-digit", hour12
  }).formatToParts(ms)
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? ""
  const hour = hour12 ? get("hour") : get("hour").padStart(2, "0")
  return { time: `${hour}:${get("minute")}`, period: hour12 ? get("dayPeriod").toUpperCase() : "" }
}

/** "+9h", "−3h", "+5:30", or "" when home and the city agree. */
export const hoursLabel = (minutes: number) => {
  if (minutes === 0) return ""
  const sign = minutes < 0 ? "−" : "+"
  const abs = Math.abs(minutes)
  const m = abs % 60
  return `${sign}${Math.floor(abs / 60)}${m === 0 ? "h" : `:${String(m).padStart(2, "0")}`}`
}

/** "Today", "Tomorrow", "Yesterday", "+2 days". */
export const dayLabel = (offset: number) =>
  offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : offset === -1 ? "Yesterday" : `${offset > 0 ? "+" : "−"}${Math.abs(offset)} days`

export const offsetLabel = (c: CityTime) => [dayLabel(c.dayOffset), hoursLabel(c.offsetMinutes)].filter(Boolean).join(", ")

const sky = (c: CityTime) => (c.isDay ? "☀︎" : "☾")

const time = (d: ClocksData, c: CityTime, style: "title" | "display") => {
  const t = clock(d.now, c.timeZone, d.hour12)
  return `<div data-direction="horizontal" data-align="baseline" data-gap="3"><span data-style="${style}">${t.time}</span>${
    t.period ? `<small data-tone="muted">${t.period}</small>` : ""
  }</div>`
}

const dayBar = (c: CityTime) =>
  `<ow-range marker="${c.nowFraction.toFixed(4)}"><ow-span from="${c.dayFrom.toFixed(4)}" to="${c.dayTo.toFixed(4)}" emphasis="high"></ow-span></ow-range>`

const cell = (d: ClocksData, c: CityTime, bar: boolean) =>
  `<div data-gap="2">
    <p data-tone="muted">${sky(c)} ${esc(c.name)}</p>
    ${time(d, c, "title")}
    <small data-tone="muted">${esc(offsetLabel(c) || "Home")}</small>
    ${bar ? dayBar(c) : ""}
  </div>`

export const view = (d: ClocksData, size: Ir.Size): string => {
  const open = `<ow-widget title="World Clocks" background="#16191F" foreground="#F2F3F5">`
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">${d.cities.slice(0, 3).map((c) =>
        `<div data-direction="horizontal" data-justify="between" data-align="center" data-gap="6">
          ${time(d, c, "title")}
          <div data-gap="0" data-align="end"><small>${esc(c.name)}</small><small data-tone="muted">${sky(c)} ${esc(dayLabel(c.dayOffset))}</small></div>
        </div>`
      ).join("")}</div></ow-widget>`
    case "medium":
    case "wide":
      // Up to three cities side by side with day bars; four as a 2×2 grid.
      return d.cities.length <= 3
        ? `${open}<div data-direction="horizontal" data-justify="between" data-gap="16">${d.cities.map((c) => cell(d, c, true)).join("")}</div></ow-widget>`
        : `${open}<div data-justify="between">${[d.cities.slice(0, 2), d.cities.slice(2, 4)].map((row) =>
          `<div data-direction="horizontal" data-justify="between" data-gap="16">${row.map((c) => cell(d, c, false)).join("")}</div>`
        ).join("")}</div></ow-widget>`
    case "large":
      return `${open}<div data-justify="between">${d.cities.map((c) =>
        `<div data-gap="4">
          <div data-direction="horizontal" data-justify="between" data-align="center">
            <div data-gap="0"><h3>${esc(c.name)}</h3><small data-tone="muted">${sky(c)} ${esc(offsetLabel(c) || "Home")}</small></div>
            ${time(d, c, "title")}
          </div>
          ${dayBar(c)}
        </div>`
      ).join("")}</div></ow-widget>`
  }
}

const SAMPLE_NOW = Date.parse("2026-12-15T15:13:00Z")
const sampleCities: ReadonlyArray<City> = [
  { name: "San Francisco", timeZone: "America/Los_Angeles", latitude: 37.77, longitude: -122.42 },
  { name: "London", timeZone: "Europe/London", latitude: 51.51, longitude: -0.13 },
  { name: "Bengaluru", timeZone: "Asia/Kolkata", latitude: 12.97, longitude: 77.59 },
  { name: "Tokyo", timeZone: "Asia/Tokyo", latitude: 35.68, longitude: 139.69 }
]

export const WorldClocksWidget: Source.WidgetSource<Settings, ClocksData> = {
  id: "world-clocks",
  title: "World Clocks",
  sizes: ["small", "medium", "large"],
  refresh: 60,
  config: Settings,
  defaults: { homeTimeZone: "local", cities: sampleCities, hour12: true },
  load,
  view,
  sample: {
    now: SAMPLE_NOW,
    homeTimeZone: "America/New_York",
    hour12: true,
    cities: sampleCities.map((c) => cityTime(SAMPLE_NOW, "America/New_York", c))
  }
}
