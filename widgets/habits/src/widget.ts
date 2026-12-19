/**
 * Habits — daily habits and streaks from a local JSON file you (or an agent)
 * keep up to date:
 *
 *   { "habits": [ { "name": "Read 20 pages", "icon": "📚", "done": ["2026-12-14", "2026-12-15"] } ] }
 *
 * Shows today's progress as a ring, streaks per habit, the last two weeks as
 * a bar chart, and a button that opens the file for editing.
 */
import { Clock, Config, DateTime, Effect, FileSystem, Option, Schema } from "effect"
import { Adapters, type Ir, type Source } from "@omniwidget/core"

export const Settings = Schema.Struct({
  /** Path to the habits file; a leading "~/" is your home folder. */
  file: Schema.NonEmptyString,
  /** "local" uses the device's time zone to decide what "today" is. */
  timeZone: Schema.String.check(
    Schema.makeFilter((tz) => tz === "local" || Option.isSome(DateTime.zoneMakeNamed(tz)), { expected: "\"local\" or an IANA time zone" })
  )
})
export type Settings = typeof Settings.Type

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
/** The habits file. */
export const HabitsFile = Schema.Struct({
  habits: Schema.Array(Schema.Struct({
    name: Schema.NonEmptyString,
    icon: Schema.optionalKey(Schema.String),
    done: Schema.Array(Day)
  }))
})
export type HabitsFile = typeof HabitsFile.Type

export interface Habit {
  readonly name: string
  readonly icon?: string
  readonly doneToday: boolean
  /** Days in a row up to today (or yesterday, if today isn't done yet). */
  readonly streak: number
  readonly best: number
}

export interface HabitsData {
  readonly file: string
  readonly habits: ReadonlyArray<Habit>
  /** Habits done on each of the last 14 days, oldest first, today last. */
  readonly last14: ReadonlyArray<number>
  /** Today's day of the week, 0 (Sunday) to 6, for chart labels. */
  readonly weekday?: number
}

const DAY = 86_400_000
const dayIndex = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY)
export const localDay = (ms: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms)

/** Current and longest runs of consecutive days. */
export const streaks = (done: ReadonlyArray<string>, today: string) => {
  const days = new Set(done.map(dayIndex))
  const t = dayIndex(today)
  const from = days.has(t) ? t : t - 1
  let streak = 0
  while (days.has(from - streak)) streak++
  let best = 0
  for (const d of days) {
    if (days.has(d - 1)) continue
    let n = 0
    while (days.has(d + n)) n++
    best = Math.max(best, n)
  }
  return { streak, best }
}

export const summarize = (file: HabitsFile, today: string, path: string): HabitsData => {
  const t = dayIndex(today)
  return {
    file: path,
    habits: file.habits.map((h) => ({
      name: h.name,
      ...(h.icon ? { icon: h.icon } : {}),
      doneToday: h.done.some((d) => dayIndex(d) === t),
      ...streaks(h.done, today)
    })),
    last14: Array.from({ length: 14 }, (_, i) => {
      const day = t - 13 + i
      return file.habits.filter((h) => h.done.some((d) => dayIndex(d) === day)).length
    }),
    weekday: new Date(`${today}T00:00:00Z`).getUTCDay()
  }
}

const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(HabitsFile))

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const fs = yield* FileSystem.FileSystem
  const home = yield* Config.String("HOME").pipe(Config.withDefault(""))
  const path = settings.file.startsWith("~/") ? `${home}${settings.file.slice(1)}` : settings.file
  const text = yield* fs.readFileString(path)
  const file = yield* decodeFile(text)
  const timeZone = settings.timeZone === "local" ? new Intl.DateTimeFormat().resolvedOptions().timeZone : settings.timeZone
  return summarize(file, localDay(now, timeZone), path)
}, (effect, settings) =>
  effect.pipe(
    Effect.mapError((cause) => {
      const isNotFound = (cause as { readonly _tag?: string; readonly reason?: { readonly _tag?: string } })._tag === "PlatformError" &&
        ((cause as { readonly reason?: { readonly _tag?: string } }).reason?._tag === "NotFound" || String(cause).includes("ENOENT"))
      const message = isNotFound
        ? `Create ${settings.file} (e.g. {"habits":[{"name":"Read","done":["2026-12-19"]}]})`
        : `Could not read habits from ${settings.file}`
      return new Adapters.AdapterError({ adapter: "habits", message, cause })
    })
  ))

