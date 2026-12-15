# Raycast

`packages/raycast` (`@omniwidget/raycast`) turns omniwidget widgets into
native Raycast widgets: the cards in Raycast's Root Search that `@raycast/api`
2.17 added. It has two parts:

- **Mapping**: `toRaycast(widget)` is a pure function from an IR `Widget` to a
  plain-JSON card (a template name and its props), and `RaycastOutput` is the
  `OutputAdapter` around it.
- **Extension generator**: `bun packages/raycast/src/generate.ts <outDir>`
  writes a complete Raycast extension with one widget per widget source. Each
  widget runs the source's `load()` in Raycast and draws the mapped card.

## How Raycast widgets work

Raycast widgets don't have free layout. A widget's default export returns one
template, and Raycast lays it out at whatever width the user picks (3, 4, 6, 8,
9 or 12 units of a 12-unit row). The templates are:

| Template | Shows | Items |
|---|---|---|
| `Widget.Stats` | numbers, each with a title and an optional ring (`fraction`) | up to 12 `Stats.Item` |
| `Widget.Gauges` | fractions 0–1 drawn as rings or dials | up to 12 `Gauges.Item` |
| `Widget.Charts` | small line charts, each with a title and accessories | up to 12 `Charts.Item` |
| `Widget.List` | items as `tiles` or `rows` | up to 12 `List.Item` |
| `Widget.Status` | one status: title and subtitle | none |
| `Widget.Media`, `Widget.Timer` | now playing, countdown/stopwatch | not used by omniwidget |

Every template except Status takes a `Widget.EmptyState` child. Every template
needs an `isLoading` prop, and the first render with `isLoading={false}` ends a
run. Templates don't take a card title or an icon: the card shows the manifest
title while it's loading or empty. Raycast colours and themes every card itself.

### API facts this package relies on, and where they come from

| Fact | Source |
|---|---|
| `Widget` namespace: `Stats`, `Gauges` (`Variant` ring/dial), `Charts` (points `(number \| null)[]`), `List` (`Layout` tiles/rows), `Status`, `EmptyState`, `Media`, `Timer`; item props; the `id` + `actions` union on items | `@raycast/api@2.17.0` `types/index.d.ts` (`export declare namespace Widget`, `WidgetItemActionsProps`, `StatsItemProps`, `GaugesItemProps`, `ChartsItemProps`, `WidgetListItemProps`) |
| Widgets are declared in a top-level `widgets` array in `package.json` with `name` (required, `^[a-z0-9-~][a-zA-Z0-9-._~]*$`), `title` (required), `description` (required, at least 12 characters), and optional `icon`, `interval` (`^(\d+)(s\|m\|h\|d)$`) and `preferences` | JSON schema embedded in the CLI, `@raycast/api@2.17.0` `dist/commands/validate/index.js`; also `docs/information/manifest.md#widget-properties` in raycast/extensions |
| A widget named `x` maps to `src/widgets/x.tsx`; a missing file fails the build with "Missing widget entry point: src/widgets/x" | CLI build code (`dist/commands/build/index.js`) and manifest docs |
| The shortest `interval` is 10 seconds; it refreshes the card only while Raycast is hidden. A visible widget keeps running, so it updates itself with effects and timers | `docs/widgets/lifecycle.md` in raycast/extensions |
| Widgets support callback actions (`Action`, `Action.OpenInBrowser`, `Action.CopyToClipboard`, `Action.Open`, submenus), but not `Action.Push`, forms or pickers | `docs/widgets/lifecycle.md` |
| Extension manifest requires `name`, `title`, `description`, `icon`, `author`, `license` and `dependencies`. `commands` is optional, so an extension can have only widgets | CLI JSON schema; `docs/widgets/create-your-first-widget.md` |
| Real extensions declaring widgets this way, e.g. `extensions/rtk` (`"widgets": [{ "name": "savings", "title", "description", "interval": "5m" }]`, `src/widgets/savings.tsx` returning `<Widget.Stats>`) | raycast/extensions on GitHub |
| Limits: 12 items per card, 120 chart points, fractions clamped to 0–1, and a 30 s timeout per run | `docs/api-reference/widget.md` ("Limits") and `docs/widgets/lifecycle.md` |

