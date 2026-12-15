# MCP server

`@omniwidget/mcp` (`packages/mcp`) is a stdio [MCP](https://modelcontextprotocol.io)
server, so agents like Claude can make widgets from a chat. The agent writes
the widget as [semantic HTML](html-dialect.md); the server parses it into the
[IR](ir.md), checks it, saves it, and tells the agent what it built. Hosts
that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) also
show a live preview that builds up while the agent is still writing the HTML.

It's built on Effect's own MCP server (`effect/ai/McpServer`), with no other
MCP SDK.

## Running it

```sh
bun packages/mcp/src/main.ts      # or: bun run mcp
```

It speaks MCP over stdin/stdout (protocol versions 2024-11-05 to 2025-11-25)
and logs to stderr. It shares one data dir with widgetd and the companion app
([Desktop widgets](companion.md)):

- `$OMNIWIDGET_DATA_DIR`, if it's set
- otherwise `~/Library/Application Support/omniwidget/`

Widgets are kept in memory and saved as one JSON file per widget in
`<dataDir>/widgets/` (the widget's id, the HTML the agent wrote, timestamps,
and its IR). Files already there are loaded when the server starts. Widgets
the agent puts on the desktop are added to `<dataDir>/instances.json`, which
widgetd builds and the companion app shows.

Before the shared data dir, `OMNIWIDGET_DATA_DIR` named the widgets folder
itself; widget files found directly in the data dir are still read, and move
into `widgets/` the next time they're saved. The default location didn't
change (`…/omniwidget/widgets/`).

## Adding it to a client

**Claude Code**

```sh
claude mcp add omniwidget -- bun /path/to/omniwidget/packages/mcp/src/main.ts
```

