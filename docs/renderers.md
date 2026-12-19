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
kind, including `Html` and `Vector`.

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
  fonts with monospaced digits, shapes for gauges (a capsule bar, or a ring
  with the percentage inside), Swift Charts for charts, a `Canvas` for
  vector graphics and a custom `RangeView` for ranges. (`ProgressView` isn't used: `ImageRenderer` doesn't draw it.) The same views will back the companion app
  and a WidgetKit extension.
- **owrender** — a command-line tool: `owrender widget.json out.png [scale] [state-json]`.
  It renders with `ImageRenderer`, so the PNG is exactly what SwiftUI draws.

```sh
(cd apps/swift-render && swift build -c release)
apps/swift-render/.build/release/owrender out/sun-large.json out/sun-large.png 2
```

`Html` and `Raster` nodes are drawn from a snapshot PNG when the host sets
`owRasterDirectory` (see below), else as a placeholder (`Raster` falls back
to drawing its content). `owrender` finds widgetd's raster directory next to
the JSON by itself.

## Shared layout rules

Both renderers follow the same rules, so one source looks the same on each:

- A **vertical stack** without `align` fills the width; with `align` it hugs
  its content. A **horizontal stack** hugs its content unless `justify` is
  `between` or `end`, when it fills the width to spread its children.
