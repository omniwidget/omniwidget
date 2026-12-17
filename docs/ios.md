# iOS widgets

`apps/ios` builds **Omniwidget for iOS**: an app plus a WidgetKit extension
that puts omniwidget widgets on the Home Screen (small, medium, large) and the
Lock Screen (circular, rectangular, inline). Like the [macOS widgets](macos-widgets.md),
they are the IR drawn natively by `OmniWidgetUI.WidgetView`; WidgetKit can't
run web views or JavaScript inside a widget, so there's no other way.

There is no widgetd on a phone, so the data comes from two places:

1. **Synced from a Mac**: widgetd serves the instances it builds, read-only,
   over the local network; the phone mirrors them.
2. **Standalone on the phone**: a declarative widget's HTML (what Claude writes
   in chat) runs on the phone in JavaScriptCore, with its `http` sources loaded
   by URLSession.

```
Mac: widgetd ──instances.json, instances/<id>.json──▶ sync endpoint (opt-in, token, LAN)
                                                            │ GET /v1/snapshot
iPhone: Omniwidget.app ──▶ App Group: mac/…  ◀── on open, pull to refresh, BGAppRefreshTask
        HTML (paste, link, Open in) ──▶ JSC engine ──▶ App Group: phone/… (IR per size)
OmniwidgetWidgets.appex ◀──reads── App Group; refreshes due phone widgets itself (JSC + URLSession)
```

## The widget

One kind, **Omniwidget**, an `AppIntentConfiguration` whose one parameter,
**Widget**, lists every phone widget ("On this iPhone") and every synced Mac
instance ("From your Mac · id · size"). Unconfigured widgets show the first.
`Widgets/OmniwidgetWidget.swift`.

- **System families** draw the IR with `WidgetView(doc, hosted: true)`; the
  IR's background becomes the container background. Phone widgets are built
  in every size (small, medium, large), so each family gets its own layout;
  Mac instances have the one size widgetd built (as on macOS).
- **Accessory families** (Lock Screen) draw one value, chosen from the IR
  (`Compact` in `Shared/WidgetContent.swift`):
  1. the first non-empty `Text` styled `display` or `title` (a widget's
     headline number);
  2. else the first `Stat` or `Gauge`;
  3. else the most prominent `Text` (headline > body > caption);
  4. else the widget's title.

  The tree is walked depth first in document order, `Raster` is looked
  through, and Html, Image, Chart, Range, List, Badge and Button are skipped.
  A horizontal row made only of Texts counts as one Text (`4:42` + `PM` →
  `4:42 PM`). The label is the Stat's or Gauge's label, or for a Text the
  nearest muted Text before it, else the title. Circular shows the value over
  its label (a capacity ring for a Gauge), rectangular the title, label and
  value (a bar for a Gauge), inline `label value`.
- **Timeline**: one entry; reload `.after(max(refresh, 15 min))` (30 min
  without `refresh`). For a phone widget that is due, the extension first runs
  the engine itself (20 s budget), so phone widgets update without the app.
  The app also reloads timelines after every sync or load.
- **Taps**: the widget opens its page in the app (`omniwidget://widget?key=…`).
  On iOS a widget's links always go to the containing app first, which then:

| IR action | On iOS |
|---|---|
| `OpenUrl` | `Link` to the URL; the app opens http(s)/mailto in the browser |
| `Prompt` | `Link` to `omniwidget://prompt?text=…`; the app opens `claude://claude.ai/new?q=<text>` if Claude can open it (`LSApplicationQueriesSchemes`), else copies the text and says so |
| `Run` | inert |
| `SetState` (`data-set`) | `Button(intent:)` with `SetWidgetStateIntent` (`Widgets/Intents.swift`): runs in the extension, stores the values in `<group>/state/<key>.<family>.json` and WidgetKit redraws, as on macOS |

The IR's `relevance` (0–1) becomes `TimelineEntry.relevance`, which Smart
Stacks use to pick the widget to show.