**Claude Desktop** — add it to `claude_desktop_config.json`
(Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "omniwidget": {
      "command": "bun",
      "args": ["/path/to/omniwidget/packages/mcp/src/main.ts"],
      "env": { "OMNIWIDGET_DATA_DIR": "/optional/custom/folder" }
    }
  }
}
```

**Other clients** — any MCP client that can start a stdio server works: the
command is `bun`, the argument is the path to `packages/mcp/src/main.ts`. Use
an absolute path to `bun` if the client doesn't inherit your shell's `PATH`.
Run `bun install` in the repository first.

## Tools

| Tool | Input | Returns |
|---|---|---|
| `widget_guide` | `topics?`: any of `elements`, `layout`, `sizes`, `colors`, `actions`, `data`, `examples` | Authoring guide as Markdown: the element → node table, layout attributes, sizes, colors, actions, live data, examples. Agents should read it before their first widget. |
| `create_widget` | `title`, `size?` (`small`, `medium`, `large`, `wide`), `html`, `show?` (default `true`), `position?` (`{ x, y }`) | The new id, the count of each node kind, warnings, the HTML and the IR; for declarative widgets also `data`, `sources` and `approval`; `instance` when it's on the desktop. |
| `update_widget` | `id`, `html?`, `title?`, `size?` | The same as `create_widget`. Fields you leave out keep their current values; a new `size` resizes the desktop instance too. |
| `list_widgets` | — | `{ widgets: [{ id, title, size, updatedAt, shown }] }`, newest first. |
| `get_widget` | `id` | The widget's HTML and IR, plus the same summary as `create_widget`. On the desktop, the IR is widgetd's latest build (`data.mode: "desktop"`). |
| `delete_widget` | `id` | `{ id, deleted: true }`; removes the file and its desktop instances. |
| `show_widget` | `id`, `size?`, `position?` | `{ id, instance: { id, size, hidden } }`: adds the desktop instance, or resizes / moves / unhides it. |
| `hide_widget` | `id` | The same; sets `hidden`, keeping the position. |
| `approval_status` | `id` | `{ id, sources: [{ name, source, summary, needsApproval, approved }], approval: { needed, pending, instructions } }`. Read-only: it can't approve. |

- **Title and size.** On create, `title` is required. `size` defaults to the
  `size` attribute of `<ow-widget>`, then `medium`. After that, the saved
  title and size win over `<ow-widget>` attributes; change them with
  `update_widget`'s `title` and `size`.
- **What the model sees.** `create_widget` and `update_widget` send the model
  one short line, e.g. `Created widget "Traffic" (id traffic-3fk9qa, wide):
  Stack×1, Stat×2, Chart×1.`, plus a warning line for each problem. The full
  result (including the IR) is in `structuredContent` for apps and the preview.
- **Warnings.** The server flags an empty widget (nothing mapped to a node),
  elements kept as raw HTML (`<svg>`, tables, custom elements: web surfaces
  draw them but native widgets only show a snapshot), `data-run` actions (they
  need the user's approval and can't run in a chat), and a missing title.
- **Chat → desktop.** Unless `show: false`, `create_widget` adds an instance
  with the widget's id to `instances.json` (at `position`, or the next spot
  in a cascade from the top left), keeping any keys it doesn't know. widgetd
  sees the new instance and the saved file, builds it, and the companion app
  shows it; the result's `instance` and the text say so.
- **Live data.** For declarative widgets ([Live data](data-sources.md)),
  `create_widget` and `update_widget` run a first real load (up to 8
  seconds): `http` sources, and `shell`/`mcp` ones the user already approved,
  against the servers in `<dataDir>/mcp.json`. `widget` is rendered with
  that data, samples filling in for whatever didn't load; `data.mode` is
  `live`, `mixed` or `sample`, and `data.values` / `data.status` carry the
  values and each source's state.
- **Approval.** When a `shell` or `mcp` source isn't approved, `approval.needed`
  is true and the text tells the agent what to ask for, e.g.
  `Ask the user to approve it by running: bun …/packages/daemon/src/main.ts approve desk-3fk9qa`.
  Nothing on this server can approve; `approval_status` reports progress.
- **Template warnings.** Unknown formatters, `{{…}}` that refer to no source,
  data in `data-run`/`style`/`on*` or spliced into URLs, invalid `<ow-data>`
  elements, and sources without a `sample`.
- **Errors.** An unknown id or HTML that doesn't produce a valid widget comes
  back as a tool error (`isError: true`) with a message the agent can act on.
  Ids are lowercase letters, digits and dashes; anything else is rejected
  before it reaches the file system.

`create_widget`, `update_widget` and `get_widget` carry
`_meta: { ui: { resourceUri: "ui://omniwidget/preview.html" } }`, which tells
MCP Apps hosts to show the preview for those calls. Hosts without MCP Apps
just show the text result.

## The live preview

The resource `ui://omniwidget/preview.html` (MIME type
`text/html;profile=mcp-app`) is one self-contained page. When the server
starts it bundles `packages/mcp/src/preview/app.ts` with `Bun.build` and
inlines the script and the web renderer's CSS, so the page loads nothing from
the network and works under the default MCP Apps content security policy.

The page uses the same code as everything else: the real `HtmlDialect.parse`
from `@omniwidget/core` and `render` + `CSS` from `@omniwidget/web`. It speaks
the app side of MCP Apps (JSON-RPC 2.0 over `postMessage`, protocol
`2026-01-26`):

1. Sends `ui/initialize` (app info, `tools` and `inline` display mode
   capabilities), applies the host context, sends
   `ui/notifications/initialized`, and only then starts reporting its size.
2. On every `ui/notifications/tool-input-partial` it parses `arguments.html`
   as it is so far and re-renders. (Templates still show their raw `{{…}}`
   here until the page renders them with `Declarative.preview`, which
   applies the `sample` data; see Limits.) The parser accepts incomplete HTML, so
   the widget builds up while the agent streams the tool call. The page only
   touches the DOM when the rendered markup changed, and keeps the last good
   frame if a chunk can't be rendered. `ui/notifications/tool-input` renders
   the complete arguments.