// ── views ──────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
/** Single-quotes a path for the shell. */
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const label = (h: Habit) => esc(h.icon ? `${h.icon} ${h.name}` : h.name)
const streakText = (n: number) => (n === 0 ? "No streak" : `🔥 ${n} day${n === 1 ? "" : "s"}`)

const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"]

/** This week against last week, day by day, with a line where every habit is done. */
const weekChart = (d: HabitsData) => {
  const labels = d.weekday === undefined ? "" : ` data-labels="${Array.from({ length: 7 }, (_, i) => DAY_LETTERS[(d.weekday! + 1 + i) % 7]).join(",")}"`
  return `<figure data-chart="bar"${labels} data-min="0" data-threshold="${d.habits.length}" data-threshold-label="All" data-threshold-tone="success" aria-label="Last 7 days">
          <ow-series name="This week" points="${d.last14.slice(7).join(",")}"></ow-series>
          <ow-series name="Week before" points="${d.last14.slice(0, 7).join(",")}"></ow-series>
        </figure>`
}

export const view = (d: HabitsData, size: Ir.Size): string => {
  const open = `<ow-widget title="Habits" background="#E8F5EC" foreground="#15351F">`
  const done = d.habits.filter((h) => h.doneToday).length
  const total = d.habits.length
  const ring = `<meter data-variant="ring" min="0" max="${Math.max(1, total)}" value="${done}" aria-label="Today" data-tone="${done === total && total > 0 ? "success" : "default"}"></meter>`
  const best = d.habits.reduce<Habit | undefined>((a, h) => (a === undefined || h.streak > a.streak ? h : a), undefined)
  const left = d.habits.filter((h) => !h.doneToday)
  const items = (n: number) =>
    `<ul>${d.habits.slice(0, n).map((h) => `<li data-accessory="${h.doneToday ? "✓" : "○"}">${label(h)}<small>${streakText(h.streak)}</small></li>`).join("")}</ul>`
  const status = left.length === 0 ? "All done today" : `${left.length} to go`
  const edit = `<button data-run="${esc(`open -t ${shellQuote(d.file)}`)}">Edit habits</button>`
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between" data-align="start">
          ${ring}
          <div data-gap="0" data-align="end"><span data-style="display">${best?.streak ?? 0}</span><small data-tone="muted">day streak</small></div>
        </div>
        <div data-gap="0"><strong>${done} of ${total} today</strong><small data-tone="muted">${left[0] ? `Next: ${label(left[0])}` : "All done 🎉"}</small></div>
      </div></ow-widget>`
    case "medium":
    case "wide":
      return `${open}<div data-direction="horizontal" data-gap="16" data-align="start">
        <div data-gap="6" data-align="center">${ring}<small data-tone="muted">${status}</small></div>
        ${items(4)}
      </div></ow-widget>`
    case "large":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between" data-align="center">
          <div data-gap="0"><h2>Habits</h2><p data-tone="muted">${done} of ${total} done · ${status.toLowerCase()}</p></div>
          ${ring}
        </div>
        ${weekChart(d)}
        ${items(6)}
        <div data-direction="horizontal" data-justify="between" data-align="center"><small data-tone="muted">Best ever: ${Math.max(0, ...d.habits.map((h) => h.best))} days</small>${edit}</div>
      </div></ow-widget>`
  }
}

// A fictional month of habits ending on 2026-12-15.
const SAMPLE_TODAY = "2026-12-15"
const daysBack = (pattern: string) =>
  [...pattern].flatMap((c, i) => (c === "x" ? [new Date(Date.parse(`${SAMPLE_TODAY}T00:00:00Z`) - i * DAY).toISOString().slice(0, 10)] : []))
const sampleFile: HabitsFile = {
  habits: [
    { name: "Morning run", icon: "🏃", done: daysBack("xxxxxxxxxxxx.xx.xxxxx.xxx") },
    { name: "Read 20 pages", icon: "📚", done: daysBack("xxxxx.xxxxxxxxxxxxxxxxx") },
    { name: "Stretch", icon: "🧘", done: daysBack(".xxx.xx.x.xxx.x") },
    { name: "No phone after 10", icon: "🌙", done: daysBack(".xxxxxxx..xxxx.xx") }
  ]
}

export const HabitsWidget: Source.WidgetSource<Settings, HabitsData> = {
  id: "habits",
  title: "Habits",
  sizes: ["small", "medium", "large"],
  refresh: 300,
  config: Settings,
  defaults: { file: "~/.config/omniwidget/habits.json", timeZone: "local" },
  load,
  view,
  sample: summarize(sampleFile, SAMPLE_TODAY, "~/.config/omniwidget/habits.json")
}
