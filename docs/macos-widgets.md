# macOS widgets (WidgetKit)

`apps/macos` builds **Omniwidget.app**: the companion app (menu bar, floating
panels) plus a WidgetKit extension, **OmniwidgetWidgets.appex**, so omniwidget
instances show up in the system widget gallery — on the desktop and in
Notification Center — drawn natively by the same `OmniWidgetUI.WidgetView` as
`owrender` and the panels. The app also carries widgetd itself (compiled) and
a background agent that keeps the widgets updating from login, with no
terminal and without the app running.

WidgetKit can't run web views or JavaScript, so this is the IR → SwiftUI path;
`Html` nodes are drawn from raster snapshots the app makes (a last resort; a
placeholder until the snapshot exists).

## How it fits together

```
            host = OmniwidgetAgent (background agent, when enabled) or Omniwidget.app
host ──runs──▶ Contents/Helpers/widgetd ──writes──▶ <dataDir>/instances.json, instances/<id>.json, <id>.<size>.json
host ──mirrors──▶ ~/Library/Group Containers/<TEAMID>.dev.omniwidget/
                  then WidgetCenter.reloadTimelines(ofKind: "Omniwidget")
OmniwidgetWidgets.appex ──XPC──▶ agent: widgetJSON(instance, family)   (fresh, straight from the data dir)
                        ◀──reads── App Group files                     (fallback; and raster PNGs)
```