**Claude's URL scheme on iOS is unverified.** `claude://claude.ai/new?q=` is
what Claude for Mac handles ([macOS widgets](macos-widgets.md#actions)); we
assume Claude for iOS registers the same scheme and prefill. If it doesn't,
`canOpenURL` is false (or the open fails) and the prompt goes to the
pasteboard, which was checked in the simulator (no Claude installed there).

## Standalone widgets: the JSC engine

`packages/core/src/jsc/engine.ts` is the declarative engine for
JavaScriptCore: `Declarative` (`define`, `load`, `preview`), `Template` and
`HtmlDialect` from `@omniwidget/core`, unchanged, plus a small API on
`globalThis.omniwidget`:

| Call | Returns |
|---|---|
| `inspect(html)` | JSON: title, size, refresh, sources (`available` = runs on iOS), errors, warnings |
| `preview(html, id, size?)` | IR JSON rendered with the `sample` data, no network |
| `build(html, id, "small,medium,large", done)` | `done(error, json)`: loads the http sources once, renders each size; `{ widgets: { size: IR }, status, title, refresh }` |

`apps/ios/engine/build.ts` bundles it with `Bun.build` (browser target, one
IIFE, minified, about 270 KB) into `apps/ios/build/omniwidget-engine.js`,
which both the app and the extension ship as a resource.
`Shared/DeclarativeEngine.swift` loads it into a `JSContext` on one serial
queue.

- **htmlparser2, dom-serializer, Effect Schema and `Intl` work in plain
  JSC**; nothing needed changing in core.
- **What JSC lacks is polyfilled** (`packages/core/src/jsc/polyfills.ts`, each
  only if missing): `fetch`, `Response`, `Headers`, `URL`, `URLSearchParams`,
  `AbortController`/`AbortSignal`, `Event`/`EventTarget`, `TextEncoder`/
  `TextDecoder` (UTF-8), `performance`, `queueMicrotask`, `setImmediate`,
  `console`. They are only as complete as Effect's `HttpClient` and the
  templates need: absolute URLs, text bodies, GET.
- **The native bridge** (Swift): `setTimeout`/`clearTimeout` on the engine's
  queue, and `__owNative.fetch(url, method, headersJson, timeoutMs, done)`
  backed by `URLSession` (ephemeral, http and https only, GET/HEAD only,
  bodies cut at 2 MB). Effect runs on its normal scheduler; promise jobs drain
  when each native call returns. HTTP requests carry no trace headers.
- **Sources**: only `http` runs on the phone. `shell` and `mcp` sources are
  reported `unavailable` (the app says "needs a Mac"); their names stay empty
  in the template and `{{$status.name}}` is `error`. A widget whose sources
  are all `shell`/`mcp` shows an **Unavailable on iPhone** view listing them.
  If every http source fails the build fails and the last good IR stays.
- **ATS**: plain `http://` URLs are blocked by App Transport Security except
  on the local network (`NSAllowsLocalNetworking`); `https` works everywhere.

Check the bundle in JavaScriptCore on a Mac (the same `JSContext` API, live
network):

```sh
apps/ios/engine/check.sh                       # the sample weather widget (Open-Meteo)
apps/ios/engine/check.sh my-widget.html small,medium
```

`packages/core/test/jsc.test.ts` runs the bundle in a bare `jsc` shell with a
fake native fetch (inspect, preview, multi-size build, unavailable sources,
failure, no trace headers).

### Adding widgets

The app reads a widget's HTML, shows a preview with its sample data and the
data it will load (and which sources need a Mac), and adds it after you tap
**Add**:

- **+ → Paste Widget HTML** (copy the widget from Claude's chat),
- **`omniwidget://add?html=<percent-encoded HTML>`**, the way a widget Claude
  writes in chat can land on the phone with one tap,
- **Open in Omniwidget** for `.html` files (share sheet, Files),
- **+ → Samples**: live weather (Open-Meteo), a static widget with a Prompt
  button, and a shell-only widget.

## Sync from a Mac

Off unless you ask for it. On the Mac:

```sh
bun run daemon sync              # widgetd + the sync endpoint; prints a QR code and link
OMNIWIDGET_SYNC=1 bun run daemon # same
bun run daemon sync pair         # just print the pairing code again
bun run daemon sync reset-token  # new token: phones must pair again
```

Scan the QR code with the iPhone Camera (it's
`omniwidget://pair?host=<LAN IP>&port=7787&token=…&name=…`) or enter the host,
port and token in the app (**Pair with a Mac…**, which also lists Macs found
over Bonjour).

### Protocol

| Request | Answer |
|---|---|
| `GET /v1/ping` | `{ ok, protocol: 1, name }` |
| `GET /v1/instances.json` | the data dir's `instances.json`, as on disk |
| `GET /v1/instances/<id>.json` | one instance's encoded IR (`id` must be a valid instance id) |
| `GET /v1/snapshot` | `{ protocol, generatedAt, instances, documents: { <id>: IR } }`, what the phone uses |

Every request needs `Authorization: Bearer <token>`; responses are JSON with
`Cache-Control: no-store`. 401 without the right token, 403 for a client
outside the local network, 405 for anything but GET/HEAD, 404 for everything
else. The phone mirrors the snapshot into its App Group (`mac/instances.json`,
`mac/instances/<id>.json`, removing instances the Mac no longer has) on open,
on pull to refresh and in `BGAppRefreshTask` (`dev.omniwidget.refresh`,
earliest every 15 min, at iOS's discretion), then reloads the timelines. If
the Mac's address changed, the phone looks it up again over Bonjour by name.

Settings: `OMNIWIDGET_SYNC_HOST` (bind address, default `0.0.0.0`),
`OMNIWIDGET_SYNC_PORT` (default 7787), `OMNIWIDGET_SYNC_BONJOUR=0` to not
advertise. Code: `packages/daemon/src/Sync.ts`; tests:
`packages/daemon/test/sync.test.ts` (token required, read-only, nothing but
the two kinds of file, path traversal, LAN-only, token file mode, a real
socket on loopback).

### Security model

- **Opt-in.** Nothing listens unless widgetd runs with `sync` or
  `OMNIWIDGET_SYNC=1`.
- **Read-only and narrow.** Only `instances.json` and `instances/<id>.json`;
  never approvals, `mcp.json` (which can hold server credentials), saved
  widget sources, web tiles or the token. There is no write path.
- **Token.** 256 random bits in `<dataDir>/sync-token` (mode 0600), compared
  in constant time. On the phone it lives only in the Keychain
  (`AfterFirstUnlockThisDeviceOnly`, so background refresh can use it and it
  doesn't leave the device in backups); the host and port are in the App
  Group's defaults. `sync reset-token` revokes every phone.
- **LAN only.** Clients must come from loopback, RFC 1918, link-local,
  100.64/10 (CGNAT, e.g. Tailscale) or IPv6 loopback/link-local/ULA;
  anything else gets 403 before the token is checked. The Bonjour TXT record
  has only `v=1` and `path=/v1`.
- **Not covered.** It's plain HTTP: anyone on the same network who can
  sniff traffic can read the token and the widgets' contents (which may
  include data from approved shell or MCP sources). Use it on networks you
  trust; TLS with a pinned self-signed certificate is the obvious next step.
  There's no rate limit (a 256-bit token isn't guessable). Binding to
  `0.0.0.0` exposes the port on every interface, filtered by the LAN check;
  set `OMNIWIDGET_SYNC_HOST` to one address to narrow it.

## Build

Needs Xcode (built with 27.2, iOS 27.2 SDK), XcodeGen and Bun. The simulator
needs no signing or team.

```sh
cd apps/ios
./build.sh             # bundle the engine, xcodegen, build for the iOS Simulator
./build.sh run         # … install and launch on the booted simulator
./build.sh snapshot    # … launch with -snapshot, copy the PNGs to apps/ios/build/snapshots
./build.sh device      # Release for a device: needs Local.xcconfig with DEVELOPMENT_TEAM
```

Launch arguments: `-snapshot` (below), `-open phone/<id>` (open a widget's
page, for screenshots), `-url <url>` (handle a URL at launch as if it had been
opened, which skips the simulator's "Open in Omniwidget?" prompt).

### Checking it in the simulator

```sh
xcrun simctl boot "iPhone 17 Pro"
apps/ios/build.sh snapshot
xcrun simctl shutdown all
```

`-snapshot` runs the engine directly on the live weather sample
(`engine-weather.json`: inspect, preview and the live build for every size
with source status), adds the three samples as phone widgets (loading them),
syncs if paired, then draws every widget in every family with the extension's
own views in a WidgetKit-like frame: `<origin>-<id>-<family>.png` and one
sheet per widget, `<origin>-<id>.png`. To include Mac widgets, run widgetd
with sync on this Mac and pair the simulator over loopback:

```sh
OMNIWIDGET_DATA_DIR=/tmp/ow bun run daemon sync &
xcrun simctl launch booted dev.omniwidget.ios -url "omniwidget://pair?host=127.0.0.1&port=7787&name=mac&token=$(cat /tmp/ow/sync-token)"
```

## On a device

Not tested on hardware; this needs a team:

- An Apple Development certificate and a team in `Local.xcconfig`; with
  automatic signing Xcode registers the bundle ids and the App Group
  (`group.<bundle id>`, the iOS form; macOS uses `<TEAMID>.…`). Free personal
  teams may not get App Groups; a paid membership does.
- The first sync asks for **Local Network** permission
  (`NSLocalNetworkUsageDescription`, `NSBonjourServices`).
- Background refresh, WidgetKit's reload budget, Claude's URL scheme, the
  Camera QR flow and the Lock Screen's vibrant rendering can only be judged
  on a device.

## Open problems

- Not run on a device; widgets were never placed on a simulator Home Screen
  either (no headless way): the extension builds, embeds and its views are
  what the snapshots draw.
- Accessory snapshots approximate the Lock Screen (white on dark), not its
  vibrant or tinted rendering modes; `AccessoryWidgetBackground` and
  capacity gauges look different inside a real widget.
- Mac instances have one size; a small instance placed large is stretched
  (as on macOS). Phone widgets don't have this problem.
- The app and the extension can both rewrite `phone/widgets.json`; writes are
  atomic but not locked, so a load result can rarely be lost (the next one
  fixes it).
- No share *extension*: HTML arrives by paste, link or "Open in" for files.
- Plain-HTTP sync (see the security model); no TLS yet.
- `Html` nodes show the placeholder, as on macOS (no Raster snapshots yet).