3. On `ui/notifications/tool-result` it renders the IR from
   `structuredContent.widget` (for declarative widgets: with the first real
   load, samples filling in). This is the final answer, and it's how
   `get_widget` and `update_widget` calls without HTML show something. A
   failed call shows its error message under the preview;
   `ui/notifications/tool-cancelled` shows its reason.
4. Once the widget is complete (full `tool-input` or the result), it sends
   `ui/update-model-context` with a few lines of text describing what's on
   screen (title, size, the text, stats, list rows, badges and buttons;
   `preview/summary.ts`), if the host declared `updateModelContext`.
   Identical summaries aren't sent twice.
5. Host context, initial and from `ui/notifications/host-context-changed`
   (applied field by field, since updates are partial): `theme` switches
   light/dark (widgets without their own colors follow it); `styles.variables`
   are set on the page, and the status line and placeholder use
   `--font-sans`, `--color-text-secondary` and `--color-text-danger`;
   `styles.css.fonts` is injected once; `containerDimensions.width` /
   `maxWidth` narrower than the widget scales it down to fit (never up).
6. Clicks on widget actions: `data-prompt` → `ui/message` (sent as the user),
   `data-href` / `<a href>` → `ui/open-link` (or a note with the URL when the
   host didn't declare `openLinks`). A result with `isError: true` shows
   "the host declined". `data-run` can't run in a chat; the page says so.
7. A `ResizeObserver` sends `ui/notifications/size-changed` whenever the
   rendered size changes.
8. App-side tool: the page answers `tools/list` and `tools/call` from the host
   with `screenshot_widget`, which returns the rendered widget as a PNG
   (`html-to-image`, bundled into the page) so an agent can look at what it
   made. `ping` and `ui/resource-teardown` are answered too. Render errors go
   to the host log (`notifications/message`) when it declared `logging`.

## Tests

`bun test packages/mcp` runs every tool end to end through Effect's in-memory
MCP client (`McpTest`); `test/e2e.test.ts` goes from `create_widget` with a
declarative widget to widgetd's IR (http data at once, "Needs approval" and
`pending.json` for an MCP source on a fake stdio server, live data after
`approve`, then hide, show and delete); including that results decode as `Ir.Widget` and that
widgets survive a restart; checks that the preview resource has the right
MIME type and protocol handlers; checks that the guide's samples parse to the
nodes it claims and that it covers every element in this repo's dialect
docs; and, when Google Chrome is installed, runs the preview under the
official MCP Apps host code (`test/official-host.test.ts`, see
[Conformance](#conformance)).

## Conformance

Tested against **`@modelcontextprotocol/ext-apps` 2.1.0** (spec version
`2026-01-26`; the test fails if a different version is installed, so bumping
it is deliberate). `test/official-host.test.ts` uses no hand-written protocol
messages:

- **MCP side:** the official client (`@modelcontextprotocol/client`) starts
  `bun packages/mcp/src/main.ts` over stdio, finds the UI resource with
  ext-apps' `getToolUiResourceUri`, reads it with `resources/read` and checks
  it against `RESOURCE_MIME_TYPE`, then calls `create_widget` for a real
  result.
- **Browser side:** the official `AppBridge` and `PostMessageTransport`
  (`@modelcontextprotocol/ext-apps/app-bridge`), wired as in the ext-apps
  basic host (`examples/basic-host`), load the resource through the basic
  host's double-iframe sandbox proxy (vendored as
  `test/official-host/sandbox.ts`, since it isn't on npm) on a second origin,
  served with the spec's restrictive default CSP (no `unsafe-eval`, no network,
  `img-src 'self' data:`). Headless Chrome is driven over the DevTools
  protocol (`test/cdp.ts`), so the test reads the View's DOM inside the
  cross-origin frames.
- **Checked:** handshake (app info, capabilities, initial theme and style
  variables), a growing DOM over ten `tool-input-partial` chunks, `tool-input`,
  the server's real `tool-result`, `ui/update-model-context`, theme changes via
  `setHostContext`, scaling for a narrow `containerDimensions`, `ui/message`
  and `ui/open-link` from real clicks, `size-changed` driving the host iframe's
  height, `AppBridge.listTools` / `callTool("screenshot_widget")` returning a
  PNG, `tool-cancelled`, an error result from the server, `teardownResource`,
  and no console errors or CSP violations anywhere.

The handshake, streaming, results, actions and screenshot already worked
under the official host. Fixed while adding it: size reports went out before
`ui/notifications/initialized`; `isError` results of `ui/message` /
`ui/open-link` were ignored; `ui/open-link` was sent to hosts without
`openLinks`; `tool-cancelled` reasons, `styles.css.fonts` and
`containerDimensions` were ignored; no `ui/update-model-context`; no host
logging.

Not done (spec `2026-01-26` unless noted):

- **Resource `_meta.ui`.** The resource content declares only
  `prefersBorder: false`. That's correct for `csp` (the page loads nothing,
  so the restrictive default applies) and `permissions` (none needed), and
  `domain` isn't needed. The draft spec also lets servers put `_meta.ui` on
  the `resources/list` entry so hosts can review it at connection time; we
  don't. Remote `<img>` in widgets stays blocked under the default CSP;
  allowing it would need `csp.resourceDomains` listing each image host.
