# The HTML dialect

Agents (and people) write widgets as ordinary semantic HTML. The parser
(`packages/core/src/HtmlDialect.ts`) reads what each element *means* and turns
it into [IR nodes](ir.md). There's nothing to learn beyond normal HTML plus a
few `data-` attributes and a handful of `ow-` elements.

## Root

```html
<ow-widget title="Sunrise & Sunset" size="medium" refresh="60" relevance="0.3"
           background="#A7CDEF" foreground="#11243B">
  …
</ow-widget>
```

| Attribute | Becomes | Notes |
|---|---|---|
| `id` | `Widget.id` | defaults to the source id |
| `title` | `Widget.title` | shown by hosts in galleries and settings |
| `size` | `Widget.size` | `small`, `medium` (default), `large`, `wide` |
| `refresh` | `Widget.refresh` | seconds, positive |
| `relevance` | `Widget.relevance` | 0–1, how much the widget matters right now (WidgetKit Smart Stacks rotate the most relevant to the top); clamped to 0–1, left out when empty or not a number. Templatable: `relevance="{{score}}"` |
| `background`, `foreground` | `Widget.appearance` | CSS colors; muted text is derived from the foreground |

Without `<ow-widget>`, the whole document is the root.

## Text

| Element | Node | Style |
|---|---|---|
| `<h1>`, `<h2>` | Text | `title` |
| `<h3>`, `<h4>`, `<strong>`, `<b>` | Text | `headline` |
| `<p>`, `<span>`, loose text | Text | `body` |
| `<small>` | Text | `caption` |
| `<code>` | Text | `mono` |

Any text element takes `data-style="display|title|headline|body|caption|mono"`
to override, and `data-tone="default|muted|accent|success|warning|danger"`.

```html
<p data-tone="muted">Sunset</p>
<span data-style="display">4:42</span>
```

## Layout

`<div>`, `<section>`, `<header>`, `<footer>`, `<main>`, `<article>`, `<aside>`
and `<nav>` become a **Stack**.

