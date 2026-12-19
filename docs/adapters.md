# Adapters & protocols

What omniwidget speaks, or plans to, on each axis. "v1" is the first complete
release; nothing marked planned exists yet. Each working adapter has its own page.

## Agent and host protocols

| Protocol | Role | Status |
|---|---|---|
| **MCP Apps** (`ui://` resources, `text/html;profile=mcp-app`) | Agents create widgets through an MCP tool; the host shows a live preview that renders while the tool input is still streaming | **works** ([MCP server](mcp.md)); tested with the official ext-apps host code |
| **A2UI** | Agent-streamed declarative UI JSON; maps closely onto the template level | **works** (`packages/a2ui`, [A2UI](a2ui.md)) |
| **OpenAI Apps SDK** | Converging with MCP Apps; a thin shim | v2 |
| **MCP-UI** | Older MCP UI resources (raw HTML, external URL, Remote DOM); import only | v2 |
| **AG-UI** | Event stream for live agent state; useful as a data feed | later |

## Output surfaces

| Surface | Fidelity | Status |
|---|---|---|
| Web (HTML/CSS) | all levels | **works** |
| SwiftUI | template + raster | **works** (renderer and PNG export) |
| Companion app (macOS, floating panels, any number of widgets, native and web tiles mixed) | all levels | **works** ([companion](companion.md)) |
| WidgetKit (macOS desktop and Notification Center) | template | **works** ([macOS widgets](macos-widgets.md)); Control Center controls planned |
| Raycast Widget API (List, Stats, Charts, Gauges, Status templates) | template | **works** ([Raycast](raycast.md)) |
| Adaptive Cards (Windows Widgets, PWA manifest widgets, Teams, Outlook) | template | **works** ([Adaptive Cards](adaptive-cards.md)); schema-validated, not yet tried in those hosts |
| Menu bar (SwiftBar/xbar text protocol) | text-level | v2 |
| iOS WidgetKit (Home & Lock Screen, Mac LAN sync + on-device JSC) | template + raster | **works** (`apps/ios`, [iOS](ios.md)) |
| Android Glance | template + raster | later |
| TRMNL (e-ink), Home Assistant cards, Slack Block Kit | mostly raster | later |

## Input formats

| Format | Status |
|---|---|
| **HTML dialect** | **works** |
| Adaptive Card templates | **works** ([Adaptive Cards](adaptive-cards.md)) |
| Übersicht widgets (JSX + shell command) | v2 — the biggest library of existing macOS desktop widgets |
| Raycast extension widgets | v2 — to show them in the companion app |
| Scriptable (iOS `ListWidget`) | later |

## Data providers

**Work:** HTTP/JSON, shell commands and **MCP tool calls** (any MCP server in
`<dataDir>/mcp.json` becomes a widget data source), declared in a widget's HTML
with `<ow-data>`; shell and MCP sources need the user's approval. See
[data sources](data-sources.md). TypeScript widgets can also load anything in
their own `load` Effect. **Later:** SSE/WebSocket push, Shortcuts/AppleScript.

## Notes on specific surfaces

- **WidgetKit** limits how often a widget may reload (a budget of a few dozen a
  day) and allows only App Intent buttons and toggles. Anything live belongs in
  the companion app.
- **Raycast** lays widgets out in rows of up to four. The companion app is its
  own host, so it has no such limit; it doesn't change Raycast itself.
- Spec versions of A2UI and the OpenAI Apps SDK are moving quickly; adapters
  will pin the version they implement.
