# Roadmap

## Works today

**Authoring**
- IR with validation and JSON Schema (Effect Schema); HTML dialect, streaming-tolerant
- Declarative data: `<ow-data>` (HTTP, shell, MCP tool calls) with a safe
  template engine and user approval for shell and MCP sources
- TypeScript widget sources with settings, loaders, per-size views and samples
- Platform services chosen just in time (Bun, Node, browser) so one loader runs
  in every host
- Seven demo widgets: Sunrise & Sunset, weather, world clocks, countdown,
  system, GitHub PRs, habits

**Surfaces**
- Chat: MCP server with live, streaming MCP Apps preview, tested against the
  official ext-apps host code
- Desktop: `widgetd` keeps every widget instance built; the companion app shows
  them as floating native panels
- macOS widgets: `Omniwidget.app` with a WidgetKit extension in the system
  widget gallery
- Raycast: generated extension with every widget as a native Raycast widget
- Adaptive Cards in and out (Windows Widgets, PWA widgets, Teams, Outlook),
  validated against the official schemas
- Web and SwiftUI renderers, PNG export, gallery, this site

## Not verified yet

- A WidgetKit widget placed on a real desktop (the extension registers and its
  views render; placing one is a manual step)
- The extension loaded in a running Raycast
- The preview inside Claude Desktop or claude.ai (tested only with the official
  host code in a browser)
- Adaptive Cards in a real Windows Widgets board, Teams or Outlook

## Next

1. **Per-family layouts for WidgetKit** — build each instance in every size so
   a small widget placed large isn't stretched.
2. **Raster snapshots** — render `Html` nodes in an offscreen web view and send
   images to surfaces that can't draw them.
3. **Widget-local state** — paging, tabs and toggles without scripts.
4. **Settings UI** — render each widget's settings Schema as controls in the
   companion app, plus approvals and pending requests.
5. **Remote MCP servers with OAuth** as data sources, so cloud connectors become
   widgets.
6. **A2UI** input adapter.
7. **Distribution** — public repository, signed and notarized app, Homebrew.

## Open questions

- Should `get_widget` hand an agent data that came from approved shell or MCP
  sources?
- Locks or a single writer for `instances.json`, which the MCP server and the
  companion app both edit.
- Per-widget locale and time zone for formatters.
- Dark appearance: per-widget, or derived?
