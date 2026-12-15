# Adaptive Cards

`@omniwidget/adaptive-cards` maps the IR to and from Adaptive Cards in both directions. One
mapping reaches four hosts:

- **Windows 11 Widgets Board**, through a widget provider (`IWidgetProvider`)
- **PWA manifest widgets** (Microsoft Edge), which show on the same board
- **Microsoft Teams**
- **Outlook** Actionable Messages

| Direction | API |
|---|---|
| IR → card | `toCard(widget, options)`, `makeOutput(options)` / `AdaptiveCardsOutput` (an `OutputAdapter` named `adaptive-cards`) |
| IR → template + data | `widgetTemplate(widget)`, `sourceTemplate(source, data)`, `manifestWidget(source, urls)` |
| card → IR | `AdaptiveCardsInput` (an `InputAdapter` named `adaptive-cards`), `read(card, options)` (returns warnings too) |

```ts
import { Effect } from "effect"
import { Source } from "@omniwidget/core"
import { SunWidget } from "@omniwidget/widget-sun"
import { AdaptiveCardsInput, sourceTemplate, toCard } from "@omniwidget/adaptive-cards"

const widget = await Effect.runPromise(Source.build(SunWidget, "medium"))
const card = toCard(widget)                                 // schema 1.5, standard elements
const teams = toCard(widget, { teams: true })               // + Teams charts/badges, with fallbacks
const data = await Effect.runPromise(SunWidget.load(SunWidget.defaults))
const { template, data: bound } = sourceTemplate(SunWidget, data) // all sizes, for widget hosts
const back = await Effect.runPromise(AdaptiveCardsInput.decode(card))
```

## Options (output)

