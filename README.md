# omniwidget

**Write a widget once. Show it natively everywhere.**

omniwidget turns one widget source — a little semantic HTML plus a data loader —
into real native widgets on every surface: SwiftUI (macOS desktop widgets, iOS
Home & Lock Screen widgets, and a companion app), Raycast widgets, Adaptive
Cards (Windows, Teams), and live, streaming previews inside agent chats over
MCP Apps.

It is built for agents. Language models are fluent in HTML and it streams well,
so agents author widgets as ordinary semantic HTML. omniwidget reads the
*meaning* of that markup — `<meter>` is a gauge, `<dl>` is a set of stats,
`<ul>` is a list, a simple `<svg>` is native vector paths — into a typed intermediate representation (IR), and each
surface draws the IR with its own native components. Anything it can't
understand is kept as web content, and surfaces that can't show web content get
a snapshot image instead. Nothing is lost; it only degrades.

```
widget source ──► HTML dialect ──► IR ──► web (HTML/CSS)      chat previews, docs
 (HTML + <ow-data>,  (semantic       │  ├► SwiftUI            companion app, macOS & iOS WidgetKit
  or TypeScript)      HTML)          │  ├► Raycast            launcher widgets
                                     │  └► Adaptive Cards     Windows, Teams, PWAs
                                     └── Fidelity.lower: what a surface can't draw degrades
```

Ask Claude for a widget in chat (through the MCP server) and it renders live in
the conversation while Claude writes it, then lands on your desktop as a native
widget that keeps itself up to date from HTTP, shell commands or any MCP server
you've approved.

> Status: early but end to end. See [docs/roadmap.md](docs/roadmap.md) for what
> works, what hasn't been verified in real hosts yet, and what's next.

omniwidget is an independent project. It is not affiliated with or endorsed by
Anthropic, Raycast, Apple, Microsoft or Google.

## Quick start

Requirements: [Bun](https://bun.sh) 1.4+; for native rendering, macOS 14+ with
Xcode or Swift 6.

```sh
brew install omniwidget/tap/omniwidget && omniwidget setup   # macOS CLI, companion app, skill + MCP setup
npx omniwidget@latest setup                                # configure agents via npm / bunx
./scripts/install.sh                                       # build and install macOS app, widgets, and agent from source

bun install
bun test && bun run typecheck

bun run render out --sample      # every widget, every size: out/gallery.html + SwiftUI PNGs
bun run daemon                   # widgetd: keeps widget instances built
bun run mcp                      # MCP server for Claude (see docs/mcp.md to register it)
bun run setup                    # configure detected coding agents from this checkout

(cd apps/companion && swift build -c release) && apps/companion/.build/release/omniwidget-companion
(cd apps/macos && ./build.sh install)          # Omniwidget.app + macOS widgets, with widgetd and a background agent inside (docs/macos-widgets.md)
(cd apps/ios && ./build.sh run)                # iPhone app + Home/Lock Screen widgets in iOS Simulator (docs/ios.md)
bun packages/raycast/src/generate.ts ~/omniwidget-raycast   # Raycast extension (docs/raycast.md)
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
| [Architecture](docs/architecture.md) | The adapter axes, the IR, fidelity levels, data flow |
| [HTML dialect](docs/html-dialect.md) | Every element and attribute agents can write, and what it becomes |
| [Data sources](docs/data-sources.md) | `<ow-data>`, templates, approvals and the threat model |
| [IR reference](docs/ir.md) | Every node, field and constraint |
| [Writing a widget](docs/writing-a-widget.md) | TypeScript widget sources: settings, loaders, per-size views, tests |
| [Widget catalog](docs/widgets.md) | The nine widgets that ship |
| [Renderers](docs/renderers.md) | Web and SwiftUI, shared layout rules, rasterizing |
| [MCP server](docs/mcp.md) | Tools, live preview, registering with Claude, conformance |
| [Companion app](docs/companion.md) | widgetd and the floating-panel app |
| [macOS widgets](docs/macos-widgets.md) | Omniwidget.app and its WidgetKit extension |
| [iOS](docs/ios.md) | iPhone app, Home and Lock Screen widgets, Mac sync, on-device engine |
| [Raycast](docs/raycast.md) | Mapping onto Raycast's widget templates, the generator |
| [Adaptive Cards](docs/adaptive-cards.md) | Both directions; Windows widgets, PWA widgets, Teams |
| [A2UI](docs/a2ui.md) | Google's agent-to-UI format as input |
| [Adapters & protocols](docs/adapters.md) | Every format and surface, supported or planned |
| [Dogfood log](docs/dogfood-sunrise-sunset.md) | Building the first widget: what broke, what we added |
| [Releasing](docs/releasing.md) | Going public, npm publishing, Apple signing/notarization/TestFlight |
| [Roadmap](docs/roadmap.md) | What works, what's unverified, what's next |
| [Changelog](CHANGELOG.md) | Release history |

## Repository layout

```
packages/core            IR, HTML dialect, templates and data sources, platform, widget sources
packages/web             web output adapter
packages/mcp             MCP server + MCP Apps live preview
packages/cli             unified CLI bundle (`omniwidget`)
packages/daemon          widgetd: builds instances, runs data sources, approvals
packages/raycast         Raycast mapping + extension generator
packages/adaptive-cards  Adaptive Cards in and out
packages/a2ui            A2UI input adapter
packages/widgets         registry of the widgets that ship
widgets/*                the widgets (sun, weather, world-clocks, countdown, system, batteries, now-playing, github-prs, habits)
apps/swift-render        SwiftUI renderer (OmniWidgetUI) + owrender CLI
apps/companion           floating-panel companion app
apps/macos               Omniwidget.app + WidgetKit extension + background agent + embedded widgetd (XcodeGen)
apps/ios                 iPhone app + Home/Lock Screen widgets (XcodeGen)
scripts/                 render.ts (gallery), site.ts (docs site), setup.ts, register-claude.ts, install.sh, package-macos.sh, pack-npm.ts
skills/                  omniwidget/SKILL.md installed by `omniwidget setup`
docs/                    the documentation (the site is generated from it)
```

## Built with

TypeScript on [Effect 4](https://effect.website) (Schema for the IR and
validation, services for adapters), [htmlparser2](https://github.com/fb55/htmlparser2)
for streaming-tolerant HTML parsing, SwiftUI for native rendering, and Bun.

## License

[MIT](LICENSE)
