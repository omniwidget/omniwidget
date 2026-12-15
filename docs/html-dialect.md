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

On `<button>` and `<a>` an action makes a Button; on `<li>` it makes the list
item tappable.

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