## Mapping

Raycast picks the layout, so the IR's layout (stacks, gaps, alignment, text
styles) has nowhere to go. The adapter **reads** the tree rather than drawing
it:

1. **Lower** with `Fidelity.lower(root, capabilities)`. The capabilities are
   `Stack, Text, Stat, Gauge, Chart, List, Range, Badge, Button`. There's no
   `Raster`, because no template has a free image slot, so `Image`, `Html`,
   `Vector` and anything else undrawable is dropped instead of being
   snapshotted.
2. **Flatten** the tree, in document order, into entries: stats, gauges,
   ranges, charts, lists, text groups and buttons. Inside a stack, a *label*
   line (muted tone or caption style) followed directly by a *value* line
   (display, title or headline style) becomes a **stat**. This is the dialect's
   "small label over a big number" idiom. Label lines right after it become
   the stat's notes. A horizontal row of texts reads as one line ("4:42" +
   "PM" gives "4:42 PM"). Other runs of lines in one stack form a **text
   group**. A lone heading (title or headline) right before a list becomes that
   list's heading.
3. **Pick a template** from the content:
   - any `List` → **List**
   - otherwise any `Chart` → **Charts**
   - otherwise more gauges and ranges than stats → **Gauges**
   - otherwise any stat, gauge or range → **Stats**
   - otherwise (only text and badges) → **Status**
4. **Convert** every entry that fits the chosen template into its items, in
   document order. Raycast pages through items and leaves the last ones out on
   narrow cards, so the first items in the source matter most. Anything that
   doesn't fit is listed in the card's `losses`.

### Node by node

| IR node | Stats card | Gauges card | Charts card | List card | Status card | What's lost |
|---|---|---|---|---|---|---|
| **Stack** | read for label/value pairs and order | same | same | same | same | direction, gap, align, justify |
| **Text** | note → `tooltip` of the previous item | note → `tooltip` | dropped (reported) | group → item: first line is `title`, the rest are the `subtitle` | most prominent line → `title`, the rest → `subtitle` | style, tone |
| **Stat** | `Stats.Item {title: label, value}`, delta → `tooltip` | `Gauges.Item` without a fraction | accessory `{text: value, tooltip: label}` on the nearest chart | item `{title: label, accessories: [value]}` | — | tone in Stats (Stats only colours rings) |
| **Gauge** | item with `fraction` ring and a percent value | `Gauges.Item {fraction, value: "93%", color}` | percent accessory | item with percent accessory | — | `bar` variant (drawn as a ring) |
| **Chart** | — | — | one `Charts.Item {title: label, points}` per series; with two or more series the title is `label · series name` | dropped (reported) | — | `bar` and `area` kinds (Raycast charts are lines), `xLabels`, `yAxis`, `threshold`, series tones (all reported) |
| **List** | — | — | — | each `ListItem` → `List.Item {title, subtitle, accessories: [accessory], icon, actions}` | — | the list heading (Raycast list cards have no sections) |
| **Range** | item with ring `fraction`; title is the range's labels joined ("7:45 AM – 4:42 PM"), or else the widget title | `Gauges.Item`, labels → `subtitle` | percent accessory | item with percent accessory | — | the track itself: span positions, low-emphasis spans, label positions |
| **Badge** | like Text | like Text | like Text | coloured accessory on its text group's item | part of title/subtitle | — |
| **Button** | card `actions` | card `actions` | card `actions` | card `actions` | card `actions` | — |
| **Image** | dropped | dropped | dropped | dropped | dropped | everything |
| **Html** | dropped | dropped | dropped | dropped | dropped | everything |
| **Vector** | dropped | dropped | dropped | dropped | dropped | everything; reported as `vector graphic "<label>" dropped` |
| **Raster** | dropped | dropped | dropped | dropped | dropped | everything |

