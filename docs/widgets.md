# Widget catalog

Every widget that ships with omniwidget. Each is a workspace package under
`widgets/<name>` with a settings Schema, a real loader, per-size views,
fictional `sample` data and tests. All of them are listed in one registry:

```ts
import { widgets, byId } from "@omniwidget/widgets"     // packages/widgets

for (const w of widgets) Source.render(w, w.sample, "medium")
```

The registry is safe to bundle for a browser: loaders that need a shell or the
file system import Bun's platform layer lazily, when they first run.

Render them all, every size, through the web and SwiftUI renderers:

```sh
bun scripts/render.ts out --sample        # sample data: out/gallery.html + out/<id>-<size>-swiftui.png
bun scripts/render.ts out --only weather  # run the real loader for one widget
```

Without `--sample`, loaders run for real, so the system, batteries,
now-playing, github-prs and habits renders contain your machine's data, your
devices, what you're listening to and your PRs. Don't publish those. A
loader that fails falls back to its sample.

| Widget | Shows | Data source | Runs in | Sizes |
|---|---|---|---|---|
| [Sunrise & Sunset](#sunrise--sunset) | next sun event, day bar, daylight | solar maths | anywhere | S M L |
| [Weather](#weather) | conditions, high/low, hourly chart, rain chance | Open-Meteo HTTP API | anywhere | S M L |
| [World Clocks](#world-clocks) | time, day offset, day/night in 2–4 cities | `Intl` + solar maths | anywhere | S M L |
| [Countdown](#countdown) | days to dates, progress since a start | settings only | anywhere | S M L |
| [System](#system) | CPU, memory, disk, battery | `top`, `vm_stat`, `sysctl`, `df`, `pmset` | macOS | S M L |
| [Batteries](#batteries) | the Mac's battery, AirPods (left, right, case), keyboards, mice, controllers | `pmset -g accps`, `ioreg`, `system_profiler` | macOS | S M L W |
| [Now Playing](#now-playing) | track, artist, progress, playback buttons | `osascript` (Music, Spotify) | macOS | S M |
| [GitHub PRs](#github-prs) | PRs to review, your PRs, CI and review state | `gh api graphql` | Bun + `gh` | S M L |
| [Habits](#habits) | today's habits, streaks, last 14 days | a local JSON file | Bun | S M L |

Between them they use every IR node except `Image` and `Html` (see the gaps
below; `Raster` only comes from lowering), every action (`SetState` in the
sun and weather widgets), both gauge variants, every chart kind (line, bar,
area; several series in Habits) and `Vector` (the weather icons, the batteries' device icons, the Now
Playing cover).

## Sunrise & Sunset

`@omniwidget/widget-sun` — the dogfood widget; see
[Writing a widget](writing-a-widget.md) and the
[dogfood log](dogfood-sunrise-sunset.md). The large size pages through the
next two weeks, four days at a time, with ‹ › buttons
([widget-local state](ir.md#state)).

## Weather

`@omniwidget/widget-weather` · refresh 15 min · sky-coloured background that
follows the conditions (day, night, rain, snow, overcast).

- **Small**: place, temperature, condition (with its icon), high and low.
- **Medium**: adds the chance of rain in the next 12 hours and an area chart
  of the temperature over the next 12 hours.
- **Large**: adds feels-like, wind and humidity, a 24-hour chart with
  **Temperature** and **Rain** tabs (an area of the temperature, bars of the
  chance of rain, both with hour labels every 6 hours;
  [widget-local state](ir.md#state)), and a list of the coming hours.

The condition icon (sun, moon, clouds, fog, drizzle, rain, snow, storm; day
and night) is a small SVG drawn natively as a [Vector](ir.md#vector): the
cloud is `currentColor`, so it follows each sky palette, and the label is the
condition for accessibility. Raycast drops it (it reports the loss); Adaptive
Cards show the condition text. The list rows keep emoji, since list items are
text.

| Setting | Type | Default |
|---|---|---|
| `place` | non-empty string (label only) | `"Lisbon"` |
| `latitude`, `longitude` | degrees | 38.72, −9.14 |
| `units` | `"celsius"` \| `"fahrenheit"` (wind follows: km/h or mph) | `"celsius"` |

Data: `GET https://api.open-meteo.com/v1/forecast` with `current`, `hourly`,
`daily`, `timezone=auto` and `timeformat=unixtime`, through Effect's
`HttpClient` with `FetchHttpClient` and decoded with a Schema. Free and keyless.
Coordinates are rounded to two decimals (about 1 km) before they're sent.
Conditions come from WMO weather codes.

## World Clocks

`@omniwidget/widget-world-clocks` · refresh 1 min · near-black, like a clock
app. Pure: no I/O.

- **Small**: three cities, time with AM/PM, name, ☀︎/☾ and Today/Tomorrow/Yesterday.
- **Medium**: up to three cities side by side, each with a day bar (daylight
  span, marker at the local time); four cities as a 2×2 grid without bars.
- **Large**: every city with the full offset ("Tomorrow, +14h") and a day bar.

| Setting | Type | Default |
|---|---|---|
| `homeTimeZone` | `"local"` or an IANA zone; offsets are relative to it | `"local"` |
| `cities` | 2–4 of `{ name, timeZone, latitude?, longitude? }` | San Francisco, London, Bengaluru, Tokyo |
| `hour12` | boolean | `true` |

With coordinates the day bar uses real sunrise and sunset (the sun widget's
solar maths, imported from `@omniwidget/widget-sun/solar`); without them it
assumes 6 AM – 6 PM. Time zones are validated when settings are decoded.

## Countdown

`@omniwidget/widget-countdown` · refresh 5 min · warm paper colours. Pure.

- **Small**: the next event, days left (hours when it's under a day and a
  half), a progress bar from its start date, the date.
- **Medium**: adds a badge ("83% there", amber within a week) and a **Help me
  plan** button.
- **Large**: adds the start and end labels on the bar and a list of the other
  events with their countdowns.

The button is a `Prompt` action: "Help me plan what's left before *Q4 board
review* on *Fri, Dec 18, 2026* (3 days to go)." Hosts with an agent send it
as a chat message.

| Setting | Type | Default |
|---|---|---|
| `events` | 1–6 of `{ name, date, start? }`, dates as `2027-03-14` or `2027-03-14T09:30` | five sample events |
| `timeZone` | `"local"` or an IANA zone; dates are wall-clock time there | `"local"` |

Events without `start` have no progress bar. Past events sort last and read
"3 days ago".

## System

`@omniwidget/widget-system` · refresh 1 min · light graphite. **macOS only.**

- **Small**: four ring gauges — CPU, memory, disk, battery.
- **Medium**: adds the macOS version, uptime, a memory-pressure badge and a
  line with load, free disk space and battery time.
- **Large**: rings plus stats: CPU (user/sys), load (1/5/15 min), swap,
  memory used of total, disk free of total, battery charge and time left.

Gauges turn amber at 75% and red at 90%; the battery ring is green while
charging and red at 20% or less.

| Setting | Type | Default |
|---|---|---|
| `volume` | path whose volume `df` reports | `"/System/Volumes/Data"` (where your files live on APFS) |
| `showBattery` | boolean | `true` |

Data, run concurrently through Effect's `ChildProcessSpawner` (Bun's
implementation, loaded lazily):

| Figure | Command |
|---|---|
| CPU | `top -l 2 -n 0 -s 1` (second sample; takes about 1 s) |
| memory used | `vm_stat`: anonymous − purgeable + wired + compressed pages |
| memory total, cores, load, pressure, swap, uptime | `sysctl -n hw.memsize hw.ncpu vm.loadavg kern.memorystatus_vm_pressure_level vm.swapusage kern.boottime` |
| disk | `df -k <volume>` |
| battery | `pmset -g batt` (absent on desktops → no battery ring) |
| OS | `sw_vers -productVersion` |

## Batteries

`@omniwidget/widget-batteries` · refresh 1 min · pale green. **macOS only.**

- **Small**: up to four ring gauges with a small device icon and a short
  label (Mac, Buds, Keys, Mouse, Game…).
- **Medium**: a header with a "2 low" or "Charging" badge, then up to four
  devices: icon, ring labelled with the name, and under it the Mac's time
  left or the AirPods' left and right buds ("L 68 · R 61").
- **Wide**: the medium layout with up to six devices.
- **Large**: four rings, then a row per device (up to six): icon, name,
  detail ("L 68 · R 61 · Case 45⚡︎", "3:05 left", "Mouse · Low") and the
  percentage in its tone.

The Mac comes first, then the lowest battery first. A ring is amber at or
below the low-battery threshold, red at half of it, green while charging.
Device icons (laptop, earbuds, headphones, keyboard, mouse, trackpad, game
controller, generic battery) are [vectors](html-dialect.md#vector-graphics)
in the foreground colour; a charging device gets a bolt in the success
colour. Earbuds count as charging when a bud does; the case shows its own
⚡︎ in the detail. With nothing to show (a desktop with no devices, or all
hidden) the widget says "No batteries".

| Setting | Type | Default |
|---|---|---|
| `lowBattery` | percent, 5–50 | `20` |
| `hide` | device names to leave out (as shown, or as in Bluetooth settings; case-insensitive; `"Mac"` hides the Mac) | `[]` |
| `showMac` | boolean | `true` |
| `shortNames` | boolean: "Sam’s AirPods Pro" → "AirPods Pro" | `true` |

Data, from three tools that overlap (`widgets/batteries/src/parse.ts`):

| Tool | Gives | Cost |
|---|---|---|
| `pmset -g accps` | the Mac's battery (percent, charging, time left, on AC) and Bluetooth accessories macOS tracks: each AirPods bud, the case (`… Case`), AirPods Max, with charging state | ~10 ms, every refresh |
| `ioreg -r -k BatteryPercent` | HID devices with `BatteryPercent`: Magic Keyboard, Mouse, Trackpad (`Product`, `DeviceAddress`, `BatteryStatusFlags`) | ~25 ms, every refresh |
| `system_profiler SPBluetoothDataType -json` | connected devices' `device_batteryLevelLeft` / `Right` / `Case` / `Main` and `device_minorType` | 0.1–2 s; cached for 2 minutes, 8 s timeout |

pmset's levels are used on every refresh; system_profiler only says which bud
is left and which is right (matched by level; if they don't match, pmset
lists the left bud first) and adds devices pmset misses; ioreg adds HID
devices neither lists. Duplicates are matched by name or Bluetooth address.
pmset prints names in Mac Roman, so command output is read as UTF-8 with a
Mac Roman fallback. Desktops simply have no `InternalBattery` line. If ioreg
or system_profiler fail, the widget carries on without them.

Checked on macOS 27 (MacBook with AirPods Pro and AirPods Max): pmset listed
both buds, the case and the Max; system_profiler had the buds and case but no
level for the Max. Not verified on this machine: Magic Keyboard / Mouse /
Trackpad and game controllers (none connected), so the ioreg fixture follows
the tool's documented shape, and charging for HID devices reads bit 1 of
`BatteryStatusFlags`, which is an assumption.

## Now Playing

`@omniwidget/widget-now-playing` · refresh 15 s · dark plum. **macOS only.**
On Raycast the cover and buttons are dropped (no vectors or `Run` there).

- **Small**: the cover with title and artist beside it, a progress bar,
  and ⏮︎ ⏯ ⏭︎ buttons (elapsed and remaining time instead, without
  controls).
- **Medium**: a larger cover; app and state ("Music · Playing"), title,
  artist — album, progress bar, and elapsed time, the three buttons and the
  time left in one row.

Nothing playing reads "Nothing playing" (or "Music is open but stopped"); if
macOS refuses Automation access, the widget says where to allow it.

| Setting | Type | Default |
|---|---|---|
| `players` | 1–2 of `"Music"`, `"Spotify"`, in order of preference | `["Music", "Spotify"]` |
| `showControls` | boolean | `true` |

Data: one JavaScript for Automation script, `osascript -l JavaScript -e …`
(`widgets/now-playing/src/player.ts`). For each app it checks
`Application(name).running()` first, which never launches the app, and reads
nothing else from an app that isn't open; then `playerState`,
`currentTrack`'s name, artist, album and duration, and `playerPosition`. The
first app that is playing wins, else the first that's paused. Spotify reports
durations in milliseconds, Music in seconds. The first run triggers macOS's
Automation prompt ("… wants to control Music"); the permission belongs to the
process that runs widgetd (or your terminal).

The buttons are `Run` actions, `osascript -e 'tell application "Music" to
playpause'` (and `previous track`, `next track`), for whichever app is
showing; hosts ask before running commands.

The cover is a vector placeholder, a record whose label takes the app's
colour: album art would need the private MediaRemote framework (restricted on
recent macOS) or Music writing artwork files, and SwiftUI doesn't draw
`Image` yet. Spotify's `artworkUrl` would be cheap once images are drawn.

The position is a snapshot taken at each refresh, so the bar moves in 15 s
steps. The macOS widget will get event-driven reloads later (on track
changes), instead of polling.

## GitHub PRs

`@omniwidget/widget-github-prs` · refresh 5 min · GitHub's light colours.
**Needs the `gh` CLI, signed in** (`gh auth login`); it uses that account and
keeps no token.

- **Small**: counts of PRs to review and your open PRs, the most urgent badge
  (failing CI, changes requested, ready to merge or all clear) and a
  **Review** link.
- **Medium**: the review requests, newest first, each with CI state (✓ ● ✗).
- **Large**: review requests and your PRs (CI and review state), badges for
  failing / needs changes / ready, and an **All PRs** link.

Every list item opens its PR (`OpenUrl`).

| Setting | Type | Default |
|---|---|---|
| `repos` | `owner/name` filters; empty means all | `[]` |
| `includeDrafts` | boolean | `false` |
| `limit` | 1–20 per list | 5 |

Data: one `gh api graphql` call with two searches
(`review-requested:@me` and `author:@me`, both `is:pr is:open archived:false
sort:updated-desc`), reading `reviewDecision` and the last commit's
`statusCheckRollup`. `gh search prs` can't return CI or review state, so the
widget uses GraphQL.

## Habits

`@omniwidget/widget-habits` · refresh 5 min · soft green. Needs Bun (reads a
file).

- **Small**: a ring for today's progress, your best current streak, the next
  habit to do.
- **Medium**: the ring and a list of habits with streaks and ✓ / ○ for today.
- **Large**: adds a grouped bar chart comparing this week with the week
  before, day by day (two series with a legend, weekday labels, and an "All"
  threshold at the number of habits), your best-ever streak and an **Edit
  habits** button.

The button is a `Run` action, `open -t '<file>'` (hosts must ask before
running commands).

| Setting | Type | Default |
|---|---|---|
| `file` | path; `~/` is your home folder | `"~/.config/omniwidget/habits.json"` |
| `timeZone` | `"local"` or an IANA zone; decides what "today" is | `"local"` |

The file, written by you or an agent:

```json
{ "habits": [
  { "name": "Read 20 pages", "icon": "📚", "done": ["2026-12-14", "2026-12-15"] },
  { "name": "Stretch", "done": ["2026-12-15"] }
] }
```

A streak counts consecutive days up to today, or up to yesterday while today
isn't done yet. A missing or malformed file is an error the host can show.

## Gaps found

What building these widgets showed about the IR, dialect and renderers.

### Fixed in the renderers (no IR change)

| Problem | Fix |
|---|---|
| SwiftUI gauges drew as a yellow "unavailable" box: `ImageRenderer` can't draw `ProgressView` | gauges drawn with shapes |
| `Gauge.variant: "ring"` was in the IR but neither renderer drew it (and `IR.swift` didn't decode it) | 44 pt ring with the percentage inside, label below, in both; `variant` decoded in Swift |
| Line charts were scaled from zero, so 10°–15° was a flat line at the top | line charts scale between their extremes; bars still stand on zero |
| In SwiftUI every horizontal stack filled the width, so a time row next to a city name drifted to the middle | rows hug their content unless `justify` is `between`/`end` |
| On the web, gauges, charts and ranges inside a row collapsed to zero width; nested rows and badges got squeezed | greedy and fixed-size children in rows, matching SwiftUI |
| On the web, list cells wrapped (SwiftUI truncates) and badges in columns stretched to full width | cells truncate; badges and buttons in columns hug their content |
| A zero-value bar was invisible in SwiftUI (zero height) while the web drew a sliver | both use the same geometry: bars reach the bottom edge, so a zero is a 1-unit sliver (SwiftUI now uses Swift Charts) |

### Still missing

- **List layout is one fixed grid** (title · subtitle · accessory, in
  1.1 : 1.3 : auto columns). Fine for the sun's day list; PR titles get cut to
  a few words. A list item with the subtitle *under* the title (the common
  mobile layout) would need an IR field (e.g. `List.layout: "columns" |
  "stacked"`).
- **No badges or tones inside list items.** CI state is shown as ✓ ● ✗ text
  in the accessory; a `tone` on the accessory, or a badge, would read better.
- **`icon` on list items isn't drawn** by either renderer, so the widgets
  put emoji in the title instead.
- **Images**: SwiftUI draws a placeholder for every `Image`, so no widget uses
  one (PRs show no avatars). Needs image loading (data URLs and files at
  least) in the Swift renderer. Icons no longer need it: draw them as
  [vectors](html-dialect.md#vector-graphics).
- **`Html`** isn't used either: SwiftUI shows a placeholder until hosts
  snapshot it. An analog clock face for World Clocks could now be a `Vector`
  instead.
- **Charts** now have x labels, a y axis, series and thresholds, but no
  markers on single points (a "now" dot, a high/low label).
- **Fixed tone colours.** `accent`, `warning`, `danger` are tuned for light
  backgrounds; on dark widgets (World Clocks, Weather at night) they'd lack
  contrast, so those widgets avoid tones. Tones could be derived from the
  appearance, like `muted` is.
- **Grids.** A 2×2 layout is two rows of two; the web spreads the cells with
  `justify: between` while SwiftUI gives them equal widths. Equal-width columns
  aren't expressible.
- **Loader context.** `WidgetSource.load` must not require services, so
  widgets that shell out provide Bun's platform layer themselves (lazily, so
  the registry still bundles for a browser). A `requires` field, or loaders
  that take an environment, would let a host supply its own spawner or file
  system, and say up front where a widget can run.
- **Interactivity that writes back.** Paging, tabs and toggles now work
  everywhere ([widget-local state](ir.md#state)). Checking off a habit, or
  snoozing a countdown, still needs actions that change the widget's *data*
  (a loader input, or a write-back provider), which local state doesn't cover.
