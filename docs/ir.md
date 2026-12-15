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
| `root` | Node | |

## Shared types

- **Tone**: `default`, `muted`, `accent`, `success`, `warning`, `danger`
- **Action**: `{ _tag: "OpenUrl", url }`, `{ _tag: "Prompt", text }`, `{ _tag: "Run", command }`
- **Fraction**: finite number from 0 to 1

## Nodes

| Node | Fields |
|---|---|
| **Stack** | `direction: "vertical" \| "horizontal"`, `gap?`, `align?: "start" \| "center" \| "end" \| "baseline"`, `justify?: "start" \| "between" \| "end"`, `children: Node[]` |
| **Text** | `text`, `style?: "display" \| "title" \| "headline" \| "body" \| "caption" \| "mono"`, `tone?` |
| **Stat** | `label`, `value`, `delta?`, `tone?` |
| **Gauge** | `label?`, `value: Fraction`, `variant?: "ring" \| "bar"`, `tone?` |
| **Chart** | `kind: "line" \| "bar"`, `label?`, `points: (number \| null)[]` |
| **List** | `items: { title, subtitle?, accessory?, icon?, action? }[]` |
| **Range** | `spans: { from: Fraction, to: Fraction, emphasis: "low" \| "high" }[]`, `marker?: Fraction`, `labels?: { at: Fraction, text }[]` |
| **Image** | `src`, `alt?` |
| **Badge** | `label`, `tone?` |
| **Button** | `label`, `action: Action` |
| **Html** | `html` — web content kept as markup |
| **Raster** | `of: Node` — draw `of` as a snapshot image |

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
4. Mirror it in `IR.swift`.
5. Add it to this page.
