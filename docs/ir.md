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
| **Chart** | `kind: "line" \| "bar"`, `label?`, `points: (number \| null)[]` |
| **List** | `items: { title, subtitle?, accessory?, icon?, action? }[]`, `page?: { name, size }` |
| **Range** | `spans: { from: Fraction, to: Fraction, emphasis: "low" \| "high" }[]`, `marker?: Fraction`, `labels?: { at: Fraction, text }[]` |
| **Image** | `src`, `alt?` |
| **Badge** | `label`, `tone?` |
| **Button** | `label`, `action: Action` |
| **Html** | `html` — web content kept as markup |
| **Raster** | `of: Node` — draw `of` as a snapshot image |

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
`WidgetState` in Swift): `domain`, `normalize`, `apply`, `isNoop`, and
`resolve(widget, values)`, which turns a stateful widget into a plain one with
the given values (default: the defaults).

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
