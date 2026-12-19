# Changelog

All notable changes to `omniwidget` are documented in this file.

## 0.1.0 (2026-12-19)

Initial public release.

### Authoring & IR

- **Typed IR** (`packages/core/src/Ir.ts`) validated with Effect Schema: `Stack`, `Text`, `Stat`, `Gauge`, `Range`, `List`, `Chart`, `Vector`, `Image`, `Badge`, `Button`, `Html`, and `Raster`, plus `Fidelity.lower` for capability-based degradation.
- **Semantic HTML dialect** (`packages/core/src/HtmlDialect.ts`): streaming-tolerant parser turning `<ow-widget>`, `<dl>`, `<meter>`, `<ow-range>`, `<ul>`, `<svg>`, and `data-chart` into IR.
- **Declarative data sources** (`<ow-data>`): HTTP/JSON, shell commands, and MCP tool calls with safe template interpolation (`packages/core/src/Template.ts`) and sample data for streaming previews.
- **Widget-local state** (`<ow-state>` / `SetState`): paging, tabs, and toggles across web, SwiftUI, macOS/iOS WidgetKit (`SetWidgetStateIntent`), Raycast, and Adaptive Cards.
- **Native SVG Vector subset & Charts**: `<svg>` shapes, paths, text, and gradients compiled to `Vector` (`packages/core/src/Svg.ts`); `line`, `bar`, and `area` charts with multi-series, thresholds, and y-axis support.

### Surfaces & Adapters

- **MCP server & MCP Apps live preview** (`packages/mcp`): `ui://` widget preview resources that render live while tool input streams, plus `create_widget`, `update_widget`, `get_widget`, and `screenshot_widget`.
- **`widgetd` & Companion app** (`packages/daemon`, `apps/companion`): background daemon building widget instances and running data sources, paired with a floating-panel macOS companion app.
- **macOS widgets** (`apps/macos`): `Omniwidget.app` + WidgetKit extension + background XPC LaunchAgent + embedded `widgetd`.
- **iOS app & widgets** (`apps/ios`): iPhone app + Home and Lock Screen WidgetKit extension + on-device JavaScriptCore engine + read-only Mac LAN sync.
- **Raycast** (`packages/raycast`): extension generator mapping IR onto Raycast's List, Stats, Charts, Gauges, and Status widget templates.
- **Adaptive Cards** (`packages/adaptive-cards`): bidirectional adapter for Windows Widgets, PWA widgets, Teams, and Outlook.
- **A2UI** (`packages/a2ui`): input adapter for Google's agent-to-UI declarative JSON format.

### CLI & Packaging

- **Multi-agent installer (`omniwidget setup` / `uninstall`)**: installs `skills/omniwidget/SKILL.md` and registers the MCP server across Claude Desktop, Claude Code, Codex, Cursor, OpenCode, Pi, and Antigravity without touching unrelated settings.
- **Unified `omniwidget` CLI** (`packages/cli`, `scripts/pack-npm.ts`): standalone npm bundle supporting `omniwidget setup`, `mcp`, `daemon`, `register-claude`, and `render`.
- **macOS release bundle & Homebrew tap** (`scripts/package-macos.sh`, `omniwidget/homebrew-tap`): standalone `arm64` tarball shipping `omniwidget`, `omniwidget-mcp`, `widgetd`, `owrender`, `omniwidget-companion`, prebuilt `share/omniwidget/preview.html`, and `SHA256SUMS.txt`, plus `./scripts/install.sh`.

### Security & Hardening

- URL scheme validation for widget links and actions.
- Sanitization for raw `Html` subtrees.
- Explicit user approval gates (`packages/daemon/src/Approvals.ts`) for shell and MCP data sources.
- Redacted MCP `get_widget` output when a widget contains unshared shell or MCP data.

### Built-in Widgets

Nine widgets registered in `packages/widgets` (`widgets/*`):

- `sun` (Sunrise & Sunset)
- `weather` (Weather)
- `world-clocks` (World Clocks)
- `countdown` (Countdown)
- `system` (System)
- `batteries` (Batteries)
- `now-playing` (Now Playing)
- `github-prs` (GitHub PRs)
- `habits` (Habits)