**Range.** No Raycast template has a timeline, so a Range becomes one honest
number, a fraction. With a marker, it's how far the marker is through the window
the `high` spans cover (all spans if none are `high`), clamped to 0–1. For the
sun widget, that's how far through the daylight we are. Without a marker, it's
how much of the track the `high` spans cover. This draws as a ring (Stats) or a
gauge (Gauges), and the labels say what the window is.

**Tones** become Raycast colours: `success` green, `warning` orange, `danger`
red, `accent` blue, `muted` secondary text. They're used where Raycast takes a
colour: gauge colour, list and chart accessory text, and badges.

**Widget fields.** `title` titles the empty state, and the manifest title comes
from the source. `appearance` is ignored (reported), because Raycast themes
cards itself. `size` chooses which view of the source is rendered (see below).
`refresh` sets the manifest `interval` and the live reload timer.

**Item ids.** Every item gets a stable id slugged from its title, with `-2`,
`-3`… for repeats. Raycast requires ids on items that have actions and asks for
ids that aren't array indexes.

### Actions

| IR action | Raycast | Why |
|---|---|---|
| `OpenUrl` | `Action.OpenInBrowser` | direct equivalent |
| `Prompt` | `Action.CopyToClipboard` titled "Copy Prompt: …" | A widget can't push a view or open a chat with text. `AI.ask` exists but would answer into nothing visible, and the Raycast AI deeplink isn't part of the typed API. Copying lets the user paste the prompt into AI Chat or an agent. |
| `Run` | omitted (reported) | Raycast has no shell action, and running arbitrary commands from a background widget isn't something we should do silently |
| `SetState` | `Action` with `onAction` (kind `SetState` in the card JSON); left out when it would change nothing | see below |

### Widget-local state