- **Client capability check.** Servers SHOULD only register UI tools when the
  client advertises `extensions["io.modelcontextprotocol/ui"].mimeTypes`; we
  always attach `_meta.ui.resourceUri` (hosts without MCP Apps ignore it, and
  the text result stands on its own).
- **Tool `visibility`.** Not set, so the default `["model", "app"]` applies;
  there are no app-only tools.
- **Display modes.** The page declares `inline` only and never sends
  `ui/request-display-mode`; `fullscreen` and `pip` aren't offered (a widget
  is a fixed small size). `displayMode`, `availableDisplayModes`, `locale`,
  `timeZone`, `platform`, `deviceCapabilities` and `safeAreaInsets` from the
  host context are ignored.
- **Fixed `containerDimensions.height`.** The page reports its height and
  doesn't fill a fixed-height container.
- **Server tools from the View.** The page never calls `tools/call`,
  `resources/read` or `sampling/createMessage` through the host, so it
  doesn't need `serverTools` / `serverResources`; edits happen through the
  agent's own tool calls.
- **`ui/download-file`, `ui/notifications/request-teardown`, app
  `tools/list_changed`.** Not used.
- **Measured size.** The page reports the size of its content (the widget
  plus 8 px padding), where the ext-apps `App` SDK reports the document's
  max-content height and `window.innerWidth`. Both satisfy the spec; ours
  lets hosts use the width as the frame's minimum width, as the basic host
  does.

## Limits

- Tested with Effect's in-memory client, over real stdio, and in headless
  Chrome under the official ext-apps host code, but not yet inside a
  shipping MCP Apps host (Claude, ChatGPT, VS Code).
  Hosts differ in whether they stream `tool-input-partial` at all; without
  it the preview appears when the call completes.
- The preview page still parses streaming HTML with `HtmlDialect.parse`, so
  while a template streams it shows empty values (and `<ow-data>` is
  skipped); the samples appear with the tool result. Switching the page to
  `Declarative.preview(html)` renders samples while streaming.
- Live data refreshes on the desktop (widgetd), not in the chat preview: the
  preview shows the first load.
- The server and the companion app both write `instances.json` (atomic
  read-modify-write, not locked); a write from one landing in the same
  instant as the other's can lose that other change.
- While an `update_widget` call streams, the preview only knows the new HTML,
  so it uses the `<ow-widget>` size (or `medium`) until the result arrives
  with the saved size.
- The preview page is about 280 KB (most of it Effect Schema, which the
  dialect parser and IR need). It's built once per server start.
- `screenshot_widget` draws through an SVG `foreignObject`. Remote images in
  a widget can't load under the default CSP, so they're missing from both the
  preview and the screenshot.
- One server process owns the data folder. Two servers on the same folder
  don't see each other's changes until they restart.
