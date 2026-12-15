# The HTML dialect

Agents (and people) write widgets as ordinary semantic HTML. The parser
(`packages/core/src/HtmlDialect.ts`) reads what each element *means* and turns
it into [IR nodes](ir.md). There's nothing to learn beyond normal HTML plus a
few `data-` attributes and three `ow-` elements.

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

## Streaming

The parser accepts incomplete documents. `parse(html.slice(0, n))` always
returns a valid widget, and it only grows as `n` grows, so hosts can render
while an agent is still writing.
