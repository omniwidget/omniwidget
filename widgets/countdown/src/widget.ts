/**
 * Countdown — days (or hours) to the dates that matter: a launch, a trip, a
 * deadline. A day bar shows how far you are from the start date, and a button
 * asks the agent to help plan what's left. Pure: runs anywhere.
 */
import { Clock, DateTime, Effect, Option, Schema } from "effect"
import type { Ir, Source } from "@omniwidget/core"

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/
const isTimeZone = (tz: string) => Option.isSome(DateTime.zoneMakeNamed(tz))

/** "2027-03-14" (midnight) or "2027-03-14T09:30", wall-clock time in the widget's time zone. */
export const LocalDate = Schema.String.check(
  Schema.makeFilter((s) => DATE.test(s) && Number.isFinite(Date.parse(s.slice(0, 10))), {
    expected: "a date like 2027-03-14 or 2027-03-14T09:30"
  })
)

export const Event = Schema.Struct({
  name: Schema.NonEmptyString,
  date: LocalDate,
  /** When counting started; the progress bar runs from here to `date`. */
  start: Schema.optionalKey(LocalDate)
})
export type Event = typeof Event.Type

export const Settings = Schema.Struct({
  events: Schema.Array(Event).check(Schema.isBetweenLength(1, 6)),
  /** "local" uses the device's time zone. */
  timeZone: Schema.String.check(Schema.makeFilter((tz) => tz === "local" || isTimeZone(tz), { expected: "\"local\" or an IANA time zone" }))
})
export type Settings = typeof Settings.Type

export interface Countdown {
  readonly name: string
  readonly at: number
  readonly start?: number
}

export interface CountdownData {
  readonly now: number
  readonly timeZone: string
  /** Upcoming first (soonest to latest), then past ones (most recent first). */
  readonly events: ReadonlyArray<Countdown>
}

const DAY = 86_400_000
const HOUR = 3_600_000

/** Wall-clock `date` in `timeZone` → epoch ms. */
export const toInstant = (date: string, timeZone: string): number => {
  const m = DATE.exec(date)
  if (m === null) return Number.NaN
  const [, y, mo, d, h, mi] = m
  return DateTime.makeZoned(
    { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h ?? 0), minute: Number(mi ?? 0) },
    { timeZone, adjustForTimeZone: true }
  ).pipe(Option.map(DateTime.toEpochMillis), Option.getOrElse(() => Number.NaN))
}

const dayNumber = (ms: number, timeZone: string) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms)
  return Date.parse(p) / DAY
}

/** Calendar days from today to the event's day (0 = today, negative = past). */
export const daysUntil = (now: number, at: number, timeZone: string) => Math.round(dayNumber(at, timeZone) - dayNumber(now, timeZone))

/** Fraction of the way from start to the event, clamped to 0–1. */
export const progress = (now: number, e: Countdown) =>
  e.start === undefined || e.at <= e.start ? undefined : Math.min(1, Math.max(0, (now - e.start) / (e.at - e.start)))

/** The big number and its unit: "23 days", "5 hours", "Today", "3 days ago". */
export const remaining = (now: number, e: Countdown, timeZone: string): { value: string; unit: string } => {
  const days = daysUntil(now, e.at, timeZone)
  const ms = e.at - now
  if (ms > 0 && ms < 36 * HOUR) {
    const h = Math.floor(ms / HOUR)
    return h >= 1 ? { value: String(h), unit: h === 1 ? "hour" : "hours" } : { value: String(Math.max(1, Math.round(ms / 60_000))), unit: "min" }
  }
  if (days === 0) return { value: "Today", unit: "" }
  if (days < 0) return { value: String(-days), unit: days === -1 ? "day ago" : "days ago" }
  return { value: String(days), unit: days === 1 ? "day" : "days" }
}

export const order = (now: number, events: ReadonlyArray<Countdown>) => {
  const upcoming = events.filter((e) => e.at >= now - DAY / 2).sort((a, b) => a.at - b.at)
  const past = events.filter((e) => e.at < now - DAY / 2).sort((a, b) => b.at - a.at)
  return [...upcoming, ...past]
}

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const timeZone = settings.timeZone === "local" ? new Intl.DateTimeFormat().resolvedOptions().timeZone : settings.timeZone
  const events = settings.events.map((e): Countdown => ({
    name: e.name,
    at: toInstant(e.date, timeZone),
    ...(e.start !== undefined ? { start: toInstant(e.start, timeZone) } : {})
  }))
  return { now, timeZone, events: order(now, events) } satisfies CountdownData
})

// ── views ──────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const dateLabel = (ms: number, timeZone: string, withYear = false) =>
  new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) }).format(ms)