- widgetd writes to its data dir as before
  (`~/Library/Application Support/omniwidget` or `$OMNIWIDGET_DATA_DIR`).
  Exactly one process **hosts** the widgets — runs widgetd, mirrors, reloads
  and rasterizes: the background agent when it's enabled, otherwise the app
  while it runs. See [Background agent](#background-agent).
- The host (not sandboxed) copies `instances.json`, `instances/*.json` (every
  size) and the raster PNGs in `instances/<id>.<size>.raster/` into the App
  Group container whenever they change (debounced 0.3 s, only files whose
  bytes differ, removing ones that were removed; also after each rasterizer
  pass, since the watchers don't see the raster subdirectories) and reloads
  the widget timelines. `Host/WidgetMirror.swift`.
- The extension (sandboxed, App Group entitlement only) declares one kind,
  **Omniwidget**, an `AppIntentConfiguration` for systemSmall, Medium, Large
  and ExtraLarge. Its configuration intent has one parameter, **Widget
  instance**, an `AppEntity` listed from the mirrored `instances.json`
  (title from the instance's IR, subtitle `id · size`). Unconfigured widgets
  show the first instance. `Widgets/OmniwidgetWidget.swift`.
- The timeline is one entry: the instance's IR drawn with
  `WidgetView(doc, hosted: true)` — no fixed frame, padding or background; WidgetKit
  gives the frame and content margins and the IR's `appearance.background`
  becomes the `.containerBackground`. The IR comes from the agent over XPC
  when it answers within 0.75 s (`Widgets/LiveData.swift`), else from the App
  Group files. Reload policy: with the agent, `.never` — the agent reloads the
  timelines after each widgetd write; without it,
  `.after(now + max(refresh, 15 min))` (30 min if the IR has no `refresh`), to
  stay in WidgetKit's budget, plus the app's `reloadTimelines` after each
  write (WidgetKit may throttle either).
- **Per-family layouts.** The extension draws the layout widgetd built for
  the family's size: systemSmall → `<id>.small.json`, systemMedium →
  `<id>.medium.json`, systemLarge and systemExtraLarge → `<id>.large.json`.
  When the source has no such size it falls back to `<id>.json` (the
  instance's own size), which is then stretched or clipped. Raster snapshots
  come from `<id>.<size>.raster/` for the layout drawn (`AppGroup.swift`,
  `GroupStore.document(_:family:)`).
- Placeholder and gallery preview: a built-in sample sun widget.
- **Content margins.** The layouts don't pad themselves in hosted mode, so
  the extension keeps WidgetKit's content margins (no
  `.contentMarginsDisabled()`, which suits widgets that draw edge to edge and
  pad themselves). The families: systemSmall, Medium and Large draw the
  matching widgetd layout; ExtraLarge draws the large one, wider.
- **Relevance.** The entry's `TimelineEntry.relevance` is the IR's
  `relevance` (0–1, `<ow-widget relevance>`), so a widget can say when it
  matters (Countdown on the day, GitHub PRs while reviews wait) and Smart
  Stacks can rotate it to the top. `AppIntentTimelineProvider.relevance()`
  (macOS 15+) isn't used: it takes RelevanceKit contexts (dates, places),
  not a score, and the IR has no such context yet.

Code sharing: the app target compiles `apps/companion/Sources/OmniWidgetCompanion`
directly (all but its `main.swift`, replaced by `apps/macos/App/main.swift`)
and links `apps/swift-render` as a local package. `swift build` in
`apps/companion` keeps working and still produces the standalone
`omniwidget-companion` (without the WidgetKit mirror).

## Background agent

What AirBuddy does, for omniwidget: a helper that is always running, that the
widget asks for fresh data, and that tells WidgetKit when to reload.

**Turn it on**: menu bar → **Settings…** → **Background** → **Run in background
at login**. macOS may want you to allow it: the status then reads *requires
approval* and **Open Login Items** takes you to System Settings → General →
Login Items, where Omniwidget is listed under "Allow in the Background". The
same tab has **Open Omniwidget at login** (`SMAppService.mainApp`), for the
menu bar app and its panels; the desktop widgets don't need it.

What's in the bundle:

```
Omniwidget.app/Contents/
  Helpers/widgetd                                   widgetd, `bun build --compile` (embed-helpers.sh)
  Library/LoginItems/OmniwidgetAgent.app            the agent (LSUIElement: no Dock icon, no menu)
  Library/LaunchAgents/dev.omniwidget.app.agent.plist   its launchd job, for SMAppService.agent(plistName:)
```

The job (template `LaunchAgent/agent.plist`, names filled in from build
settings): `BundleProgram` = the agent's executable relative to the app,
`RunAtLoad`, `KeepAlive`, `AssociatedBundleIdentifiers` = the app, and
`MachServices` = `$(OMNIWIDGET_AGENT_MACH_SERVICE)`, which is
`<TEAMID>.dev.omniwidget.agent` (the App Group plus `.agent`). Label and
bundle id: `$(OMNIWIDGET_BUNDLE_ID).agent`. All in `Base.xcconfig`; nothing
hard-codes a Team ID.

The agent (`Agent/`, plus the shared `Host/` and a few companion files):

- **runs widgetd** (`Host/WidgetdSupervisor.swift`): the embedded binary,
  with the agent's environment (so the same data dir rule), a `PATH` that
  adds `~/.bun/bin`, `/opt/homebrew/bin` and `/usr/local/bin` for shell data
  sources, and output in `~/Library/Logs/Omniwidget/widgetd.log`. A crash
  restarts it after 1 s, doubling to 60 s (reset after a minute's run). widgetd
  holds `<dataDir>/widgetd.lock` (an `flock`, so never stale): a second
  widgetd for the same data dir — say `bun run daemon` in a terminal — exits
  with 75, and the agent tries again every 15 s, taking over when that one
  stops. widgetd gets `OMNIWIDGET_PARENT_PID` and exits within 2 s of its host
  dying, so it can't linger holding the lock;
- **mirrors and reloads** as the app did (`Host/WidgetMirror.swift`, moved
  from `App/`), and calls `reloadTimelines` once at start;
- **rasterizes** `Html` nodes (the companion's `Rasterizer`, in an offscreen
  window), since there are no panels to trigger it;
- **serves XPC** on its Mach service (`Agent/AgentService.swift`, interface in
  `Shared/AgentProtocol.swift`): `widgetJSON(instance:family:)` — the
  `<id>.<size>.json` for the family (else `<id>.json`) read straight from the
  data dir, so it's never behind the mirror; `refresh()` — mirror and reload
  now; `status()` — for the Settings tab. Only clients signed by the same team
  may connect (`setConnectionCodeSigningRequirement`). Because the service is
  in the job's `MachServices`, launchd starts the agent on first lookup.

The extension is sandboxed; its entitlements add
`com.apple.security.temporary-exception.mach-lookup.global-name` =
`$(OMNIWIDGET_AGENT_MACH_SERVICE)` (a name that starts with the App Group may
be allowed without it). `Widgets/LiveData.swift` connects with
`NSXPCConnection(machServiceName:)` and gives up after 0.75 s; the Provider
then reads the App Group as before. Raster PNGs always come from the App
Group.

**No double writers.** `App/Background.swift` decides who hosts: if
`SMAppService.agent(…).status` is `.enabled`, the app stops its mirror and its
widgetd and turns its rasterizer off; otherwise (off, or waiting for
approval) the app hosts while it runs. It re-checks every 5 s, so approving
or removing the agent in System Settings hands over either way. Turning the
agent on stops the app's widgetd (and waits for it to exit) before
registering. The `instances.json` lock convention is unchanged: the agent
never writes `instances.json`, and the app's edits still take its lock.

### Verify it

```sh
label=dev.omniwidget.app.agent                   # $(OMNIWIDGET_BUNDLE_ID).agent
launchctl print gui/$UID/$label | head -40       # state = running, pid, the MachServices endpoint
pgrep -fl Contents/Helpers/widgetd               # one widgetd, child of the agent
cat ~/Library/Application\ Support/omniwidget/widgetd.lock   # its pid
tail -f ~/Library/Logs/Omniwidget/widgetd.log
/usr/bin/log stream --predicate 'process == "OmniwidgetAgent"'   # "serving XPC", mirror lines
```

Quit Omniwidget.app: the desktop widgets keep updating. `kill` the agent:
launchd restarts it (KeepAlive) and widgetd with it. Settings → Background
shows the agent's pid and widgetd's state over XPC.

Testing without registering anything: run the agent's executable by hand with
scratch dirs — `OMNIWIDGET_APP_GROUP_DIR` stands in for the App Group
container, so the real widgets' copy isn't touched (XPC isn't reachable that
way, since launchd doesn't own the service):

```sh
OMNIWIDGET_DATA_DIR=/tmp/ow OMNIWIDGET_APP_GROUP_DIR=/tmp/ow-group \
  build/DerivedData/Build/Products/Release/Omniwidget.app/Contents/Library/LoginItems/OmniwidgetAgent.app/Contents/MacOS/OmniwidgetAgent
```

## Actions

| IR action | In a widget |
|---|---|
| `OpenUrl` | `Link(destination: url)` around the button / list item |
| `Prompt` | `Link` to `claude://claude.ai/new?q=<text>`: Claude opens a new chat with the prompt in the composer (not sent) |
| `SetState` | `Button(intent: SetWidgetStateIntent(…))` — paging, tabs, toggles ([below](#widget-local-state)) |
| `Run` | `Link` to `omniwidget://run?instance=<id>&command=<text>`: Omniwidget.app shows the command and runs it only when you click **Run** (or copies it). The widget never runs anything |

OpenUrl, Prompt and Run go through `ActionWrapper` and SetState through
`StateButtonWrapper`, environment values `OmniWidgetUI` offers: hosts make
`Button` nodes and list items interactive; without them (owrender) actions are
drawn but inert and state buttons are plain SwiftUI buttons.

**Run links.** Any app or web page can open an `omniwidget://` URL, so the app
(`App/RunRequest.swift`) only offers a command that is a Run action in the
instance's current IR (in any size it was built in, any state); anything else
is refused with a warning. Commands run as you with `/bin/sh -c` in your home
folder, like widgetd's shell sources, and the app shows the exit status and the
end of the output. The scheme is registered in `App/Info.plist`; the companion's
`AppDelegate.openURLs` hook hands the URL over.

### Widget-local state

Paging, tabs and toggles ([State](ir.md#state)) work in the widget, with the
same rules as every other surface:

- `SetWidgetStateIntent` (`Widgets/Intents.swift`) carries the instance id,
  the family, the variable, the operation and the value (as text). It runs in
  the extension's process, reads the family's layout from the App Group,
  applies the action with `WidgetState.apply` (clamped to the bounds) and
  stores the result. WidgetKit then reloads the timeline.
- Values live in `<group>/state/<instance>.<family>.json` (one small JSON per
  instance and family, written atomically; `Widgets/WidgetStateStore.swift`).
  Each family keeps its own values, since each draws its own layout (a large
  list pages differently from a medium one). The mirror never touches
  `state/`.
- The timeline provider loads the values into the entry, and the entry view
  draws `WidgetView(doc, hosted: true, state: values)`: `Stack.when` and
  `List.page` follow them, values that a refresh made invalid are normalized
  (clamped or reset), a button at a bound is drawn disabled (not a button at
  all) and a `set` button for the current value is drawn selected.
- Two placed widgets showing the same instance in the same family share
  their values (WidgetKit gives a widget no identity of its own beyond its
  configuration).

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

Needs Xcode (built with 27.2), XcodeGen (`brew install xcodegen`), bun with
`bun install` done at the repository root (the build compiles widgetd), and an
**Apple Development** certificate. No provisioning profile or portal setup:
on macOS an App Group named `<TEAMID>.<anything>` is accepted with
development signing.

```sh
cd apps/macos
cp Local.xcconfig.example Local.xcconfig   # set DEVELOPMENT_TEAM (gitignored)
./build.sh install                          # xcodegen + xcodebuild + copy to ~/Applications
                                            # (and restarts the background agent if it's running)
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

A build phase, `embed-helpers.sh`, compiles `packages/daemon/src/main.ts`
into `Contents/Helpers/widgetd` (`bun build --compile`; bun from
`$OMNIWIDGET_BUN`, `~/.bun/bin`, `/opt/homebrew/bin` or `/usr/local/bin`),
signs it with the app's identity, the hardened runtime and the JIT exceptions
in `Helpers/widgetd.entitlements`, and writes the LaunchAgent plist. The
compiled widgetd can't load `Platform.layer`'s lazy imports, so `main.ts`
provides the Bun platform itself (`layerWith` in `Daemon.ts`).

The generated `Omniwidget.xcodeproj`, `build/` and `Local.xcconfig` are gitignored.

### Checking it without a GUI

```sh
app=~/Applications/Omniwidget.app
codesign -d --entitlements - "$app"                                   # application-groups
codesign -d --entitlements - "$app/Contents/PlugIns/OmniwidgetWidgets.appex"  # + app-sandbox, mach-lookup
codesign -d --entitlements - "$app/Contents/Library/LoginItems/OmniwidgetAgent.app"
plutil -p "$app"/Contents/Library/LaunchAgents/*.plist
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

Turn on **Settings → Background → Run in background at login** and the
widgets keep updating without the app (see [Background agent](#background-agent)).
Without it, keep the app running (menu bar): it runs widgetd and the mirror
itself; hide its floating panels from the menu if you only want the system
widgets.

## Open problems

- systemExtraLarge has no layout of its own: it draws the large one, wider.
- WidgetKit throttles reloads; a widgetd `refresh` of 60 s won't be honoured
  minute by minute on the desktop.
- Raster snapshots exist only while a host runs (the agent or the app makes
  them); a widget whose PNGs haven't been made yet shows the placeholder for
  those nodes. While the agent hosts, the app's panels pick up new PNGs at
  the instance's next rewrite, not at once.
- Whether `WidgetCenter.reloadTimelines` from the agent (a separate app
  nested in Omniwidget.app, not the extension's containing app) reaches the
  widgets hasn't been checked on a desktop. If it doesn't, widgets on the
  `.never` policy only change when WidgetKit asks again; the policy is one
  line in `Provider.timeline` (`Widgets/OmniwidgetWidget.swift`).
- The agent, its XPC service, SMAppService registration and Login Items
  approval were built and signed but not registered on the development
  machine; supervision (restart, the widgetd lock, hand-over, exit with the
  host) was checked by running the agent's executable by hand.
- Snapshot sizes are approximate (macOS widget sizes vary by display), and the
  desktop's vibrant/accented rendering mode (when windows cover the desktop)
  isn't simulated.
- The extension's live behaviour on the desktop (entity picker, Links, state
  buttons, Run links, relevance) was verified only by building, signing,
  registration (`pluginkit`), the App Intents metadata in the bundle and the
  ImageRenderer snapshots, not by placing a widget and clicking it.
- `--widget-snapshot` draws every state variable at its default.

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
