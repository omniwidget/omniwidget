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
and logs to stderr. Widgets are kept in memory and saved as one JSON file per
widget in:

- `$OMNIWIDGET_DATA_DIR`, if it's set
- otherwise `~/Library/Application Support/omniwidget/widgets/`

Each file holds the widget's id, the HTML the agent wrote, timestamps, and its
IR. Files already in the folder are loaded when the server starts.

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
| `widget_guide` | `topics?`: any of `elements`, `layout`, `sizes`, `colors`, `actions`, `examples` | Authoring guide as Markdown: the element → node table, layout attributes, sizes, colors, actions, examples. Agents should read it before their first widget. |
| `create_widget` | `title`, `size?` (`small`, `medium`, `large`, `wide`), `html` | The new id, the count of each node kind, warnings, the HTML and the IR. |
| `update_widget` | `id`, `html?`, `title?`, `size?` | The same as `create_widget`. Fields you leave out keep their current values. |
| `list_widgets` | — | `{ widgets: [{ id, title, size, updatedAt }] }`, newest first. |
| `get_widget` | `id` | The widget's HTML and IR, plus the same summary as `create_widget`. |
| `delete_widget` | `id` | `{ id, deleted: true }`; removes the file too. |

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
   capabilities), applies the host context, then sends
   `ui/notifications/initialized`.
2. On every `ui/notifications/tool-input-partial` it parses `arguments.html`
   as it is so far and re-renders. The parser accepts incomplete HTML, so
   the widget builds up while the agent streams the tool call. The page only
   touches the DOM when the rendered markup changed, and keeps the last good
   frame if a chunk can't be rendered. `ui/notifications/tool-input` renders
   the complete arguments.
3. On `ui/notifications/tool-result` it renders the saved IR from
   `structuredContent.widget`. This is the final answer, and it's how
   `get_widget` and `update_widget` calls without HTML show something. A
   failed call shows its error message under the preview.
4. `ui/notifications/host-context-changed` (and the initial host context)
   switch light/dark: widgets without their own colors follow the host
   theme. Host CSS variables are copied onto the page.
5. Clicks on widget actions: `data-prompt` → `ui/message` (sent as the user),
   `data-href` / `<a href>` → `ui/open-link`. `data-run` can't run in a chat;
   the page says so.
6. A `ResizeObserver` sends `ui/notifications/size-changed` whenever the
   rendered size changes.
7. App-side tool: the page answers `tools/list` and `tools/call` from the host
   with `screenshot_widget`, which returns the rendered widget as a PNG
   (`html-to-image`, bundled into the page) so an agent can look at what it
   made. `ping` and `ui/resource-teardown` are answered too.

## Tests

`bun test packages/mcp` runs every tool end to end through Effect's in-memory
MCP client (`McpTest`), including that results decode as `Ir.Widget` and that
widgets survive a restart; checks that the preview resource has the right
MIME type and protocol handlers; checks that the guide's samples parse to the
nodes it claims and that it covers every element in this repo's dialect
docs; and, when Google Chrome is installed, loads the preview in headless
Chrome under a small fake host (`test/host-harness.ts`) to check the
handshake, streaming, theming, actions, size reports and the screenshot.

## Limits

- Tested with Effect's in-memory client, over real stdio, and in headless
  Chrome with a fake host, but not yet inside a shipping MCP Apps host.
  Hosts differ in whether they stream `tool-input-partial` at all; without
  it the preview appears when the call completes.
- Widgets are static: the server stores the HTML an agent wrote, not a
  `WidgetSource` with a `load` function, so there's no live data or refresh
  yet. `refresh` is kept in the IR but nothing reloads.
- While an `update_widget` call streams, the preview only knows the new HTML,
  so it uses the `<ow-widget>` size (or `medium`) until the result arrives
  with the saved size.
- The preview page is about 200 KB (most of it Effect Schema, which the
  dialect parser and IR need). It's built once per server start.
- `screenshot_widget` draws through an SVG `foreignObject`. Remote images in
  a widget can't load under the default CSP, so they're missing from both the
  preview and the screenshot.
- One server process owns the data folder. Two servers on the same folder
  don't see each other's changes until they restart.
