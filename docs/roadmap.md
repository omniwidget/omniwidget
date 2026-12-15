# Roadmap

## Works today

- IR with validation and JSON Schema (Effect Schema)
- HTML dialect parser, streaming-tolerant
- Fidelity lowering and raster targets
- Adapter interfaces and registry service
- Widget sources with settings, loaders and per-size views
- Web renderer; SwiftUI renderer and `owrender` PNG export
- Sunrise & Sunset widget, tested against reference values
- This documentation and the site generated from it

## Next

1. **MCP server** — `create_widget`, `update_widget`, `preview_widget` tools,
   with an MCP Apps preview that renders as the agent streams the HTML, and a
   `screenshot_widget` tool on the preview so agents can check their own work.
2. **Raycast output adapter** — generate an extension whose widgets map IR
   templates onto Raycast's `Widget` API.
3. **Companion app** (SwiftUI) — floating panels in a free grid, native and web
   tiles side by side, snapshots for raster nodes, settings rendered from the
   Schema, CoreLocation.
4. **WidgetKit extension** — one generic, configurable widget that shows any
   omniwidget widget from data the companion app writes to an App Group.
5. **Adaptive Cards** in and out.

## Open questions

- **Widget-local state** (paging, tabs, toggles) without scripts: a small
  declarative state model in the IR, or actions that re-run `view` with
  arguments?
- **Images on native surfaces**: download and cache in the host, or require
  data URIs?
- **Dark mode**: per-widget dark `appearance`, or derive it?
- **Sandboxing `Run` actions**: allow-lists per widget, confirmation every time?
