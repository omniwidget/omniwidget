# macOS widgets (WidgetKit)

`apps/macos` builds **Omniwidget.app**: the companion app (menu bar, floating
panels) plus a WidgetKit extension, **OmniwidgetWidgets.appex**, so omniwidget
instances show up in the system widget gallery — on the desktop and in
Notification Center — drawn natively by the same `OmniWidgetUI.WidgetView` as
`owrender` and the panels.

WidgetKit can't run web views or JavaScript, so this is the IR → SwiftUI path;
`Html` nodes are drawn from raster snapshots the app makes (a last resort; a
placeholder until the snapshot exists).

## How it fits together

```
widgetd ──writes──▶ <dataDir>/instances.json, instances/<id>.json, <id>.<size>.json
                           │  (watched by the app)
Omniwidget.app ──mirrors──▶ ~/Library/Group Containers/<TEAMID>.dev.omniwidget/
                           │  then WidgetCenter.reloadTimelines(ofKind: "Omniwidget")
OmniwidgetWidgets.appex ◀──reads── (sandboxed: the App Group is all it can see)
```

- widgetd is unchanged and still writes to its data dir
  (`~/Library/Application Support/omniwidget` or `$OMNIWIDGET_DATA_DIR`).
- The app (not sandboxed) copies `instances.json`, `instances/*.json` (every
  size) and the raster PNGs in `instances/<id>.<size>.raster/` into the App
  Group container whenever they change (debounced 0.3 s, only files whose
  bytes differ, removing ones that were removed; also after each rasterizer
  pass, since the watchers don't see the raster subdirectories) and reloads
  the widget timelines. `App/WidgetMirror.swift`.
- The extension (sandboxed, App Group entitlement only) declares one kind,
  **Omniwidget**, an `AppIntentConfiguration` for systemSmall, Medium, Large
  and ExtraLarge. Its configuration intent has one parameter, **Widget
  instance**, an `AppEntity` listed from the mirrored `instances.json`
  (title from the instance's IR, subtitle `id · size`). Unconfigured widgets
  show the first instance. `Widgets/OmniwidgetWidget.swift`.
- The timeline is one entry: the instance's IR drawn with
  `WidgetView(doc, hosted: true)` — no fixed frame, padding or background; WidgetKit
  gives the frame and content margins and the IR's `appearance.background`
  becomes the `.containerBackground`. Reload policy:
  `.after(now + max(refresh, 15 min))` (30 min if the IR has no `refresh`), to
  stay in WidgetKit's budget. The real updates come from the app's
  `reloadTimelines` after each widgetd write (WidgetKit may still throttle
  those).
- **Per-family layouts.** The extension draws the layout widgetd built for
  the family's size: systemSmall → `<id>.small.json`, systemMedium →
  `<id>.medium.json`, systemLarge and systemExtraLarge → `<id>.large.json`.
  When the source has no such size it falls back to `<id>.json` (the
  instance's own size), which is then stretched or clipped. Raster snapshots
  come from `<id>.<size>.raster/` for the layout drawn (`AppGroup.swift`,
  `GroupStore.document(_:family:)`).
- Placeholder and gallery preview: a built-in sample sun widget.

Code sharing: the app target compiles `apps/companion/Sources/OmniWidgetCompanion`
directly (all but its `main.swift`, replaced by `apps/macos/App/main.swift`)
and links `apps/swift-render` as a local package. `swift build` in
`apps/companion` keeps working and still produces the standalone
`omniwidget-companion` (without the WidgetKit mirror).

## Actions

| IR action | In a widget |
|---|---|
| `OpenUrl` | `Link(destination: url)` around the button / list item |
| `Prompt` | `Link` to `claude://claude.ai/new?q=<text>`: Claude opens a new chat with the prompt in the composer (not sent) |
| `Run` | inert — WidgetKit can't run commands; widgets only run Links and App Intents, and a shell command from a widget tap isn't something we want anyway |

Both actions go through `ActionWrapper`, an environment value `OmniWidgetUI`
now offers: hosts can make `Button` nodes and list items interactive; without
one (owrender, panels) they're drawn but inert, as before.

**Claude's URL scheme.** `/Applications/Claude.app/Contents/Info.plist` registers
`claude:` (and an MSAL auth scheme). In the app's main-process bundle
(`.vite/build/index.chunk-*.js`, function handling `open-url`) the handler
switches on the URL host: for `claude://claude.ai/new` it reads `q`
(truncated to a max length) and loads `https://claude.ai/new?q=…` in the main
window — the composer prefill; `surface=cowork|chat` and `composer=mini` are
also read. `claude://cowork/new?q=…` and `claude://code/new?q=…` (or `prompt=`)
exist for Cowork and Claude Code. Deep links can be disabled by enterprise
policy (`disableDeepLinks`). Because a prefill parameter exists, Prompt is a
plain `Link` — no App Intent and no round trip through Omniwidget.app, so it
works while the app isn't running. (The fallback the brief described — copy
to the pasteboard and open Claude from the host app — isn't needed.)

## Build

Needs Xcode (built with 27.2), XcodeGen (`brew install xcodegen`) and an
**Apple Development** certificate. No provisioning profile or portal setup:
on macOS an App Group named `<TEAMID>.<anything>` is accepted with
development signing.

```sh
cd apps/macos
cp Local.xcconfig.example Local.xcconfig   # set DEVELOPMENT_TEAM (gitignored)
./build.sh install                          # xcodegen + xcodebuild + copy to ~/Applications
```

Your Team ID is the **OU** of the certificate, not the id in parentheses in
its name (that's the member id):

```sh
security find-certificate -a -c "Apple Development" -p | openssl x509 -noout -subject
```

If several certificates share a name, pin one in `Local.xcconfig` with
`CODE_SIGN_IDENTITY = <SHA-1>` (from `security find-identity -v -p codesigning`).
`OMNIWIDGET_BUNDLE_ID` (default `dev.omniwidget.app`; the extension is
`<id>.widgets`) can be overridden there too. The App Group is
`$(DEVELOPMENT_TEAM).dev.omniwidget`, substituted into both entitlements files
and both Info.plists (`OmniwidgetAppGroup`, read at runtime).

`build.sh` runs:

```sh
xcodegen generate
xcodebuild -project Omniwidget.xcodeproj -scheme Omniwidget -configuration Release \
  -derivedDataPath build/DerivedData -destination 'platform=macOS' build
```

The generated `Omniwidget.xcodeproj`, `build/` and `Local.xcconfig` are gitignored.

### Checking it without a GUI

```sh
app=~/Applications/Omniwidget.app
codesign -d --entitlements - "$app"                                   # application-groups
codesign -d --entitlements - "$app/Contents/PlugIns/OmniwidgetWidgets.appex"  # + app-sandbox
codesign --verify --deep --strict "$app"
open -g "$app"; pluginkit -m -v -i dev.omniwidget.app.widgets       # registered after first launch

# Mirror once, then draw every instance in every family (the extension's own
# content view in a WidgetKit-like frame: 16 pt margins, container background):
"$app/Contents/MacOS/Omniwidget" --widget-snapshot out/widgets
#   out/widgets/<id>-<family>.png and out/widgets/widgets.png (all of them on one sheet)
```

`--widget-snapshot` rasterizes stale `Html` nodes first and draws each family
with the layout the extension would pick. Note that it mirrors the data dir
it's given (`OMNIWIDGET_DATA_DIR`) into the real App Group container, which
the installed widgets read: run it again with your normal data dir, or
launch the app, to put your own widgets back.

`--snapshot <dir>` still renders the companion panels, as
`omniwidget-companion --snapshot` does. Both honour `OMNIWIDGET_DATA_DIR`.

## Adding a widget (manual)

There's no API to put a widget on the desktop. After launching Omniwidget.app
once (with widgetd running):

1. Right-click the desktop → **Edit Widgets…** (or open Notification Center →
   **Edit Widgets**).
2. Search **Omniwidget**, pick a size, drag it to the desktop.
3. Right-click the widget → **Edit "Omniwidget"** → choose the **Widget
   instance**.

Keep the app running (menu bar) so widget updates reach WidgetKit; hide its
floating panels from the menu if you only want the system widgets. Nothing is
installed as a login item.

## Open problems

- systemExtraLarge has no layout of its own: it draws the large one, wider.
- WidgetKit throttles reloads; a widgetd `refresh` of 60 s won't be honoured
  minute by minute on the desktop.
- Raster snapshots exist only while the app runs (it makes them); a widget
  whose PNGs haven't been made yet shows the placeholder for those nodes.
- Snapshot sizes are approximate (macOS widget sizes vary by display), and the
  desktop's vibrant/accented rendering mode (when windows cover the desktop)
  isn't simulated.
- The extension's live behaviour on the desktop (entity picker, Links) was
  verified only by building, signing, registration (`pluginkit`) and the
  ImageRenderer snapshots, not by placing a widget.

## Not in the widget gallery?

What got it listed on the first machine, in order (which step mattered isn't
known):

1. One registered copy. Xcode build folders and old worktrees register their
   own Omniwidget.app with the same bundle ids. `./build.sh install`
   unregisters its build output and registers the installed app (in
   `/Applications` if a copy is there, else `~/Applications`); check with
   `pluginkit -m -v -i dev.omniwidget.app.widgets` (one entry, marked `+`).
2. `killall chronod NotificationCenter` (both restart on their own), then
   relaunch Omniwidget.app and reopen the gallery.

`chronod` logs "Requested to add extension, but purging instead because we
shouldn't cache it" for this development-signed extension, even while it
works: that means its widget list isn't cached, not that it's rejected.
Read it with `/usr/bin/log show --predicate 'process == "chronod"'` (in zsh,
plain `log` is a shell builtin).

The gallery's per-widget picker lists the instances widgetd is running
(`instances.json`); with none placed it has nothing to offer.
