# Desktop widgets: widgetd and the companion app

Two processes put widgets on the macOS desktop:

- **widgetd** (`packages/daemon`) — an Effect program that builds every widget
  instance on its source's refresh schedule and writes the IR to a data dir.
- **the companion app** (`apps/companion`) — a SwiftUI menu bar app that shows
  each instance as a borderless, draggable panel, drawn by the same
  `OmniWidgetUI.WidgetView` as `owrender`.

They only share files, so either can restart without the other noticing.

## Start both

```sh
bun install
bun run daemon                      # = bun packages/daemon/src/main.ts; leave it running

(cd apps/companion && swift build -c release)
apps/companion/.build/release/omniwidget-companion
```

The app lives in the menu bar (a grid icon): every instance with a show/hide
toggle, **Show All**, **Widgets Sit** (on the desktop, or above windows),
**Settings…**, **Approvals…** (with the number waiting), **Open Data Folder**,
**Reload** and **Quit**. `omniwidget-companion --settings [approvals]` opens
the Settings window at launch. Drag a widget anywhere to move
it; right-click it to hide it.

Both use `~/Library/Application Support/omniwidget` unless
`OMNIWIDGET_DATA_DIR` is set — set it the same for both:

```sh
OMNIWIDGET_DATA_DIR=/tmp/ow bun run daemon
OMNIWIDGET_DATA_DIR=/tmp/ow apps/companion/.build/release/omniwidget-companion
```

