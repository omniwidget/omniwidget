# The HTML dialect

Agents (and people) write widgets as ordinary semantic HTML. The parser
(`packages/core/src/HtmlDialect.ts`) reads what each element *means* and turns
it into [IR nodes](ir.md). There's nothing to learn beyond normal HTML plus a
few `data-` attributes and a handful of `ow-` elements.

## Root

```html
<ow-widget title="Sunrise & Sunset" size="medium" refresh="60"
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
| any element with `data-chart="line\|bar" data-points="3,5,,8"` | Chart (empty entries are gaps) |
| `<img src alt>` | Image |
| `<mark data-tone>` | Badge |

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
item tappable.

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

Any other element — `<svg>`, `<canvas>`, `<script>`, custom elements, tables —
is kept whole as an **Html** node with its original markup. Web surfaces show
it; native surfaces show a snapshot of it (see [Renderers](renderers.md)).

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
