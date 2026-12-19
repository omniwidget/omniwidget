# Roadmap

## Works today

**Authoring**
- IR with validation and JSON Schema (Effect Schema); HTML dialect, streaming-tolerant
- Declarative data: `<ow-data>` (HTTP, shell, MCP tool calls) with a safe
  template engine and user approval for shell and MCP sources
- TypeScript widget sources with settings, loaders, per-size views and samples
- Platform services chosen just in time (Bun, Node, browser) so one loader runs
  in every host
- Nine demo widgets: Sunrise & Sunset, weather, world clocks, countdown,
  system, batteries, now playing, GitHub PRs, habits (live macOS loaders verified
  with `OW_LIVE=1`)

**Surfaces**
- Chat: MCP server with live, streaming MCP Apps preview, tested against the
  official ext-apps host code, plus a standalone `omniwidget` npm CLI
- Desktop: `widgetd` keeps every widget instance built; the companion app shows
  them as floating native panels
- macOS widgets: signed Release `Omniwidget.app` with app icons, privacy
  manifests, a WidgetKit extension in the system widget gallery; buttons work in
  the widget (links, Claude prompts, paging, tabs and toggles through an App
  Intent, Run through a confirmation in the app) and widgets can set their Smart
  Stack relevance; widgetd compiled into the app, and a background agent
  (LaunchAgent via SMAppService) that keeps them updating from login and answers
  the widgets over XPC
- iOS: `Omniwidget.app` + Home/Lock Screen WidgetKit extension + on-device
  JavaScriptCore engine + Mac LAN sync; simulator build and all 6 family
  snapshots (`systemSmall`, `systemMedium`, `systemLarge`, `accessoryCircular`,
  `accessoryRectangular`, `accessoryInline`) verified on iPhone 17 Pro Simulator
- Raycast: generated extension with every widget as a native Raycast widget
  (generated extension typechecks cleanly against `@raycast/api`)
- Adaptive Cards in and out (Windows Widgets, PWA widgets, Teams, Outlook),
  validated against the official schemas
- Web and SwiftUI renderers, PNG export, gallery, this site

## Not verified yet

- A WidgetKit widget placed on a real desktop (the extension registers and its
  views render; placing one is a manual step), its state buttons and Run
  links clicked, and whether the desktop rotates by relevance
- The background agent registered and approved in Login Items, the extension
  reaching it over XPC, and its `reloadTimelines` reaching the widgets
- The extension loaded in a running Raycast UI (`ray develop`)
- The preview inside Claude Desktop or claude.ai (tested only with the official
  host code in a browser)
- Adaptive Cards in a real Windows Widgets board, Teams or Outlook
- iOS on physical hardware: signing, Local Network permission, background
  refresh, Home and Lock Screen placement, whether Claude for iOS handles
  `claude://` links (simulator build and snapshots pass)
- Approve/Revoke clicked in the companion's Settings window
- OAuth login against a real cloud MCP server

## Next

1. **Real-host checks** — the items under "Not verified yet".
2. **Distribution** — publish the repository publicly, publish `omniwidget` to
   npm, signed and notarized macOS app / `.dmg`, Homebrew, and App Store Connect
   / TestFlight for macOS and iOS.
3. **TLS for Mac→iPhone sync** with a pinned certificate.

Done since the first roadmap: WidgetKit state buttons and relevance (macOS and iOS),
native vector graphics and Swift Charts, raster snapshots as a last resort,
widget-local state, the settings and approvals UI, OAuth for remote MCP servers,
A2UI input, iOS, app icons and privacy manifests, URL scheme validation and web
HTML fallback sanitization, standalone `omniwidget` npm CLI and macOS arm64
release tarball, GitHub Actions CI/Pages/Release workflows.

## Open questions

- Per-widget locale and time zone for formatters.
- Dark appearance: per-widget, or derived?