- A horizontal stack is only as tall as its tallest child, and without
  `align` it centres its children vertically (SwiftUI's `HStack` default).
  Badges, buttons and rings never stretch to the row's height. A row at the
  top level of a widget sits at the top; it doesn't fill the widget.
- Inside a row, bar gauges, charts, ranges and lists take the remaining width;
  text, badges, buttons, rings and nested rows keep their natural size.
- Text never wraps: it truncates with an ellipsis, list cells included. Text
  in a column is never wider than the column, so it truncates instead of
  running into its neighbour (e.g. an end-aligned column next to a time).
- A **line or area chart** is scaled between its lowest and highest point; a
  **bar chart** stands on zero. Both renderers use the geometry in
  [Charts](ir.md#charts), so a zero-value bar is a thin sliver on both.
- A **vector** with a width and height has that size and keeps it in rows;
  without one it fills the width it gets, keeping its aspect ratio.
- A **ring gauge** is 44 pt with its percentage inside and its label below.

`bun run render` (`scripts/render.ts`) draws every registered widget in every
size through both renderers — `gallery.html` plus a PNG per widget and size —
so a layout change can be checked across all of them at once.
`bun test packages/web` measures the row cases above in headless Chrome
(skipped when Chrome isn't installed).

## Charts and vector graphics

Both are drawn natively, so they need no snapshot.

**Charts.** SwiftUI draws them with Swift Charts (`Chart.swift`): `LineMark`,
`AreaMark` and `RectangleMark` (bars, so they can stand on an explicit
baseline), `RuleMark` for gridlines and the threshold, with fixed scales and
hidden axes so the marks land exactly where the web puts them; the legend, x
labels, y values and threshold label are plain SwiftUI around the chart. The
web draws the same marks in a `100 × 30` SVG and lays the labels out with
CSS. Line gaps (`null`) are separate `series` runs in Swift Charts and
separate polylines on the web.

**Vectors.** The IR's `Vector` is already resolved (see [Vector](ir.md#vector)),
so drawing it is small: SwiftUI (`Vector.swift`) builds a `Path` per item from
the normalized `M/L/Q/C/Z` data and fills and strokes it in a `Canvas`
(gradients as `GraphicsContext` shadings in viewBox units, text as resolved
`Text` placed by its anchor and baseline), scaled to fit and centred, with the
label as the accessibility label. It builds for macOS and iOS and works in
`ImageRenderer` and WidgetKit. The web writes a fresh `<svg>` from the IR:
numbers, escaped text and colours only, gradient ids unique on the page,
tones as `var(--fg)`, `var(--bg)`, `color-mix(…)` or the tone colours.

| Surface | Vector | Chart (series, area, labels, axis, threshold) |
|---|---|---|
| Web | native `<svg>` written from the IR | native SVG + CSS, everything |
| SwiftUI (owrender, companion, macOS and iOS widgets) | native `Canvas` | Swift Charts, everything |
| Raycast | dropped, reported in `losses` with its label | one line chart per series; bar/area drawn as lines; labels, axis and threshold dropped (reported) |
| Adaptive Cards | lowered to `Raster`: the host's snapshot if it has one, else the label as text, else nothing | bars of the primary series; with `teams`, `Chart.Line` with every series and the x labels |

## Widget-local state

Paging, tabs and toggles ([State](ir.md#state)) work on every surface, each
in its own native way. The rules (`apply`, clamping, disabled buttons) are
`packages/core/src/State.ts`, mirrored by `WidgetState` in Swift.

| Surface | How | Round trip? |
|---|---|---|
| Web (`packages/web`) | Pre-rendered: hidden radio inputs, `<label for>` buttons, a per-widget stylesheet | none, no JavaScript |
| SwiftUI (`WidgetView`) | Re-rendered: `@State` inside the view, or values owned by the host | none |
| WidgetKit (`apps/macos`) | Re-rendered: `Button(intent:)` runs an App Intent that stores the values and reloads the timeline | the extension process, no app or network |
| Raycast | Re-rendered: React `useState` in the generated card; state buttons are `Action`s with `onAction` | none |
| Adaptive Cards | Pre-rendered: Containers with `isVisible`, `Action.ToggleVisibility` (default); or `Action.Execute` verbs; or static | none / host |
| Static snapshots (owrender, PNG) | `State.resolve`: the defaults (or given values), state buttons hidden or disabled | — |

Buttons that would change nothing (‹ on the first page, › on the last) are
drawn disabled; a `set` button for the current value is drawn selected (filled),
which is what tabs need.

### Web

`render(widget, { state?, uid? })`. Every variable becomes a group of hidden
radio inputs, one per value, at the top of the widget; conditional content
carries `data-ow-if="<radio id>"`, and a `<style>` in the fragment hides it
while that radio isn't checked. `SetState` buttons are `<label for>` the radio
of the value they set; `inc`, `dec` and `toggle` depend on the current value,
so they are drawn once per value and each copy is shown only in its state.
This needs no script, so it works in the gallery, static pages and sandboxed
MCP Apps iframes alike. Each `render` call uses fresh ids (`ow-s<n>`), or pass
`uid` for stable output. `bun test packages/web` clicks through pages, tabs and
toggles in headless Chrome.

### SwiftUI

```swift
WidgetView(doc)                                   // keeps its own @State, buttons work
WidgetView(doc, state: values) { action, next in  // the host owns the values
    values = next                                 // e.g. persist per instance
}
```

Without `state`, the view starts at the defaults and keeps its own `@State`.
With `state`, it draws those values and calls `onSetState(action, newValues)`;
the host stores them and draws again. `owrender widget.json out.png 2
'{"page":1}'` renders a given state.

### WidgetKit

A widget can't run closures, so a host passes the values in and turns state
buttons into App Intent buttons with `\.owStateButtonWrapper`. The intent
stores the new values (in the App Group, per instance and family) and
WidgetKit reloads the timeline, which draws the widget again with them.
`apps/macos` does this (`Widgets/Intents.swift`, `Widgets/WidgetStateStore.swift`;
see [macOS widgets](macos-widgets.md#widget-local-state)); in outline:

```swift
struct SetWidgetStateIntent: AppIntent {
    static let title: LocalizedStringResource = "Change widget view"
    @Parameter(title: "Instance") var instance: String
    @Parameter(title: "Family") var family: String     // each family keeps its own values
    @Parameter(title: "Name") var name: String
    @Parameter(title: "Op") var op: String          // set | inc | dec | toggle
    @Parameter(title: "Value") var value: String?   // StateValue.stringValue, for set
    init() {}
    init(instance: String, family: String, action: SetState) {
        self.instance = instance; self.family = family
        name = action.name; op = action.op; value = action.value?.stringValue
    }
    func perform() async throws -> some IntentResult {
        let doc = try loadDocument(instance, family)               // the family's layout
        let vars = doc.state ?? []
        let parsed = vars.first { $0.name == name }.flatMap { v in value.flatMap(v.value(from:)) }
        let next = WidgetState.apply(vars, loadState(instance, family), SetState(name: name, op: op, value: parsed))
        try saveState(next, instance, family)                      // <group>/state/<instance>.<family>.json
        return .result()                                           // WidgetKit reloads the timeline
    }
}

// In the entry view:
WidgetView(doc, hosted: true, state: loadState(instance, family))
    .environment(\.owStateButtonWrapper, StateButtonWrapper { action, label in
        AnyView(Button(intent: SetWidgetStateIntent(instance: instance, family: family, action: action)) { label }.buttonStyle(.plain))
    })
```

Interactive widgets need macOS 14 / iOS 17. Keep the state keyed by instance
and normalize it on load (`WidgetState.normalize`), since a refresh can change
the IR under it. Both the macOS and iOS extensions wire `SetState` buttons
through `SetWidgetStateIntent`.

## Rasterizing (fidelity level 3)

```ts
import { Fidelity } from "@omniwidget/core"

const lowered = Fidelity.lower(widget.root, { nodes: new Set(["Stack", "Text", "Range", "Raster"]) })
const toSnapshot = lowered ? Fidelity.rasterTargets(lowered) : []
```

`rasterTargets` lists the nodes a host must snapshot (render with the web
adapter in an offscreen web view, capture a PNG) before handing the widget to a
surface that can't draw them.

Snapshots are a last resort for content with no native equivalent. Drawings
should be [vector graphics](html-dialect.md#vector-graphics) and charts
`data-chart`; both are native everywhere that can draw them, and the MCP
server warns about anything still kept as `Html`. The
convention between widgetd, the companion app and the SwiftUI renderer:

- **Targets**: every `Html` node, and every `Raster` node (snapshotting its
  `of`), that isn't inside another target (`packages/daemon/src/Raster.ts`).
- **Path**: the node's index path from the widget's root — the child
  indexes of the stacks on the way, joined with dots (`0`, `1.2`); `root`
  when the root itself is the target. Swift: `rasterPathName`.
- **Files**: `instances/<id>.<size>.raster/<path>.html` (widgetd: just that
  node through `@omniwidget/web`, with the widget's colours, on a
  transparent page, at most the widget's content box wide and high, else as
  small as its content) and `<path>.png` beside it (the host: the
  `.ow-widget` element, exactly 2x).
- **Drawing**: `WidgetView` reads `<owRasterDirectory>/<path>.png` and draws
  it at half its pixel size, shrunk to fit if needed, never enlarged. The
  directory for `<id>.<size>.json` is `<id>.<size>.raster`, and for `<id>.json`
  it is `<id>.<doc.size>.raster` (`rasterDirectory(forWidgetJSON:size:)`).

## Adding a renderer

1. Implement `OutputAdapter`: a `name`, `capabilities.nodes` (be honest —
   anything missing falls back to a snapshot) and `render(widget)`.
2. Lower with `Fidelity.lower` before rendering.
3. Register it with `Adapters.make({ output: [...] })`.
4. Render every widget (`bun scripts/render.ts out --sample`) and compare
   against the web and SwiftUI output.