| Attribute | Values | Default |
|---|---|---|
| `data-direction` | `vertical`, `horizontal` | `vertical` |
| `data-gap` | number (points) | 8 |
| `data-align` | `start`, `center`, `end`, `baseline` (cross axis) | rows: `center` (like SwiftUI's `HStack`); columns: `start` |
| `data-justify` | `start`, `between`, `end` (main axis) | `start` |

```html
<div data-direction="horizontal" data-justify="between" data-align="start">
  <div>…left column…</div>
  <div data-align="end">…right column, right-aligned…</div>
</div>
```

A stack with a single child collapses into that child.

## Data elements

| Markup | Node |
|---|---|
| `<meter value min max aria-label data-variant="ring">` | Gauge (value scaled to 0–1) |
| `<progress value max>` | Gauge |
| `<dl><dt>Label</dt><dd data-delta="+2%" data-tone="success">98%</dd></dl>` | one Stat per `dt`/`dd` pair |
| `<ul>` / `<ol>` of `<li>` | List; inside each `li`, `<small>` is the subtitle; `data-accessory`, `data-icon`, and action attributes on the `li` |
| any element with `data-chart="line\|bar\|area" data-points="3,5,,8"` | Chart (empty entries are gaps; [more below](#charts)) |
| `<svg viewBox …>` with only shapes, paths, text and gradients | Vector ([below](#vector-graphics)) |
| `<img src alt>` | Image |
| `<mark data-tone>` | Badge |

## Charts

`data-chart` works on any element (`<figure>` reads well). Everything but the
kind and the points is optional, and older charts keep working.

```html
<figure data-chart="area" data-points="14,13,12,11,10,10,11,13" data-labels="3 PM,,,6 PM,,,9 PM,"
        data-axis aria-label="Next 8 hours"></figure>

<figure data-chart="bar" data-labels="M,T,W,T,F,S,S" data-threshold="4" data-threshold-label="All"
        data-threshold-tone="success" data-min="0" aria-label="Habits">
  <ow-series name="This week" points="3,4,2,4,0,1,3"></ow-series>
  <ow-series name="Week before" points="2,3,4,1,2,4,4" data-tone="muted"></ow-series>
</figure>
```

| Markup | Chart field | Notes |
|---|---|---|
| `data-chart="line\|bar\|area"` | `kind` | an area is a line with the space under it filled |
| `data-points="3,5,,8"` | `points` | the primary series; empty entries are gaps |
| `data-name`, `data-tone` | `name`, `tone` | legend name and colour of the primary series |
| `<ow-series name points data-tone>` | `series` | more series (up to 7 more): several lines or areas, or grouped bars. Without `data-points`, the first one is the primary series. A legend appears when there are two or more series and one has a name |
| `data-labels="Mon,,Wed"` | `xLabels` | one per point, empty entries are skipped; the first and last hug the edges |
| `data-axis` | `yAxis` | gridlines and the lowest, middle and highest value on the right |
| `data-threshold="80"` (+ `data-threshold-label`, `data-threshold-tone`) | `threshold` | a dashed rule, e.g. a goal or a limit |
| `data-min`, `data-max` | `min`, `max` | fix the value range (default: lines and areas span their lowest to highest value, bars start at 0) |
| `aria-label`, or the element's own text | `label` | the caption above the chart |

Series without a tone are drawn in the foreground colour, then at 45% and 25%
opacity. Charts are 40 points high, plus 15 for labels and 16 for the caption.

## Vector graphics

Icons, small illustrations and diagrams can be written as SVG. When
everything in an `<svg>` is in the subset below, it becomes a native
**Vector** node: SwiftUI and the web draw it with their own vector graphics
(a Canvas, an `<svg>` written from the IR), so it is sharp at every size,
follows the widget's colours, and needs no snapshot. Otherwise the whole
`<svg>` stays **Html** (and the MCP server's warnings name the element that
kept it there).

```html
<div data-direction="horizontal" data-gap="6">
  <svg viewBox="0 0 24 24" width="20" height="20" aria-label="Rain">
    <path d="M7.5 16h10a4.25 4.25 0 0 0 .6-8.46A6 6 0 0 0 6.6 6.7 4.7 4.7 0 0 0 7.5 16z" fill="currentColor"/>
    <path d="M8.5 18.5l-1 3M12.5 18.5l-1 3M16.5 18.5l-1 3" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round"/>
  </svg>
  <strong>Rain</strong>
</div>
```

| In the subset | Notes |
|---|---|
| `<svg viewBox width height aria-label data-tone>` | `viewBox` is required (or `width` and `height`). `width`/`height` are the size in points (px, pt, mm, em …); without them the drawing fills the width it gets, keeping its aspect ratio. `aria-label`, else a `<title>` child, is the accessibility label (`aria-hidden="true"`: none). `data-tone` sets what `currentColor` means |
| `<path d>` | all path commands: absolute and relative, H/V, S/T shorthands, arcs |
| `<rect x y width height rx ry>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>` | |
| `<g transform>`, `transform` on any shape | `translate`, `scale`, `rotate` (with a centre), `skewX`, `skewY`, `matrix` |
| `<text x y>` | one line of text in the system font: `font-size`, `font-weight`, `text-anchor`, `dominant-baseline` (`middle`/`central`, `hanging`); no `<tspan>` |
| `<linearGradient>`, `<radialGradient>`, `<stop>` | referenced as `fill="url(#id)"` or `stroke`; either units, `gradientTransform`, `href` to another gradient; pad spread only |
| `<defs>`, `<title>` | |
| fill, stroke, stroke-width, stroke-linecap, stroke-linejoin, stroke-miterlimit, stroke-dasharray, stroke-dashoffset, opacity, fill-opacity, stroke-opacity, fill-rule, color, display, visibility | as attributes or in `style`; inherited as in SVG |
| colours | hex, `rgb()`/`rgba()`, `hsl()`, CSS names, `currentColor`, and the widget's colours `var(--fg)`, `var(--bg)`, `var(--muted)`, `var(--accent)`, `var(--success)`, `var(--warning)`, `var(--danger)` — use these so the drawing follows the widget's palette (and light/dark) |

Not in the subset (the `<svg>` stays Html): `<filter>` (blur, shadows),
`<mask>`, `<clipPath>`, `<pattern>`, `<use>` and `<symbol>`, `<image>`,
`<foreignObject>`, `<style>` and classes that need it, `<script>` and event
attributes, animation, markers, `preserveAspectRatio` other than the default,
percentages for lengths, nested `<svg>`, `<tspan>`, more than 400 shapes.
Presentation-only attributes (`font-family`, `clip-rule`, `shape-rendering`,
`class`, `id`, editor metadata from Inkscape and the like) are ignored.

Parsing happens once, in TypeScript (`packages/core/src/Svg.ts`): shapes
become paths, arcs become Bézier curves, transforms and inherited styles are
resolved, gradients are moved into viewBox units, and group opacity is
multiplied into each shape (so overlapping shapes inside a translucent group
look slightly different from a browser, which composites the group first).
The IR carries only numbers, normalized path data and colours, never markup.

## Ranges

A track with highlighted spans, a marker and labels, placed by fractions 0–1
along it — day bars, timelines, progress through a window.

```html
<ow-range marker="0.486">
  <ow-span from="0.300" to="0.719" emphasis="low"></ow-span>
  <ow-span from="0.323" to="0.696" emphasis="high"></ow-span>
  <ow-label at="0.323">7:45 AM</ow-label>
  <ow-label at="0.696">4:42 PM</ow-label>
</ow-range>
```

## Actions

| Markup | Action |
|---|---|
| `<a href="…">` or `data-href` | OpenUrl |
| `data-prompt="…"` | Prompt — sends the text to the agent as if the user typed it |
| `data-run="…"` | Run — runs a command (hosts must ask before running) |
| `data-set="…"` | SetState — changes widget-local state ([below](#state-paging-tabs-toggles)) |

On `<button>` and `<a>` an action makes a Button; on `<li>` it makes the list
item tappable. In macOS widgets (WidgetKit) every action works: links and
prompts open directly, `data-set` runs an App Intent in the widget, and
`data-run` opens Omniwidget.app, which shows the command and runs it only
after the user confirms ([macOS widgets](macos-widgets.md#actions)).

## State: paging, tabs, toggles

Declare variables with `<ow-state>` (anywhere in the widget; never drawn), then
change them with `data-set` and read them with `data-show-if` and `data-page`.
No scripts: every surface implements this natively (see [State](ir.md#state)).

```html
<ow-state name="page" value="0"></ow-state>
<div data-direction="horizontal" data-justify="between">
  <h3>Next 2 weeks</h3>
  <div data-direction="horizontal" data-gap="4">
    <button data-set="page-1">‹</button><button data-set="page+1">›</button>
  </div>
</div>
<ul data-page="page" data-page-size="4">…14 items…</ul>

<ow-state name="chart" options="temp,rain" value="temp"></ow-state>
<button data-set="chart=temp">Temperature</button><button data-set="chart=rain">Rain</button>
<figure data-show-if="chart == 'temp'" data-chart="line" data-points="…"></figure>
<figure data-show-if="chart == 'rain'" data-chart="bar" data-points="…"></figure>
```

| Markup | Becomes |
|---|---|
| `<ow-state name value min max>` | number variable (integers). Without `max`, a variable that pages a list gets the list's last page as its max; otherwise it's fixed at its value. `min` defaults to 0 |
| `<ow-state name options="a,b,c" value>` | string variable; `value` defaults to the first option |
| `<ow-state name value="true\|false">` | boolean variable |
| `type="number\|string\|boolean"` | forces the type |
| `data-set="page+1"`, `"page-1"` (also `++`, `--`) | SetState `inc` / `dec` (clamped; buttons at a bound are drawn disabled) |
| `data-set="tab=week"` or `"tab='week'"`, `"page=2"` | SetState `set` (the button for the current value is drawn selected) |
| `data-set="!more"` | SetState `toggle` |
| `data-show-if="tab == 'week'"`, `"page == 0"`, `"more"`, `"!more"` | the element (as a Stack with `when`) shows only while the condition holds |
| `<ul data-page="page" data-page-size="4">` | List `page` (size defaults to 4) |

`data-set` works wherever an action does (`<button>`, `<a>`, `<li>`).
`data-show-if` is not `data-if`: `data-if` is a [template](data-sources.md)
condition on *data*, applied once when the widget is built; `data-show-if` is
a condition on *state*, switched live by the surface. Invalid declarations are
skipped; streaming works as everywhere else (a half-written `<ow-state>`
simply isn't there yet).

## Everything else

Any other element — `<canvas>`, `<script>`, custom elements, tables, an
`<svg>` outside the subset — is kept whole as an **Html** node with its
original markup. Web surfaces show it; native surfaces show a snapshot of it
(see [Renderers](renderers.md)), and surfaces without snapshots drop it.
Snapshots are a last resort: the MCP server warns about every element kept as
Html and says what to write instead (`data-chart` for charts, paths and fills
for drawings, `<dl>` or `<ul>` for tables).

## Live data

A widget can load its own data: `<ow-data>` elements declare sources and
`{{…}}` placeholders, `data-each` and `data-if` place the values. The full
reference (sources, formatters, permissions, threat model) is in
[Live data](data-sources.md).

```html
<ow-widget title="Next meetings" refresh="300">
  <ow-data name="events" source="mcp" server="calendar" tool="list_events" args='{"max":3}' select="items"
           sample='[{"title":"Standup","start":"2026-12-15T09:30:00Z"}]'></ow-data>
  <ow-data name="wx" source="http" select="current" sample='{"temperature_2m":18}'
           url="https://api.open-meteo.com/v1/forecast?latitude=52.5&longitude=13.4&current=temperature_2m"></ow-data>
  <h2>{{wx.temperature_2m | number:0}}°</h2>
  <ul><li data-each="events" data-limit="3" data-href="{{url}}">{{title}}<small>{{start | time}}</small></li></ul>
  <small data-if="!events">Nothing scheduled</small>
</ow-widget>
```

| Markup | Meaning |
|---|---|
| `<ow-data name source …>` | A data source: `http` (`url`), `shell` (`command`) or `mcp` (`server`, `tool`, `args`); plus `select`, `timeout`, `sample`. Never drawn. |
| `{{path \| formatter}}` | A value as escaped text; formatters `time`, `date`, `datetime`, `relative`, `number`, `percent`, `upper`, `lower`, `length`, `truncate`, `default` |
| `data-each="path"` (+ `data-limit`) | Repeat the element per array item |
| `data-if="path"` / `data-if="!path"` | Keep the element only if the value is non-empty / empty |

`shell` and `mcp` sources only run once the user approves them; until then
the widget shows "Needs approval". The parser itself ignores `<ow-data>`, so
a template parsed without data simply has empty values.

## Streaming

The parser accepts incomplete documents. `parse(html.slice(0, n))` always
returns a valid widget, and it only grows as `n` grows, so hosts can render
while an agent is still writing. For templates, `Declarative.preview(html)`
renders a partial document with its `sample` data; an unfinished `<ow-data>`
tag is ignored until it's complete, and an unfinished `{{…` renders as
nothing.
