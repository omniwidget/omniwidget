# Renderers

Two output adapters work today. Both draw the same IR; neither knows anything
about widgets, HTML or data sources.

## Sizes

| Size | Points | Typical surface |
|---|---|---|
| small | 170 × 170 | desktop widget, Raycast tile |
| medium | 364 × 170 | desktop widget |
| large | 364 × 382 | desktop widget |
| wide | 540 × 170 | companion app, Raycast full-width |

## Web (`packages/web`)

`render(widget)` returns an HTML fragment; put `CSS` on the page once.
`WebOutput` wraps it as an `OutputAdapter<string>` that can draw every node
kind, including `Html`.

- Theming uses two CSS variables per widget, `--bg` and `--fg`, set from
  `appearance`. Muted text, tracks and low spans are mixed from `--fg` with
  `color-mix`, so any colour pair stays coherent.
- Actions become `data-ow-open`, `data-ow-prompt` and `data-ow-run`
  attributes; the host wires them up (an MCP Apps host maps `data-ow-prompt` to
  a chat message).
- Used for chat previews, docs, and web tiles in the companion app.

## SwiftUI (`apps/swift-render`)

A Swift package with two products:

- **OmniWidgetUI** — `WidgetDocument` (a `Decodable` mirror of the IR) and
  `WidgetView`, which draws it with native SwiftUI: `HStack`/`VStack` with
  first-text-baseline alignment and spacers for `justify: between`, system
  fonts with monospaced digits, `ProgressView` for gauges, `Path` for charts and
  a custom `RangeView` for ranges. The same views will back the companion app
  and a WidgetKit extension.
- **owrender** — a command-line tool: `owrender widget.json out.png [scale]`.
  It renders with `ImageRenderer`, so the PNG is exactly what SwiftUI draws.

```sh
(cd apps/swift-render && swift build -c release)
apps/swift-render/.build/release/owrender out/sun-large.json out/sun-large.png 2
```

`Html` nodes show a placeholder in SwiftUI; hosts should lower the widget first
so those nodes arrive as rasterized images.

## Rasterizing (fidelity level 3)

```ts
import { Fidelity } from "@omniwidget/core"

const lowered = Fidelity.lower(widget.root, { nodes: new Set(["Stack", "Text", "Range", "Raster"]) })
const toSnapshot = lowered ? Fidelity.rasterTargets(lowered) : []
```

`rasterTargets` lists the nodes a host must snapshot (render with the web
adapter in an offscreen web view, capture a PNG) before handing the widget to a
surface that can't draw them. Snapshotting in the companion app is planned.

## Adding a renderer

1. Implement `OutputAdapter`: a `name`, `capabilities.nodes` (be honest —
   anything missing falls back to a snapshot) and `render(widget)`.
2. Lower with `Fidelity.lower` before rendering.
3. Register it with `Adapters.make({ output: [...] })`.
4. Render the sun widget in all sizes and compare against the web and SwiftUI
   output.