Paging, tabs and toggles ([State](ir.md#state)) are re-rendered. `toRaycast(widget, { state })`
first draws the widget with the given values (`State.resolve`), so only the current page of a paged
list, and only the `when` stacks that hold, become items. Each `SetState` button becomes a card
action; a glyph label such as "‹" gets a readable title ("Previous page", "Next page", "Toggle
more", "Show week"). Buttons that would change nothing (‹ on the first page, the current tab) are
left out, so the action panel only offers what works.

The generated card keeps the values in React `useState`. An action's `onAction` runs `State.apply`
and the card is mapped again with the new values; `load` doesn't run again. Values reset when
Raycast restarts the widget. Raycast's docs say widgets support callback `Action`s and keep running
while visible, so this should work; like the rest of the extension it hasn't been tried in a
running Raycast.

`Button` nodes become card actions, so the first one is the primary action that
Enter or a click runs. List item actions become that item's own actions. The
generated card also adds a **Refresh** action after the widget's own.

### The sun widget

Shown at 10:13 AM in Toronto on 2026-12-15 (snapshots are in
`packages/raycast/test/__snapshots__`):

- **small** → Stats: `Sunset 4:42 PM`, plus a ring with the day's progress (28%)
  whose tooltip is "8h 57m of day".
- **medium** → Stats: `Sunset · Toronto 4:42 PM`, `Daylight 8h 57m`, and
  `7:45 AM – 4:42 PM` with the progress ring.
- **large** → List (rows): Sunset (in 6 hrs, 30 mins) 4:42 PM; Toronto (8h 57m
  daylight · −32s vs yesterday); the day range; then the first page of four
  days. "Next page" is a card action that shows the next four. The
  "Next 2 weeks" heading is dropped.

The generator uses **medium** for the sun widget. Its three stats suit every
Raycast width (one stat per page at quarter width, three from two-thirds
width).

## Generating and loading the extension

```sh
bun packages/raycast/src/generate.ts ~/omniwidget-raycast --author <your-raycast-username>
cd ~/omniwidget-raycast
npm install
npm run dev            # = ray develop
```

`ray develop` builds the extension and loads it into your Raycast in
development mode. Then open Raycast, run **Manage Widgets**, find **Sunrise &
Sunset** and press Enter to add it. Its card appears at the top of Root Search.
Use ⌘ + and ⌘ − on the card to try different widths. Stop `ray develop` with
Ctrl-C. The extension stays listed as a development extension until you remove
it in Raycast's settings.

What's written:

```
package.json         manifest: one "widgets" entry per source, no commands
tsconfig.json
.prettierrc          matches the generated code, so `ray lint` passes
assets/icon.png      512×512 icon (generated)
src/omniwidget.tsx   the renderer: loads, maps, draws the template
src/widgets/<name>.tsx  one per source: <OmniWidget source={…} size="…" />
```

The widget files import the sources and the mapping from this repo by relative
path, so **keep the repo where it was when you generated**, or regenerate after
moving it. Raycast's build (esbuild) bundles those files, Effect included, and
leaves `@raycast/api` and `react` to Raycast's runtime. Rebuilds pick up widget
changes. Regenerate when you add a widget source.

- `author` must be your Raycast store username for `ray lint`/`ray validate`,
  which look it up online. Any value works for `ray develop`.
- `npm run build` runs `ray build -e dist -o dist`. Without `-o`, `ray build`
  installs the built extension into `~/.config/raycast/extensions`.

### Runtime behaviour

Each card runs `Source.build` with the source's default settings, then
`toRaycast`.

- If `load` fails and the source has `sample` data, the card shows the sample,
  marked stale (`isStale` on stats and gauges, with the error in the tooltip).
- If there's no sample, the card is a Status: "*Title* couldn't load" with the
  error.
- While the card is visible it reloads every `source.refresh` seconds. While
  Raycast is hidden, the manifest `interval` (from `refresh`, at least `10s`)
  refreshes it.

### Adding a widget

Add a line to `WIDGETS` in `packages/raycast/src/generate.ts`:

```ts
{ module: "widgets/weather/src/widget.ts", export: "WeatherWidget", size: "medium", description: "Current conditions and the next hours" }
```

`size` picks which of the source's views to map. It defaults to medium, or the
first size if there's no medium. Raycast can't tell a widget how wide its card
is, so one view serves every width.

## Limits

- **One template per card.** A widget that mixes a list, charts and stats keeps
  only what fits the chosen template. Use `losses` (or the tests) to see what
  went.
- **No free layout, images, vector graphics or web content.** `Image`,
  `Vector`, `Html` and `Raster` are dropped. There's no snapshot fallback on
  this surface. Widgets that use a vector icon next to a text label (the
  weather condition) keep the text.
- **12 items, 4 pages.** Narrow cards show one or two items per page, and
  Raycast leaves the rest out past four pages. Put the important content
  first in the source.
- **Refresh.** The background `interval` minimum is 10 s, and each run must
  finish within 30 s. Many failed background runs in a row make Raycast back
  off.
- **One instance.** Each manifest widget can be added to the row once.
- **Settings.** Cards use the source's `defaults`. Mapping a source's `config`
  schema to Raycast widget `preferences` is possible (the manifest supports
  per-widget preferences) but isn't done yet.

## Not verified

- The generated extension type-checks against `@raycast/api@2.17.0` (a test
  runs `tsc` on it). `ray build` and `ray validate` pass, apart from the
  online author lookup for the placeholder author. It **hasn't been loaded
  into a running Raycast** (`ray develop`), so what the cards look like on
  screen, and the runtime behaviour of Effect inside Raycast's Node worker,
  haven't been seen.
- Whether Raycast's runtime accepts a raw `"raycast-green"` string as a colour
  is inferred: it's the `Color.Green` enum value, and `Color.Raw` is `string`.
