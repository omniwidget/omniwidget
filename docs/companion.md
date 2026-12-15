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
**Open Data Folder**, **Reload** and **Quit**. Drag a widget anywhere to move
it; right-click it to hide it.

Both use `~/Library/Application Support/omniwidget` unless
`OMNIWIDGET_DATA_DIR` is set — set it the same for both:

```sh
OMNIWIDGET_DATA_DIR=/tmp/ow bun run daemon
OMNIWIDGET_DATA_DIR=/tmp/ow apps/companion/.build/release/omniwidget-companion
```

Nothing is installed as a login item or LaunchAgent; start them yourself (or
add your own LaunchAgent for `bun …/main.ts` if you want widgetd always on).

## The data dir

```
<dataDir>/instances.json         what's on the desktop
<dataDir>/instances/<id>.json    encoded Ir.Widget for each instance (widgetd)
<dataDir>/instances/<id>.html    the same widget through @omniwidget/web (widgetd)
```

widgetd writes every file atomically (temp file + rename), so readers never
see half a widget. If a refresh fails (the loader errors, settings don't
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
| `widget` | A registered source's `id` (see below). |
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
- `Daemon` — `reconcile` (diff `instances.json` against the running fibers,
  kept in a `FiberMap`) and `running`.
- `Watcher` — reconcile on start and whenever `instances.json` changes.

Tests (`packages/daemon/test`) run it against a temp dir with `TestClock`:
schedule timing, reconcile (start / stop / restart / move-only), a failing
loader keeping the last good output, invalid files, and the live file watcher.

The app (`apps/companion`) depends on `apps/swift-render` as a local package
and reuses `WidgetDocument` and `WidgetView` unchanged.

## WidgetKit (later)

A WidgetKit extension needs an Xcode project and signing, so it isn't built
here, but the data dir is already the right shape for one: point
`OMNIWIDGET_DATA_DIR` at an App Group container
(`~/Library/Group Containers/<team>.omniwidget/`) shared by the companion app
and the extension. The extension's `TimelineProvider` reads
`instances/<id>.json`, decodes `WidgetDocument` and renders `WidgetView` (the
same view the app uses); the app, which already watches those files, calls
`WidgetCenter.shared.reloadTimelines(ofKind:)` after a write, and each widget's
`refresh` becomes the timeline's reload policy. Web tiles would have to be
lowered to `Raster` snapshots first, since WidgetKit can't host a web view.
