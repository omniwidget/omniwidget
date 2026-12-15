# Writing a widget

This walks through `widgets/sun`, the Sunrise & Sunset widget, which is the
reference example. A widget is a `WidgetSource`: settings, a loader and a view
per size.

## 1. Settings

Settings are an Effect Schema. Hosts render them as controls (a boolean is a
toggle, a string is a field) and every value is validated before `load` runs.

```ts
export const Settings = Schema.Struct({
  place: Schema.String,
  latitude: Schema.Finite,
  longitude: Schema.Finite,
  timeZone: Schema.String,
  /** When off, the location is rounded to about 1 km. */
  exactLocation: Schema.Boolean
})
```

Privacy-sensitive settings should be honoured in `load`, not left to the host:
the sun widget rounds coordinates to two decimals (about 1 km) unless
`exactLocation` is on.

## 2. Load

`load(settings)` returns an Effect with the data the views need. Do all the
computing here so views stay pure string templates. Read the time through
Effect's `Clock`, never `Date.now()`, so tests can control it.

```ts
export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const round = (v: number) => (settings.exactLocation ? v : Math.round(v * 100) / 100)
  const today = day(now, round(settings.latitude), round(settings.longitude))
  …
  return { event, eventAt, sunrise, sunset, dawn, dusk, daylightMs, days, … }
})
```

The solar maths lives in `widgets/sun/src/solar.ts`: the standard low-precision
formulas, accurate to about a minute, with dawn and dusk at civil twilight (−6°)
and polar day and night handled.

## 3. Views

`view(data, size)` returns [HTML dialect](html-dialect.md) for one size. Write
each size for its space rather than shrinking one layout:

- **small** — the one thing that matters: next event, its time, the day bar
- **medium** — adds the place, total daylight and sunrise/sunset labels
- **large** — adds the countdown, change since yesterday and the next days

```ts
case "small":
  return `<ow-widget background="#A7CDEF" foreground="#11243B">
    <div data-justify="between">
      <div data-gap="0"><p data-tone="muted">${d.event}</p>${bigTime(d.eventAt, d.timeZone)}</div>
      ${dayBar(d, false)}
      <p data-tone="muted">${hm(d.daylightMs)} of day</p>
    </div></ow-widget>`
```

Escape anything that comes from settings or outside data before putting it in
the HTML (the sun widget's `esc`).

## 4. The source

```ts
export const SunWidget: Source.WidgetSource<Settings, SunData> = {
  id: "sunrise-sunset",
  title: "Sunrise & Sunset",
  sizes: ["small", "medium", "large"],
  refresh: 60,
  config: Settings,
  defaults: { place: "Toronto", latitude: 43.6532, longitude: -79.3832,
              timeZone: "America/Toronto", exactLocation: false },
  load,
  view
}
```

## 5. Build and render

```ts
const widget = yield* Source.build(SunWidget, "large", { ...SunWidget.defaults, place: "Madrid", … })
render(widget)                       // web adapter → HTML string
```

or for every widget, every size and both renderers at once:
`bun scripts/render.ts out --sample` (drop `--sample` to run the real
loaders). Add new widgets to `packages/widgets/src/index.ts` so the gallery,
the site and other packages pick them up; [the catalog](widgets.md) lists the
ones that ship.

## 6. Test

`widgets/sun/test/sun.test.ts` shows the pattern:

- pin the maths to known values (Toronto on 2026-12-15: sunrise 7:45 AM, sunset 4:42 PM)
- cover edge cases (polar night has no sunrise)
- build every size and round-trip it through the IR schema
- check that bad settings are rejected