const shortDate = (ms: number, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(ms)

const big = (d: CountdownData, e: Countdown) => {
  const r = remaining(d.now, e, d.timeZone)
  return `<div data-direction="horizontal" data-align="baseline" data-gap="6"><span data-style="display">${r.value}</span>${r.unit ? `<strong>${r.unit}</strong>` : ""}</div>`
}

const bar = (d: CountdownData, e: Countdown, labels: boolean) => {
  const p = progress(d.now, e)
  if (p === undefined || e.start === undefined) return ""
  return `<ow-range marker="${p.toFixed(4)}">
    <ow-span from="0" to="1" emphasis="low"></ow-span>
    <ow-span from="0" to="${p.toFixed(4)}" emphasis="high"></ow-span>
    ${labels ? `<ow-label at="0.08">${shortDate(e.start, d.timeZone)}</ow-label><ow-label at="0.92">${shortDate(e.at, d.timeZone)}</ow-label>` : ""}
  </ow-range>`
}

const badge = (d: CountdownData, e: Countdown) => {
  const days = daysUntil(d.now, e.at, d.timeZone)
  if (days < 0) return `<mark data-tone="muted">Done</mark>`
  const p = progress(d.now, e)
  const tone = days <= 7 ? "warning" : "accent"
  return `<mark data-tone="${tone}">${p === undefined ? `${days}d left` : `${Math.round(p * 100)}% there`}</mark>`
}

const planPrompt = (d: CountdownData, e: Countdown) => {
  const r = remaining(d.now, e, d.timeZone)
  return `Help me plan what's left before ${e.name} on ${dateLabel(e.at, d.timeZone, true)} (${r.value} ${r.unit} to go).`
}

/**
 * Smart Stack relevance (0–1) of the next event: 1 on the day (from 12 hours
 * before to 12 hours after), then falling with distance — 0.5 a day ahead,
 * about 0.13 a week ahead; 0 once it's past.
 */
export const relevance = (now: number, e: Countdown | undefined): number => {
  if (e === undefined) return 0
  const ms = e.at - now
  if (ms < -DAY / 2) return 0
  if (ms <= DAY / 2) return 1
  return Math.round(100 / (1 + (ms - DAY / 2) / DAY)) / 100
}

const empty = `<ow-widget title="Countdown" background="#FFF1E0" foreground="#4A2511"><div data-justify="between"><h3>Countdown</h3><p data-tone="muted">Add a date in settings</p></div></ow-widget>`

export const view = (d: CountdownData, size: Ir.Size): string => {
  const next = d.events[0]
  if (next === undefined) return empty
  const open = `<ow-widget title="Countdown" relevance="${relevance(d.now, next)}" background="#FFF1E0" foreground="#4A2511">`
  const name = esc(next.name)
  const button = `<button data-prompt="${esc(planPrompt(d, next))}">Help me plan</button>`
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-gap="0"><p data-tone="muted">${name}</p>${big(d, next)}</div>
        ${bar(d, next, false)}
        <small data-tone="muted">${dateLabel(next.at, d.timeZone)}</small>
      </div></ow-widget>`
    case "medium":
    case "wide":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between" data-align="start">
          <div data-gap="0"><p data-tone="muted">${name}</p>${big(d, next)}</div>
          <div data-gap="6" data-align="end">${badge(d, next)}<small data-tone="muted">${dateLabel(next.at, d.timeZone)}</small>${button}</div>
        </div>
        ${bar(d, next, true)}
      </div></ow-widget>`
    case "large":
      return `${open}<div data-gap="12">
        <div data-direction="horizontal" data-justify="between" data-align="start">
          <div data-gap="0"><p data-tone="muted">${name}</p>${big(d, next)}<small data-tone="muted">${dateLabel(next.at, d.timeZone, true)}</small></div>
          <div data-gap="6" data-align="end">${badge(d, next)}${button}</div>
        </div>
        ${bar(d, next, true)}
        <h3>Coming up</h3>
        <ul>${d.events.slice(1, 6).map((e) => {
          const r = remaining(d.now, e, d.timeZone)
          return `<li data-accessory="${esc(`${r.value} ${r.unit}`.trim())}">${esc(e.name)}<small>${shortDate(e.at, d.timeZone)}</small></li>`
        }).join("")}</ul>
      </div></ow-widget>`
  }
}

const sampleEvents: ReadonlyArray<Event> = [
  { name: "Q4 board review", date: "2026-12-18T10:00", start: "2026-12-01" },
  { name: "Product launch", date: "2027-02-09", start: "2026-10-01" },
  { name: "Tax filing deadline", date: "2027-04-15" },
  { name: "Lisbon trip", date: "2027-04-18", start: "2026-11-20" },
  { name: "Half marathon", date: "2027-05-23", start: "2026-12-01" }
]
const SAMPLE_NOW = Date.parse("2026-12-15T15:13:00Z")
const SAMPLE_TZ = "America/New_York"

export const CountdownWidget: Source.WidgetSource<Settings, CountdownData> = {
  id: "countdown",
  title: "Countdown",
  sizes: ["small", "medium", "large"],
  refresh: 300,
  config: Settings,
  defaults: { events: sampleEvents, timeZone: "local" },
  load,
  view,
  sample: {
    now: SAMPLE_NOW,
    timeZone: SAMPLE_TZ,
    events: order(SAMPLE_NOW, sampleEvents.map((e) => ({
      name: e.name,
      at: toInstant(e.date, SAMPLE_TZ),
      ...(e.start !== undefined ? { start: toInstant(e.start, SAMPLE_TZ) } : {})
    })))
  }
}
