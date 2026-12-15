# omniwidget

**Write a widget once. Show it natively everywhere.**

omniwidget turns one widget source — a little semantic HTML plus a data loader —
into real native widgets on every surface: SwiftUI (macOS desktop widgets and a
companion app), Raycast widgets, Adaptive Cards (Windows, Teams), and live,
streaming previews inside agent chats over MCP Apps.

It is built for agents. Language models are fluent in HTML and it streams well,
so agents author widgets as ordinary semantic HTML. omniwidget reads the
*meaning* of that markup — `<meter>` is a gauge, `<dl>` is a set of stats,
`<ul>` is a list — into a typed intermediate representation (IR), and each
surface draws the IR with its own native components. Anything it can't
understand is kept as web content, and surfaces that can't show web content get
a snapshot image instead. Nothing is lost; it only degrades.

```
widget source ──► HTML dialect ──► IR ──► web (HTML/CSS)      chat previews, docs
 (settings,        (semantic        │  ├► SwiftUI            companion app, WidgetKit
  load, view)       HTML)           │  ├► Raycast            launcher widgets      (planned)
                                    │  └► Adaptive Cards     Windows, Teams, PWAs  (planned)
                                    └── Fidelity.lower: what a surface can't draw becomes a snapshot
```

> Status: early. The core, the HTML dialect, the web and SwiftUI renderers and
> the first dogfood widget (Sunrise & Sunset) work and are tested. The MCP
> server, Raycast, WidgetKit and Adaptive Cards adapters are next. See
> [docs/roadmap.md](docs/roadmap.md).

omniwidget is an independent project. It is not affiliated with or endorsed by
Anthropic, Raycast, Apple, Microsoft or Google.

## Quick start

Requirements: [Bun](https://bun.sh) 1.4+, and for native rendering macOS 14+
with Swift 6 (Xcode or the command line tools).

```sh
bun install
bun test                                   # core + widget tests
bun run typecheck

# native renderer (once)
(cd apps/swift-render && swift build -c release)

# build the Sunrise & Sunset widget in every size through both renderers
bun scripts/render.ts out
open out/sun.html                          # web adapter
open out/sun-large-swiftui.png             # SwiftUI adapter
```

## A widget in 20 lines

```ts
import { Clock, Effect, Schema } from "effect"
import type { Source } from "@omniwidget/core"

export const Uptime: Source.WidgetSource<{ host: string }, { up: number }> = {
  id: "uptime",
  title: "Uptime",
  sizes: ["small"],
  refresh: 60,
  config: Schema.Struct({ host: Schema.String }),
  defaults: { host: "example.com" },
  load: () => Effect.succeed({ up: 0.9993 }),
  view: (d, size) => `
    <ow-widget background="#0f172a" foreground="#e2e8f0">
      <p data-tone="muted">Uptime</p>
      <h2>${(d.up * 100).toFixed(2)}%</h2>
      <meter value="${d.up}" aria-label="30-day uptime"></meter>
    </ow-widget>`
}
```

`Source.build(Uptime, "small")` gives you a validated `Widget`; hand it to any
output adapter.

## Documentation

| Guide | What it covers |
|---|---|
| [Architecture](docs/architecture.md) | The four adapter axes, the IR, fidelity levels, data flow |
| [HTML dialect](docs/html-dialect.md) | Every element and attribute agents can write, and what it becomes |
| [IR reference](docs/ir.md) | Every node, field and constraint, with JSON examples |
| [Writing a widget](docs/writing-a-widget.md) | Settings, loaders, per-size views, testing — using the sun widget |
| [Renderers](docs/renderers.md) | The web and SwiftUI adapters, sizes, theming, rasterizing |
| [Adapters & protocols](docs/adapters.md) | Which formats and surfaces we support or plan to, and why |
| [Dogfood log: Sunrise & Sunset](docs/dogfood-sunrise-sunset.md) | Building a real widget with omniwidget: what broke, what we added |
| [Roadmap](docs/roadmap.md) | What works today, what's next, open questions |

## Repository layout

```
packages/core        IR (Effect Schema), HTML dialect, fidelity, adapters, widget sources
packages/web         web output adapter: IR → HTML/CSS
apps/swift-render    SwiftUI output adapter (library) + owrender CLI (IR JSON → PNG)
widgets/sun          Sunrise & Sunset, the first dogfood widget
scripts/render.ts    builds a widget in every size through every renderer
scripts/site.ts      builds the documentation site from docs/ (and runs widgets live in it)
docs/                the documentation (the site is generated from it)
```

## Built with

TypeScript on [Effect 4](https://effect.website) (Schema for the IR and
validation, services for adapters), [htmlparser2](https://github.com/fb55/htmlparser2)
for streaming-tolerant HTML parsing, SwiftUI for native rendering, and Bun.

## License

MIT