From a checkout nothing is installed as a login item; start them yourself.
**Omniwidget.app** (`apps/macos`) carries a compiled widgetd and runs it
itself, and its **Settings → Background → Run in background at login**
registers a LaunchAgent that keeps widgetd and the macOS widgets going from
login without the app or a terminal ([macOS widgets](macos-widgets.md#background-agent)).

### One widgetd per data dir

widgetd holds `<dataDir>/widgetd.lock` with `flock(2)` for as long as it runs
(the file contains its pid; `packages/daemon/src/Singleton.ts`). A second
widgetd for the same data dir prints "another widgetd (pid …) is already
running" and exits with **75**, so `bun run daemon`, the app's widgetd and the
background agent's widgetd never write the same files at once. The kernel
drops the lock when the process dies, however it dies. With
`OMNIWIDGET_PARENT_PID=<pid>` widgetd exits when that process is gone (the app
and the agent set it). The CLI commands (`approve`, `list-pending`, …) don't
take this lock.

## The data dir

```
<dataDir>/instances.json         what's on the desktop (the app, widgetd's defaults, the MCP server)
<dataDir>/instances/<id>.json    encoded Ir.Widget for each instance (widgetd)
<dataDir>/instances/<id>.html    the same widget through @omniwidget/web (widgetd)
<dataDir>/instances/<id>.<size>.json   the instance in every size its source has (widgetd)
<dataDir>/instances/<id>.<size>.raster/<path>.html|png   raster pages (widgetd) and snapshots (the app)
<dataDir>/sources.json           every source: id, title, sizes, settings as JSON Schema, defaults (widgetd)
<dataDir>/instances.json.lock    held during every write of instances.json (all writers)
<dataDir>/widgetd.lock           flock'ed by the running widgetd; its pid (widgetd)
<dataDir>/widgets/<id>.json      widgets made in chat: declarative HTML (the MCP server)
<dataDir>/mcp.json               MCP servers that `mcp` data sources may call (you)
<dataDir>/approvals.json         approved shell/mcp data sources (you, via `widgetd approve`)
<dataDir>/pending.json           data sources waiting for approval (widgetd)
```

widgetd writes every file atomically (temp file + rename), so readers never
see half a widget.

### Every size

widgetd loads an instance's data once per refresh and renders it in every
size its source has: `<id>.<size>.json`, with `<id>.json` (and `<id>.html`)
still the instance's own size. WidgetKit picks the file for its family
([macOS widgets](macos-widgets.md)). Which sizes get built is one function,
`sizesToBuild` in `packages/daemon/src/Daemon.ts` (today: all of them, the
instance's own first); a failing extra size is logged and skipped, a failing
own size fails the refresh as before. Removing an instance removes every
size's files. Instance ids containing a dot followed by a size name could
collide with another instance's sized files; don't name instances `x.small`.

### sources.json

widgetd writes `<dataDir>/sources.json` on every reconcile when it changed:

```json
{ "updatedAt": "…", "sources": [
  { "id": "sunrise-sunset", "title": "Sunrise & Sunset", "kind": "builtin",
    "sizes": ["small", "medium", "large"], "refresh": 60,
    "settings": { "dialect": "draft-2020-12", "schema": { "type": "object", "properties": { … } }, "definitions": {} },
    "defaults": { "place": "Toronto", … } },
  { "id": "desk-3fk9qa", "title": "…", "kind": "declarative", "sizes": [ … ], "settings": { … }, "defaults": {} }
] }
```

`settings` is `Schema.toJsonSchemaDocument(source.config)` and `defaults` the
source's defaults encoded with it. Saved declarative widgets are listed too
(they have no settings). Code: `packages/daemon/src/Catalog.ts`. If a refresh fails (the loader errors, settings don't
validate, the view throws) widgetd logs it and leaves the last good files in
place.

## Adding instances

Edit `instances.json` (widgetd creates it with the sun widget in small, medium
and large if it's missing). Both processes watch it and pick up changes within
a moment — no restart.

```json
{
  "panelLevel": "desktop",
  "instances": [
    { "id": "sun-small", "widget": "sunrise-sunset", "size": "small", "position": { "x": 40, "y": 60 } },
    {
      "id": "berlin",
      "widget": "sunrise-sunset",
      "size": "medium",
      "settings": { "place": "Berlin", "latitude": 52.52, "longitude": 13.405, "timeZone": "Europe/Berlin" },
      "position": { "x": 230, "y": 60 }
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Unique, file-name safe (`A–Z a–z 0–9 . _ -`). Names the output files. |
| `widget` | A registered source's `id` (see below), or the id of a widget saved in `widgets/`. |
| `size` | `small`, `medium`, `large` or `wide` — must be one of the source's `sizes`. |
| `settings` | Optional overrides, merged key by key over the source's `defaults` and validated by its `config` schema. |
| `position` | Top-left corner in points from the top-left of the main screen. The app writes it when you drag. |
| `hidden` | The app writes it when you hide a widget from the menu or its right-click menu. |
| `renderer` | `auto` (default): native SwiftUI, unless the widget contains `Html` nodes; then a web tile. `native` or `web` force one. |
| `panelLevel` (top level) | `desktop` (just above the desktop icons, below windows) or `floating` (above windows). |

There is no limit on the number of instances, and the same widget can appear
any number of times with different sizes and settings.

What restarts what: changing `widget`, `size` or `settings` restarts that
instance's refresh loop (and rebuilds it immediately); removing an instance
stops it and deletes its files; `position`, `hidden` and `panelLevel` are the
app's business and never restart anything in widgetd.

## Widgets from chat

The [MCP server](mcp.md) saves every widget an agent makes in
`<dataDir>/widgets/<id>.json` and, unless the agent passes `show: false`, adds
an instance with the same id to `instances.json`. widgetd resolves an
instance's `widget` against the built-in sources first and then against
`widgets/`, and runs saved widgets as declarative sources
(`Declarative.source`): their `<ow-data>` sources load on the widget's
`refresh` and the template is applied to the data ([Live data](data-sources.md)).
Saved widgets have all four sizes and no settings.

widgetd also watches `widgets/` and `approvals.json`: an `update_widget` or an
approval restarts the affected instances only.

### Approving data sources

`shell` and `mcp` sources don't run until you approve them; the widget shows
"Needs approval" meanwhile, and widgetd lists the requests in `pending.json`
for hosts to show.

```sh
bun run daemon list-pending          # instance, widget, source, what it runs
bun run daemon approve desk-3fk9qa   # an instance id or a saved widget's id
bun run daemon revoke desk-3fk9qa
```

An approval covers the exact command or MCP call; if the agent changes it,
the widget asks again. `mcp` sources call servers you list in
`<dataDir>/mcp.json` (Claude Desktop's `mcpServers` format; copy the entries
you want). See [Live data](data-sources.md#permissions) for the threat model.

## Registering a widget source

Sources live in one list, `packages/daemon/src/Registry.ts`:

```ts
export const sources: ReadonlyArray<AnySource> = [
  SunWidget,
  WeatherWidget // add yours here
]
```

Each source's `refresh` (seconds; 300 if absent) drives an Effect
`Schedule.spaced` loop per instance.

## Settings window

**Settings…** in the menu opens a window with two tabs.

**Widgets** lists every instance; for the selected one: its widget, **Size**
(the source's sizes from `sources.json`), **Renderer** (automatic, native,
web), **Hidden**, **Position**, and the widget's own **Settings**, drawn from
its JSON Schema: booleans as toggles, strings and numbers as fields (committed
on Return; numbers are clamped to `minimum`/`maximum`), `enum`/`const`/`anyOf`
literals as pickers, anything else as a JSON field. A field shows the
instance's value, else the default; **Use default** drops the override and
**Reset to Defaults** drops them all. Edits merge into the instance's
`settings` in `instances.json`; widgetd validates them, and a refresh with
invalid settings is logged and keeps the last good output.

**Approvals** shows `pending.json` grouped by instance, saying in words what
each source runs (the shell command, run with `/bin/sh -c` as you; or the MCP
server, tool and arguments, with the server's command or URL from
`mcp.json`), and `approvals.json` with **Revoke**.

- **Approve** runs the daemon CLI — Omniwidget.app's own
  `Contents/Helpers/widgetd approve <instance>` when there is one, else
  `bun <repo>/packages/daemon/src/main.ts approve <instance>` — with the app's `OMNIWIDGET_DATA_DIR`: the same
  resolution, hashing and file as `widgetd approve`, and like it, it approves
  every shell/mcp source of that instance's widget. The repository is
  `$OMNIWIDGET_REPO`, else the checkout the app was built from; bun is
  `$OMNIWIDGET_BUN`, else `~/.bun/bin/bun`, `/opt/homebrew/bin/bun` or
  `/usr/local/bin/bun`. If either is missing the pane shows the command to run
  yourself. The CLI's output is shown in the pane.
- **Revoke** runs `widgetd revoke <widget>`; if the approval is for a spec the
  widget no longer has (or no widget), the app removes just that key from
  `approvals.json` (atomically; removing only takes rights away).
- **Deny** writes nothing widgetd reads: an unapproved source already can't
  run. It hides the request in the app (its hash, in the app's user
  defaults) until the widget asks for something else; **Show Denied Requests
  Again** brings them back.

## Safe writes to instances.json

widgetd's CLI and MCP server and the companion app all edit `instances.json`.
Every write takes `<dataDir>/instances.json.lock`, the convention in
`packages/daemon/src/Lock.ts`, which the app implements in
`apps/companion/Sources/OmniWidgetCompanion/FileLock.swift`:

- acquire: create the lock exclusively (`O_CREAT | O_EXCL`) containing
  `{"pid":<pid>,"at":<ms since the epoch>}`;
- busy: retry with backoff, 5 ms doubling to 100 ms with ×0.5–1.5 jitter, for
  about 2 s, then give up (the app logs it, or shows it in Settings);
- stale: a lock whose `at` is more than 10 s old (its modification time when
  the content can't be parsed) is unlinked, then retried;
- release: unlink, only if the file still contains exactly what we wrote;
- the write itself goes to a temp file next to `instances.json` and is
  renamed over it.

The app's writes (dragging, hiding, the panel level, Settings) all go
through it; a TypeScript writer holding the lock makes the app wait, and the
other way round.

## Raster snapshots (last resort)

Nodes a native renderer can't draw — `Html`, or a `Raster` node's content —
get a snapshot image. widgetd writes a page per such node,
`instances/<id>.<size>.raster/<path>.html` (see [Renderers](renderers.md#rasterizing-fidelity-level-3)
for `<path>`), only when its content changed, and removes pages (and PNGs)
of nodes that are gone. The app renders each page whose PNG is missing or
older in an offscreen `WKWebView`, snapshots the `.ow-widget` element and
writes `<path>.png` at exactly 2x beside it (`Rasterizer.swift`), whenever
widgetd rewrites an instance, and before `--snapshot`. Native tiles and
WidgetKit draw the PNGs; panels for widgets with `Html` still use a live web
tile in `auto` mode. This is a fallback for content that has no native
equivalent yet, not the way to draw charts or graphics.

## Web tiles

For widgets with `Html` nodes (or `"renderer": "web"`) the app loads
`<id>.html` — the web renderer's output on a transparent page — in a
`WKWebView`, and reloads it whenever widgetd rewrites the files. A transparent
overlay above every tile handles dragging, so web tiles move like native ones.

## Checking rendering without a GUI session

```sh
apps/companion/.build/release/omniwidget-companion --snapshot out/companion
```

renders every instance to `out/companion/<id>.png` (native tiles with
`ImageRenderer`, web tiles from an offscreen `WKWebView`) plus `desktop.png`
with the visible instances at their saved positions, then exits. It reads the
files widgetd wrote, so run widgetd first.

## Structure

widgetd is Effect services and Layers (`packages/daemon/src`):

- `Files` — read, atomic write, remove, watch. Swap it to test or to host
  elsewhere.
- `Sources` — the registry above, as a service (tests pass fake sources).
- `DataDir` — from `OMNIWIDGET_DATA_DIR` or the default.
- `Singleton` — the data dir's `widgetd.lock` (one daemon per data dir).
- `layerWith(platform)` — the daemon on a given platform; `main.ts` passes
  the Bun platform explicitly so the `bun build --compile` binary works
  (`layer` keeps picking it lazily).
- `Daemon` — `reconcile` (diff `instances.json` against the running fibers,
  kept in a `FiberMap`, and write `pending.json`) and `running`.
- `Watcher` — reconcile on start and whenever `instances.json`,
  `approvals.json` or a file in `widgets/` changes.
- `McpServers` — the MCP client for `mcp` data sources (`mcp.json`).
- `Catalog` — `sources.json`. `Raster` — raster targets and their pages.
- `Library`, `Approvals` — saved widgets, approvals and pending requests;
  `Instances` also has the `instances.json` edits the MCP server uses
  (they keep keys they don't know).

Tests (`packages/daemon/test`) run it against a temp dir with `TestClock`:
schedule timing, reconcile (start / stop / restart / move-only), a failing
loader keeping the last good output, invalid files, and the live file watcher;
every size, raster pages by index path and `sources.json` (`outputs.test.ts`);
approvals (an unapproved shell source never runs, proven by a marker file;
approving runs it; a changed command asks again; a corrupt approvals file
approves nothing; the CLI); the MCP client against a fake stdio server; and
the compiled binary (`compiled.test.ts`: builds the default instances in a
temp data dir, a second daemon exits 75, the lock passes on after exit,
`OMNIWIDGET_PARENT_PID`).

The app (`apps/companion`) depends on `apps/swift-render` as a local package
and reuses `WidgetDocument` and `WidgetView` unchanged.

## WidgetKit

The companion app is also the host of omniwidget's real macOS widgets: the
Xcode build in `apps/macos` embeds a WidgetKit extension, and the app — or
its background agent, when enabled — runs widgetd and mirrors this data dir
into the App Group container the extension reads. See
[macOS widgets](macos-widgets.md).