| Option | Default | Effect |
|---|---|---|
| `version` | `"1.5"` | The card's `version`. `"1.6"` changes nothing else, because none of the 1.6 additions apply to widgets (see below). |
| `prompt` | `"submit"` | How a `Prompt` button is sent. `"submit"` emits `Action.Submit` with `data: { omniwidget: "prompt", text }`, for Teams bots. `"execute"` emits `Action.Execute` with `verb: "omniwidget.prompt"` and the same `data`, for Windows widgets, PWA widgets and Universal Actions. `sourceTemplate` defaults to `"execute"`. |
| `teams` | `false` | Uses the Teams-only elements `Chart.Line`, `Chart.VerticalBar`, `ProgressBar` and `Badge`. Each one carries the standard approximation as its `fallback`. |
| `graphics` | `"approximate"` | `"raster"` removes Gauge, Range and Chart from `capabilities`, so `Fidelity.lower` wraps them in `Raster` for a snapshot. |
| `bars` | `"images"` | How Gauge, Range and Chart bars are painted. `"images"` uses stretched solid PNG `data:` URIs. `"styles"` uses container styles only. |
| `width` | widget size − 32 | The nominal content width, in px, that image bars are proportioned for. The defaults are small 138, medium and large 332, wide 508. |
| `snapshot` | none | `(node) => url \| undefined`: the image URL for a `Raster` node. Without one, the node falls back to its text. |
| `state` | `"toggle"` | Widget-local state (see [State](#widget-local-state)): `"toggle"` puts every branch in the card and switches with `Action.ToggleVisibility`; `"execute"` draws `values` only and sends `Action.Execute` verbs; `"static"` draws the defaults without state buttons. |
| `values` | the defaults | State values to draw. |

`capabilities` is `Stack, Text, Stat, List, Image, Badge, Button, Raster`, plus `Gauge, Range, Chart`
unless `graphics: "raster"` is set. `Html` and `Vector` are never included: they are lowered to `Raster`.

## IR → card

| IR | Adaptive Card (1.5) | Notes |
|---|---|---|
| root vertical `Stack` | the card `body` | |
| `Stack` vertical | `Container` | `gap` → `spacing` on every child after the first, snapped to the nearest named spacing (none 0, small 4, default 8, medium 20, large 30, extraLarge 40). `align` center/end → `horizontalAlignment` pushed down to TextBlocks, Images and ColumnSets, because a 1.5 `Container` has no `horizontalAlignment`. `justify: "end"` → `verticalContentAlignment: "bottom"`. `justify: "between"` → every child after the first goes in a `height: "stretch"` wrapper Container, the last one bottom-aligned. |
| `Stack` horizontal | `ColumnSet`, one `Column` per child | `justify` start → all `auto`. `between` with 2 children → `stretch, auto`. `between` with 3+ children → all `stretch`, middle columns centred and the last right-aligned. `end` → a leading empty `stretch` column. `align` center → `verticalContentAlignment: "center"`; end and baseline → `"bottom"`. |
| `Text` | `TextBlock` | `display` → extraLarge/bolder. `title` → large/bolder plus `style: "heading"`. `headline` → bolder. `caption` → small. `mono` → `fontType: "monospace"`. This follows the Windows widgets type ramp. Tones: muted → `isSubtle`, accent → `accent`, success → `good`, warning → `warning`, danger → `attention`. |
| adjacent `Stat`s | one `FactSet` | `title` = label. `value` = value, or `"value (delta)"` when there is a delta. |
| `Gauge` | `Container#ow-gauge-n`: a small subtle label, then a 2-column bar | With `teams`, the bar is a `ProgressBar` (value 0–100) whose `fallback` is the bar. |
| `Range` | `Container#ow-range-n`: a marker row (`▼`), a bar row and a labels row | Track, low and high segments are weighted columns; their ids are `ow-track/low/high-n`. Labels sit at their fractions, left-aligned. |
| `Chart` | `Container#ow-chart-<kind>-n`: a label, then a `ColumnSet` of bottom-aligned bars | Bars run 4–40 px tall at the nominal width; `null` → an empty column. Only the primary series is drawn; `area` is drawn like `line`; `xLabels`, `yAxis` and `threshold` are left out. With `teams`: `Chart.Line` (line and area, one data series per chart series, legends from the series names, `xLabels` as x values) / `Chart.VerticalBar` (primary series, `xLabels` as x values), with this as the `fallback`. |
| `List` | `Container#ow-list-n` of `ColumnSet` rows: [icon], title (bolder), subtitle (subtle), accessory (bolder, right) | Icons: an image URL → `Image`, a 1–2 character glyph → `TextBlock`, anything else (an SF Symbol name) is dropped. An item `action` → the row's `selectAction`. |
| `Image` | `Image` (`url`, `altText`) | |
| `Badge` | `TextBlock#ow-badge-n` (small, bolder, tone colour; accent when no tone) | With `teams`: `Badge` (`style` Default/Subtle/Accent/Good/Warning/Attention, `appearance: "Tint"`), with the TextBlock as its `fallback`. |
| adjacent `Button`s | one `ActionSet` | `OpenUrl` → `Action.OpenUrl`. `Prompt` → `Action.Submit` or `Action.Execute`, depending on `prompt`. **`Run` is dropped**: cards can't run commands, and hosts must ask first. |
| `Raster` (and `Html`, `Vector`, via lowering) | `Image` of `snapshot(node)`, with alt text | Without a snapshot: a subtle wrapping `TextBlock` with the node's text, or nothing if it has none. A `Vector`'s text is its `label` (its `aria-label` or `<title>`), so an unlabelled icon is dropped. |
| `Stack` with `when`, paged `List`, `SetState` | see [Widget-local state](#widget-local-state) | |

### Widget-local state

Cards have exactly one client-side behaviour that fits: `Action.ToggleVisibility` (1.2), which
sets `isVisible` on elements by id. Because every state variable has a finite domain, the whole
state space can be pre-rendered:

- A `Stack` with `when: { name, equals }` is wrapped in `Container#ow-state-n`, hidden
  (`isVisible: false`) unless the condition holds for the initial values.
- A paged `List` puts each page's rows in its own `Container#ow-state-n` inside `ow-list-n`.
- A `set` button is one `Action.ToggleVisibility` whose `targetElements` show every element for
  the new value and hide every element for every other value of that variable.
- `inc`, `dec` and `toggle` depend on the current value, so their `ActionSet` is drawn once per
  value, each in its own `ow-state-n` Container shown only for that value; the copy's targets go
  from that value to the next. At a bound the action has `isEnabled: false` (1.5).
- List rows with a `set` action get it as their `selectAction`; `inc`/`dec`/`toggle` on list rows
  are dropped in this mode.

Everything happens in the host, without a round trip, in any host that supports 1.2+. Nested
conditions work, since hiding a Container hides what's inside. The cost is size: every page and
tab is in the card. The sun widget's large card holds four pages of days and four copies of its ‹ ›
pair.

`state: "execute"` is for hosts that re-render anyway (Windows widget providers, bots): the card
shows `values` only (`State.resolve`), and a state button is
`Action.Execute { verb: "omniwidget.setState", data: { omniwidget: "setState", name, op, value? } }`
(`isEnabled: false` when it would change nothing). The host runs `State.apply(widget.state, values,
data)`, keeps the values per widget, and sends `toCard(widget, { state: "execute", values })`
again. `state: "static"` draws the defaults and drops state buttons.

Reading a card back, hidden elements are skipped and our own `ToggleVisibility` actions (all
targets `ow-state-*`) are dropped without a warning, so a pre-rendered card reads back as the
widget in its initial state, without state.

### Bars

Standard Adaptive Cards have no way to draw a bar, so we build one from weighted columns. There are
two ways to paint them:

- **`images` (default).** Each segment is a 1-bit palette PNG `data:` URI with `size: "stretch"`. The
  spec says every `ImageSize` keeps the aspect ratio, so a PNG of `segmentWidth × 8` px at the
  nominal width fills its column and stays 8 px tall. All segments scale together, so the bar
  keeps one height whatever the real card width. Each PNG is about 100–300 bytes.
  - Colours are fixed for every theme. Tone fills use the web renderer's tone colours. Tracks are
    grey with alpha (25%, and 55% for a low span), so they read on light and dark themes. A Range's
    high span is accent blue.
  - Caveat: `data:` URIs are standard from 1.2. A host that blocks them shows no bars.
- **`styles`.** Columns painted with container styles. Range uses emphasis, accent and good for
  track, low and high; a Gauge fill uses its tone's style. The host theme picks the colours and no
  images are needed. But hosts pad styled columns, which makes bars thick (about 40 px in the JS
  SDK), and chart bars of different heights all look the same height.

The `ow-<kind>-<n>` ids are legal, unique element ids. Hosts ignore them; the input adapter uses
them to read the composites back.

## Card → IR (input adapter)

The adapter decodes a card (an object, or JSON text) with Effect Schema. It works one element at a
time, so one bad element doesn't sink the card. Enum values are compared case-insensitively, as the
renderers do.

| Adaptive Card | IR |
|---|---|
| `TextBlock` | `Text`. Size: extraLarge → display, large → title, medium → headline, small → caption. Otherwise bolder → headline, `style: heading` → title, monospace → mono, else body. Colour good/warning/attention/accent → success/warning/danger/accent; `isSubtle` → muted. Markdown escapes are removed. |
| `RichTextBlock` | `Text` with the text of its runs joined |
| `Container` | vertical `Stack`. A single child collapses into it, as in the HTML dialect. Spacing → `gap`; a common `horizontalAlignment` → `align`; `verticalContentAlignment: bottom` → `justify: "end"`; the stretch-wrapper pattern → `justify: "between"`. |
| `ColumnSet` / `Column` | horizontal `Stack`. Column widths → `justify` (`stretch, auto` → between; all `stretch` (3+) → between; a leading empty `stretch` → end). Bottom-aligned columns → `baseline` if they hold only text, else `end`. Empty columns are dropped. |
| `FactSet` | one `Stat` per fact. `"value (+delta)"` is split back into value and delta. |
| `Image` | `Image` |
| `ActionSet`, card `actions` | `Button`s; card actions go after the body |
| `Action.OpenUrl` | `OpenUrl` |
| `Action.Submit` / `Action.Execute` | `Prompt`. The text is `data.text` when `data.omniwidget === "prompt"`, otherwise the action's title (or its verb). |
| `ow-gauge/range/chart/list/badge` ids | `Gauge` / `Range` / `Chart` / `List` / `Badge` |
| Teams `ProgressBar`, `Chart.Gauge` | `Gauge` (`value / max`; `(value − min) / (max − min)`, ring) |
| Teams `Chart.Line`, `Chart.VerticalBar` | `Chart` (the first series' `y` values) |
| Teams `Badge` | `Badge` |
| `isVisible: false` | skipped |
| **anything else** | its `fallback` element if it has one; nothing for `fallback: "drop"`; **otherwise dropped, with a logged warning** |

**Why unknown elements are dropped, not turned into Text.** It is Adaptive Cards' own rule: a
renderer that meets an element it doesn't know renders its `fallback`, or nothing. Showing
`[Input.Text]` as text would put something on screen that no AC host shows. `Html` would be wrong
too, because there is no markup to keep. Dropping keeps us faithful, and the warning (`read()`
returns them, `decode` logs them with `Effect.logWarning`) keeps the loss visible.

Not supported, and dropped with a warning:
- inputs (`Input.*`): the IR has no input nodes
- `Media`, `Table` and `ImageSet` without a fallback
- `Action.ShowCard` and `Action.ToggleVisibility` (except our own state switches, dropped silently;
  card state isn't read back)
- Outlook-only actions (`Action.Http`, …)

**Widget fields.** A card carries no widget id or size. The adapter uses `id: "adaptive-card"`,
`title` from `fallbackText`, and `size: "medium"`; `read(card, { id, title, size })` overrides them.

**Streaming.** With `partial: true`, a JSON text cut off anywhere is closed at its last complete
value (`closeJson`). Elements that are still incomplete are skipped without warnings, so every
prefix of a card decodes to a valid widget. A test checks this for every 11th prefix.

## What's lost

Going IR → card:

- **`appearance`** (background and foreground colours). Hosts own card colours and theme. Windows
  asks widgets to follow light and dark themes, and text colours can't be set, so forcing a
  background would break contrast.
- **`refresh`.** The AC `refresh` property is for bot `Action.Execute` refreshes. Widget hosts
  schedule updates themselves: PWA manifest `update`, or the provider's own timer.
  `manifestWidget` copies `refresh` into `update`.
- **Exact gaps.** They snap to named spacings, and hosts choose the pixels.
- **True baseline alignment** (we use bottom alignment), and **centred range labels** (labels are
  left-aligned at their position).
- **Stat tones**, because FactSet values can't be coloured.
- **Line charts in standard cards.** They are drawn as bars, unless `teams` is on.
- **`Run` actions**, and SF Symbol icon names.
- **`Html`**, which can never be drawn in a card. It becomes a snapshot image if the host provides
  one, otherwise its text.
- **`Vector`**, because cards have no vector graphics (an SVG `data:` URI isn't allowed in an
  `Image`, and nothing here can rasterize it headlessly). It becomes a snapshot image if the host
  provides one (`snapshot`), otherwise its accessibility label as text, or nothing.
- **Chart series beyond the first, `xLabels`, `yAxis`, `threshold`** in standard cards (Teams line
  charts keep the series and labels).

Going back (card → IR), the round trip IR → card → IR keeps:

- every text
- stack directions and nesting
- `justify`, and `align` other than `start`
- Range spans, marker and labels, to 4 decimals
- List items and actions
- Gauge values and tones
- Chart points (normalised to 0–1, since bars only keep relative heights)
- Stat label, value and delta
- Badge labels and tones
- Button labels and actions

It loses what this section lists, plus explicit `align: "start"`, Gauge `variant` and the widget
id and size. `test/helpers.ts#expectedAfterRoundTrip` spells this out. The round-trip tests compare
the whole widget against it: the sun widget at all three sizes, and a synthetic widget with every
node kind, in both bar modes.

## Version notes

- **1.5 is the target.** Windows widget samples use 1.5 and 1.6, the PWA widget docs use 1.5, and
  Teams supports 1.5. What we use, and the version that introduced it:
  - 1.1: `selectAction`, `verticalContentAlignment`, `height`, px column widths
  - 1.2: `ActionSet`, Column `style`, `minHeight`, `fallback`, `fontType`, `data:` image URIs,
    `Action.ToggleVisibility`
  - 1.4: `Action.Execute`
  - 1.5: `TextBlock.style: "heading"`, `isEnabled` on actions
- **1.6 adds:**
  - card `metadata`
  - input `labelPosition` / `labelWidth` / `inputStyle`
  - `Input.ChoiceSet` `choices.data` (`Data.Query`)
  - `Media.captionSources`
  - `Refresh.expires`

  None of these apply to an output-only widget, so `version: "1.6"` only changes the version string.
  The output validates against both schemas.
- **Teams-only elements**, outside the official schemas:
  - `Chart.*`: donut, pie, gauge, line, vertical, grouped and horizontal bar
  - `ProgressBar`, `ProgressRing`, `Badge`, `Icon`, …

  Teams documents its charts on card version 1.5. We use them only behind `teams: true`, always
  with a `fallback`, so other hosts degrade to the standard approximation. The tests check that
  replacing each Teams element by its fallback yields a card valid against the 1.5 schema.
- **Outlook Actionable Messages** treat every TextBlock as Markdown and say to escape Markdown
  characters, so `TextBlock` text is escaped. Escaping only happens where the text would actually
  format: `*x*`, `_x_`, `[a](b)`, backticks, `~~`, and leading `-`/`+`/`*`/`#`/`1.`. Renderers
  without a Markdown processor (the JS SDK without markdown-it) would show the backslashes.
  - Outlook **does not support `Action.Submit`**: such buttons are hidden. Use `prompt: "execute"`
    if your Outlook integration handles Universal Actions; this is not verified here.
  - Outlook has its own `Action.Http`, which we neither emit nor read.

## Templates: Windows 11 widgets and PWA widgets

Both hosts take an Adaptive Cards template and a data payload, and expand `${…}` bindings
themselves.

`sourceTemplate(source, data)` renders each of the source's sizes. It replaces every text, URL and
data-dependent number with a `${key}` binding, which moves into `data`; the layout stays in the
template. With more than one size, each size is a Container shown by
`$when: ${$host.widgetSize == '<size>'}` and scoped with `$data: ${<size>}`:

```json
{
  "type": "AdaptiveCard", "version": "1.5", "fallbackText": "Sunrise & Sunset",
  "body": [
    { "type": "Container", "$when": "${$host.widgetSize == 'small'}", "$data": "${small}", "height": "stretch",
      "items": [{ "type": "TextBlock", "text": "${text0}", "isSubtle": true }, "…"] },
    { "type": "Container", "$when": "${$host.widgetSize == 'medium'}", "$data": "${medium}", "…": "…" },
    { "type": "Container", "$when": "${$host.widgetSize == 'large'}", "$data": "${large}", "…": "…" }
  ]
}
```

```json
{ "small": { "text0": "Sunset", "text1": "4:42", "text2": "PM", "w0": 3000, "bar0": "data:image/png;base64,…", "…": "…" },
  "medium": { "…": "…" }, "large": { "…": "…" } }
```

Two properties are tested:

- Expanding the template with `adaptivecards-templating` for each `$host.widgetSize` gives exactly
  the card `toCard` makes for that size (apart from element ids), and that card is valid against
  the schema.
- For the sun widget, the template is identical at four different times of day and year. Only the
  data changes, so a provider can keep the template and send new data.

The template stays fixed as long as the view's structure does (the same number of list rows, range
segments, …). `widgetTemplate(widget)` does the same for one already-built widget, without `$when`.

### Windows 11 widget provider (Windows App SDK)

Declare the sizes in the provider's package manifest (`<Capability><Size Name="small" /> …`). Then
send the template and data from your `IWidgetProvider`:

```csharp
// template.json / data.json: from sourceTemplate(source, data), serialised with JSON.stringify
var options = new WidgetUpdateRequestOptions(widgetId) {
    Template = templateJson,   // same every time for a given view structure
    Data = dataJson,           // refreshed on your timer (e.g. the source's refresh seconds)
};
WidgetManager.GetDefault().UpdateWidget(options);

public void OnActionInvoked(WidgetActionInvokedArgs args) {
    if (args.Verb == "omniwidget.prompt") {
        // args.Data is the action's data JSON: { "omniwidget": "prompt", "text": "…" }
    }
}
```

The Widgets Board supplies `$host.widgetSize` (and `hostTheme`, `isSettingsPayload`, …). The
template picks its size from it, so `OnWidgetContextChanged` (a resize) needs no new template.

When `$host.isUserContextAuthenticated` is false, only `Action.OpenUrl` works. Prompt buttons then
do nothing, so check that flag before relying on them.

Widgets Board design guidance asks for 1 touch target on small, 2–3 on medium and 3–4 on large.
Lists with an action on every row can exceed that.

### PWA manifest widget (Microsoft Edge, Windows 11)

Generate `widgets/sun-template.json` and `widgets/sun-data.json` from `sourceTemplate(...)` (refresh
the data file or endpoint on your schedule), and add the widget to the web app manifest.
`manifestWidget(source, { template, data, screenshots })` returns this entry:

```json
{
  "name": "Sunrise & Sunset",
  "widgets": [
    {
      "name": "Sunrise & Sunset",
      "description": "Sunrise & Sunset",
      "tag": "sunrise-sunset",
      "template": "sunrise-sunset",
      "ms_ac_template": "widgets/sun-template.json",
      "data": "widgets/sun-data.json",
      "type": "application/json",
      "screenshots": [{ "src": "widgets/sun-screenshot.png", "sizes": "600x400", "label": "Sunrise & Sunset widget" }],
      "auth": false,
      "update": 60
    }
  ]
}
```

`template` is required, but Edge currently uses only `ms_ac_template`. `screenshots` is required.

The service worker does the rendering and the updates:

```js
const render = async (widget) => {
  const template = await (await fetch(widget.definition.msAcTemplate)).text()
  const data = await (await fetch(widget.definition.data)).text()
  await self.widgets.updateByTag(widget.definition.tag, { template, data })
}
self.addEventListener("widgetinstall", (e) => e.waitUntil(render(e.widget)))
self.addEventListener("widgetresume", (e) => e.waitUntil(render(e.widget)))
self.addEventListener("widgetclick", (e) => {
  if (e.action === "omniwidget.prompt") { /* e.action is the Action.Execute verb */ }
})
```

PWA widgets get actions as `Action.Execute` verbs (`event.action`), and the Edge docs don't
document passing `data` to `widgetclick`. If a PWA has several prompt buttons, give it distinct
verbs; that is a possible follow-up option. Use `prompt: "execute"`, which `sourceTemplate` already
defaults to.

## Validation

`test/fixtures/` vendors the official JSON schemas 1.5.0 and 1.6.0 from `microsoft/AdaptiveCards`
(MIT; the source commit and hashes are in `test/fixtures/README.md`). The tests validate them with
Ajv (draft-06) against:

- the sun widget at every size
- the synthetic widget with every node kind, with both prompt modes and both bar modes, and with
  raster snapshots
- the expanded templates

The 1.6.0 file has two draft-03 style `"required": false` keys that Ajv refuses to compile, so the
test drops just those two keys.

Visual check: the cards were rendered with the official `adaptivecards` JS SDK (v3) in headless
Chrome at the widget sizes. They gave the expected layout: big time with a bottom-aligned period,
thin day bar with the marker and labels at their positions, the list in three columns, and bottom-
aligned chart bars. These cards have **not** been shown on a real Windows Widgets Board, in Teams
or in Outlook.

## Sources

- Adaptive Cards JSON schemas 1.5.0 and 1.6.0, `microsoft/AdaptiveCards` `main` @ `14ec47be`:
  https://github.com/microsoft/AdaptiveCards/tree/main/schemas. On 2026-12-15,
  https://adaptivecards.io/schemas/adaptive-card.json served the same definitions as 1.5.0.
- Adaptive Cards Templating language (`$data`, `$when`, `${…}`):
  https://learn.microsoft.com/en-us/adaptive-cards/templating/language, and the
  `adaptivecards-templating` npm package (used in the tests).
- Windows widgets:
  - Create a widget template (`$host.widgetSize`, `hostTheme`, `isUserContextAuthenticated`,
    `Action.Execute` → `OnActionInvoked`, version 1.6 samples):
    https://learn.microsoft.com/en-us/windows/apps/develop/widgets/widgets-create-a-template
  - Implement a widget provider (`WidgetUpdateRequestOptions.Template` / `.Data`,
    `WidgetManager.UpdateWidget`, the `<Size Name=…>` manifest):
    https://learn.microsoft.com/en-us/windows/apps/develop/widgets/implement-widget-provider-cs
  - `WidgetActionInvokedArgs` (`Verb`, `Data`):
    https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.windows.widgets.providers.widgetactioninvokedargs
  - Design fundamentals (type ramp, 16px margins, touch targets per size):
    https://learn.microsoft.com/en-us/windows/apps/design/widgets/widgets-design-fundamentals
- PWA widgets (manifest `widgets`, `ms_ac_template`, `self.widgets`, `widgetclick`):
  https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/how-to/widgets
- Teams:
  - Charts in Adaptive Cards (`Chart.*`, card version 1.5):
    https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/charts-in-adaptive-cards.
    The `Chart.Gauge` segment field is shown as `size` in the examples but `value` in the table; we
    don't emit `Chart.Gauge`.
  - The `@microsoft/teams.cards` reference for `Badge` (style
    Default/Subtle/Informative/Accent/Good/Attention/Warning, appearance Filled/Tint) and
    `ProgressBar` (value, max, color Accent/Good/Warning/Attention):
    https://learn.microsoft.com/en-us/javascript/api/teams-sdk-typescript/@microsoft/teams.cards/badge
- Outlook Actionable Messages (Markdown in every TextBlock, no `Action.Submit`, `Action.Http`):
  https://learn.microsoft.com/en-us/outlook/actionable-messages/adaptive-card
