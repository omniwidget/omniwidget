# IR reference

Defined with Effect Schema in `packages/core/src/Ir.ts` and mirrored for Swift
in `apps/swift-render/Sources/OmniWidgetUI/IR.swift`. Every node is a tagged
object (`_tag`). Optional fields are left out, never `null`.

## Widget

| Field | Type | Notes |
|---|---|---|
| `id` | non-empty string | |
| `title` | string | |
| `size` | `"small" \| "medium" \| "large" \| "wide"` | 170×170, 364×170, 364×382, 540×170 points |
| `appearance?` | `{ background?, foreground? }` | CSS colors |
| `refresh?` | number > 0 | seconds |
| `relevance?` | Fraction | how much the widget matters right now; WidgetKit Smart Stacks rotate the most relevant to the top (`TimelineEntry.relevance`). Other surfaces ignore it. Absent: no opinion |
| `state?` | StateVar[] | widget-local state; names unique (see [State](#state)) |
| `root` | Node | |

## Shared types

- **Tone**: `default`, `muted`, `accent`, `success`, `warning`, `danger`
- **Action**: `{ _tag: "OpenUrl", url }`, `{ _tag: "Prompt", text }`, `{ _tag: "Run", command }`,
  `{ _tag: "SetState", name, op: "set" | "inc" | "dec" | "toggle", value? }`
- **Fraction**: finite number from 0 to 1

## Nodes

| Node | Fields |
|---|---|
| **Stack** | `direction: "vertical" \| "horizontal"`, `gap?`, `align?: "start" \| "center" \| "end" \| "baseline"`, `justify?: "start" \| "between" \| "end"`, `when?: { name, equals }`, `children: Node[]` |
| **Text** | `text`, `style?: "display" \| "title" \| "headline" \| "body" \| "caption" \| "mono"`, `tone?` |
| **Stat** | `label`, `value`, `delta?`, `tone?` |
| **Gauge** | `label?`, `value: Fraction`, `variant?: "ring" \| "bar"`, `tone?` |
| **Chart** | `kind: "line" \| "bar" \| "area"`, `label?`, `points: (number \| null)[]`, `name?`, `tone?`, `series?: { name?, points, tone? }[]` (at most 7), `xLabels?: string[]`, `yAxis?: boolean`, `threshold?: { value, label?, tone? }`, `min?`, `max?` (see [Charts](#charts)) |
| **List** | `items: { title, subtitle?, accessory?, icon?, action? }[]`, `page?: { name, size }` |
| **Range** | `spans: { from: Fraction, to: Fraction, emphasis: "low" \| "high" }[]`, `marker?: Fraction`, `labels?: { at: Fraction, text }[]` |
| **Image** | `src`, `alt?` |
| **Badge** | `label`, `tone?` |
| **Button** | `label`, `action: Action` |
| **Vector** | `viewBox: [x, y, width, height]`, `width?`, `height?` (points), `label?`, `items: (Path \| Text)[]` (at most 400) — see [Vector](#vector) |
| **Html** | `html` — web content kept as markup |
| **Raster** | `of: Node` — draw `of` as a snapshot image |

## Charts

`points` is the primary series; `series` adds more, drawn after it (lines and
areas on top of each other, bars grouped side by side). Only `kind` and
`points` are required, so charts written before the other fields existed are
unchanged. The geometry is shared by every renderer:

- **Range**: `min` and `max` when given; else lines and areas span their
  lowest to highest value (all series and the threshold), bars span
  `min(0, lowest)` to `max(1, highest)`. A flat range is widened by 1.
- **Plot**: 40 points high. In a 100 × 30 box stretched over it, the lowest
  value is at 29 and the highest at 1; bars and areas reach down to 30, so a
  zero-value bar is still a thin sliver. Bar `i` of `n` (series `j` of `k`)
  starts at `i·100/n + 1 + j·(100/n − 2)/k`; points of a line are at
  `i·100/(n − 1)`. `null` breaks a line or area and leaves out a bar.
- **Colours**: a series' `tone`, else the foreground, then the foreground at
  45% and 25% opacity. The threshold is dashed, in its tone (default `muted`).
- **Labels**: `xLabels` sit under the plot, centred on their point or bar; the
  first hugs the left edge and the last the right. `yAxis` adds gridlines at
  the lowest, middle and highest value with their values on the right
  (`12`, `12.5`, `12.3k`, `3.4M`). The threshold's label sits at the right,
  above the rule, or below it when the rule is near the top.
- **Legend**: when there are two or more series and one has a `name`, next to
  the chart's `label`.

## Vector

Vector graphics in a normalized, validated form: no markup, nothing to
interpret. The HTML dialect produces it from an `<svg>` in the safe subset
([html-dialect.md](html-dialect.md#vector-graphics)); `packages/core/src/Svg.ts`
does all the parsing, so renderers only draw paths and text.

```json
{ "_tag": "Vector", "viewBox": [0, 0, 24, 24], "width": 20, "height": 20, "label": "Clear",
  "items": [
    { "_tag": "Path", "d": "M 16.5 12 C 16.5 14.485 14.485 16.5 12 16.5 C … Z", "fill": { "_tag": "Color", "color": "#ffc93c" } },
    { "_tag": "Path", "d": "M 12 2.5 L 12 4.5 M 12 19.5 L 12 21.5",
      "stroke": { "_tag": "Tone", "tone": "default" }, "strokeWidth": 2, "lineCap": "round" },
    { "_tag": "Text", "text": "72%", "x": 21, "y": 24.5, "size": 9, "weight": 600, "anchor": "middle",
      "fill": { "_tag": "Tone", "tone": "default" } }
  ] }
```

| Type | Fields |
|---|---|
| Vector | `viewBox: [x, y, w, h]` (w, h > 0); `width?`, `height?` in points — with one, the other follows the aspect ratio; with neither, it fills the available width; `label?` (accessibility); `items` drawn in order, scaled to fit the frame and centred (SVG's `xMidYMid meet`) and clipped to it |
| Path | `d`; `fill?`, `fillOpacity?`, `fillRule?: "nonzero" \| "evenodd"`; `stroke?`, `strokeOpacity?`, `strokeWidth?` (default 1), `lineCap?: "butt" \| "round" \| "square"`, `lineJoin?: "miter" \| "round" \| "bevel"`, `miterLimit?` (default 4), `dash?: number[]`, `dashOffset?`. No `fill` means not filled, no `stroke` not stroked |
| Text | `text` (one line, ≤ 200 characters), `x`, `y`, `size`, `weight?` (100–900), `anchor?: "start" \| "middle" \| "end"`, `baseline?: "alphabetic" \| "middle" \| "hanging"` (where `y` is), `fill?`, `fillOpacity?`, `transform?: [a, b, c, d, e, f]`; the system font |
| Paint | `{ _tag: "Color", color: "#rrggbb" \| "#rrggbbaa" }`, `{ _tag: "Tone", tone }` where `tone` is a Tone or `"background"` (`default` is the foreground, which is what `currentColor` becomes), `{ _tag: "Linear", x1, y1, x2, y2, stops }`, `{ _tag: "Radial", cx, cy, r, stops }` |
| Stop | `offset` (0–1, non-decreasing), `color` (Color or Tone), `opacity?` — 1 to 16 stops |

`d` is normalized path data: absolute `M x y`, `L x y`, `Q x1 y1 x y`,
`C x1 y1 x2 y2 x y` and `Z`, separated by single spaces, numbers as plain
decimals (at most 3 places), starting with `M`; at most 64 KiB in all.
Coordinates are in viewBox units with every transform already applied;
gradient coordinates too. Tone colours are the same as everywhere else, so a
vector that uses tones and `currentColor` follows the widget's palette.

## State

Widgets can page, switch tabs and show or hide sections without scripts.
Three small pieces do it, all keyed by a state variable's name:

| Piece | Where | Meaning |
|---|---|---|
| `state` | `Widget` | The variables, each with a default and a **finite domain** |
| `when: { name, equals }` | `Stack` | Draw the stack only while `name == equals` |
| `page: { name, size }` | `List` | Draw only items `[v × size, (v + 1) × size)`, where `v` is number variable `name` |
| `SetState { name, op, value? }` | `Action` (buttons, list items) | `set` to `value`; `inc` / `dec` by one, clamped to the bounds (for strings: the next or previous option; never wraps); `toggle` a boolean |

A variable is one of:

```json
{ "name": "page", "type": "number",  "default": 0, "min": 0, "max": 3 }
{ "name": "tab",  "type": "string",  "default": "day", "options": ["day", "week"] }
{ "name": "more", "type": "boolean", "default": false }
```

Names are letters, digits and `_` (not starting with a digit). Numbers are
integers; a number variable has at most 64 values and a string variable at
most 64 options. Conditions on undeclared variables never hold, and paging by
an undeclared variable shows the first page. State is per widget instance,
local and ephemeral: no network, no agent, and hosts may forget it on reload.
Values that stop being valid after a refresh (a list got shorter) are clamped
or reset to the default.

The semantics live in one place, `packages/core/src/State.ts` (mirrored as
`WidgetState` in Swift): `domain`, `normalize`, `apply`, `isNoop`, `holds`,
and `resolve(widget, values)`, which turns a stateful widget into a plain one
with the given values (default: the defaults). Swift adds `isSelected` and
`pageRange`, used by every SwiftUI host (companion panels, owrender, the
WidgetKit extension). Both sides are tested against the same cases,
`packages/core/test/fixtures/state/cases.json` (`bun test packages/core`,
`swift test` in `apps/swift-render`).

```json
{ "_tag": "Stack", "direction": "horizontal", "children": [
  { "_tag": "Text", "text": "Next 2 weeks", "style": "headline" },
  { "_tag": "Button", "label": "‹", "action": { "_tag": "SetState", "name": "page", "op": "dec" } },
  { "_tag": "Button", "label": "›", "action": { "_tag": "SetState", "name": "page", "op": "inc" } }
]},
{ "_tag": "List", "page": { "name": "page", "size": 4 }, "items": [ … 14 days … ] }
```

### Why this design

The constraint is the weakest surface. WidgetKit can't run code in a widget:
a button can only run an App Intent, which stores something and reloads the
timeline, and then the widget is drawn again from scratch. Raycast widgets get
callback actions and React state. Adaptive Cards hosts can only flip
`isVisible` on elements with `Action.ToggleVisibility` (or send a verb to the
host). The web can do anything. So:

- **Values, not code.** State is a few named values and four operations. No
  expressions, so nothing to evaluate safely, and every surface implements the
  same `apply` (which is a dozen lines in TypeScript and in Swift).
- **Finite domains.** Requiring bounds for numbers and options for strings
  means every state can be enumerated. That gives every surface two
  equivalent strategies: *re-render* with new values (SwiftUI, WidgetKit via
  App Intents, Raycast `useState`, Adaptive Cards `Action.Execute`), or
  *pre-render* every branch and switch between them (web radio inputs and CSS,
  Adaptive Cards `ToggleVisibility`). Without bounds, the second strategy and
  disabled ‹ › buttons at the ends would be impossible.
- **Equality conditions on stacks only.** `when` on `Stack` (the dialect wraps
  any other element in a one-child stack) keeps one optional field in one
  place, maps to `if` in SwiftUI, to `isVisible` on a Container in Adaptive
  Cards, and to a hidden `div` on the web. Tabs are one `when` per value;
  toggles are `when … equals: true`. We considered a `Switch` node with cases:
  it's the same power with a new node kind every renderer must learn.
- **Paging as a List field.** Paging is the most common case and has data
  driven length; the dialect derives the variable's `max` from the list, so
  authors and templates don't count pages. Slicing a list is trivial
  everywhere.
- **Static surfaces lose nothing important.** `resolve(widget)` draws the
  defaults and drops state buttons, so a snapshot or a surface without state
  shows a sensible first page.

## Example

The small Sunrise & Sunset widget:

```json
{
  "id": "sunrise-sunset",
  "title": "Sunrise & Sunset",
  "size": "small",
  "appearance": { "background": "#A7CDEF", "foreground": "#11243B" },
  "refresh": 60,
  "root": {
    "_tag": "Stack", "direction": "vertical", "justify": "between",
    "children": [
      { "_tag": "Stack", "direction": "vertical", "gap": 0, "children": [
        { "_tag": "Text", "text": "Sunset", "style": "body", "tone": "muted" },
        { "_tag": "Stack", "direction": "horizontal", "gap": 6, "align": "baseline", "children": [
          { "_tag": "Text", "text": "4:42", "style": "display" },
          { "_tag": "Text", "text": "PM", "style": "headline" }
        ]}
      ]},
      { "_tag": "Range",
        "spans": [
          { "from": 0.3, "to": 0.7188, "emphasis": "low" },
          { "from": 0.3229, "to": 0.6958, "emphasis": "high" }
        ],
        "marker": 0.4861 },
      { "_tag": "Text", "text": "8h 57m of day", "style": "body", "tone": "muted" }
    ]
  }
}
```

## Using it from code

```ts
import { Schema } from "effect"
import { Ir } from "@omniwidget/core"

const widget = Schema.decodeUnknownSync(Ir.Widget)(json)       // validate
const encoded = Schema.encodeSync(Ir.Widget)(widget)           // to JSON
const jsonSchema = Schema.toJsonSchemaDocument(Ir.Widget)      // for agent tools
```

## Changing the IR

The IR is the contract between every adapter. When you add a node or field:

1. Add it to `Ir.ts` (Schema and the `Node` type).
2. Teach the HTML dialect to produce it (`HtmlDialect.ts`) and document it in
   [html-dialect.md](html-dialect.md).
3. Draw it in every renderer (`packages/web`, `apps/swift-render`), or leave it
   out of that renderer's `capabilities` so it falls back to a snapshot.
   Fields that aren't nodes (like `when`, `page`, `state`) can't fall back:
   renderers that don't implement them should draw `State.resolve(widget)`
   (or the equivalent for the new field).
4. Mirror it in `IR.swift`.
5. Add it to this page.
