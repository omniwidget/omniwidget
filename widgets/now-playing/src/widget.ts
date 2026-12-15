/**
 * Now Playing — the track playing in Music or Spotify: title, artist,
 * album, a progress bar and previous / play-pause / next buttons. Reads the
 * apps through `osascript` (JavaScript for Automation) without launching
 * one that isn't open (macOS only).
 */
import { Effect, Schema } from "effect"
import { Adapters, type Ir, type Source } from "@omniwidget/core"
import { control, type Pick, pick, type Player, PlayerReport, script, type Track } from "./player.ts"
import { run } from "./shell.ts"

export const Settings = Schema.Struct({
  /** Apps to ask, in order of preference when more than one is playing. */
  players: Schema.Array(Schema.Literals(["Music", "Spotify"])).check(Schema.isBetweenLength(1, 2), Schema.isUnique()),
  /** Previous, play/pause and next buttons (hosts ask before running them). */
  showControls: Schema.Boolean
})
export type Settings = typeof Settings.Type

export interface NowPlayingData {
  readonly now: Pick
  /** From the settings: draw playback buttons. */
  readonly controls: boolean
}

const ID = "now-playing"
const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(PlayerReport))

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const out = yield* run(ID, "osascript", ["-l", "JavaScript", "-e", script(settings.players)]).pipe(Effect.timeout("10 seconds"))
  const report = yield* decodeReport(out.trim())
  return { now: pick(report), controls: settings.showControls } satisfies NowPlayingData
}, (effect) =>
  effect.pipe(
    Effect.mapError((cause) =>
      cause._tag === "AdapterError" ? cause : new Adapters.AdapterError({ adapter: ID, message: "Could not read what's playing", cause })
    )
  ))

// ── views ──────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`
}

/** The label in the middle of the record takes each app's colour. */
const LABEL: Record<Player, string> = { Music: "#FF7A59", Spotify: "#34D399" }

/**
 * A placeholder cover drawn as a vector: a record on a dark sleeve, its
 * label in the app's colour (album art would need private frameworks or the
 * app writing files).
 */
export const cover = (player: Player | undefined, size: number, label: string) => {
  const tint = player ? LABEL[player] : "#9CA3AF"
  return `<svg viewBox="0 0 48 48" width="${size}" height="${size}" aria-label="${esc(label)}">
    <defs><linearGradient id="np-sleeve" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3A3342"/><stop offset="1" stop-color="#2A2430"/></linearGradient></defs>
    <rect width="48" height="48" rx="8" fill="url(#np-sleeve)"/>
    <circle cx="24" cy="24" r="18" fill="#121014"/>
    <g fill="none" stroke="#FFFFFF" stroke-opacity=".08" stroke-width=".8"><circle cx="24" cy="24" r="15.5"/><circle cx="24" cy="24" r="13"/><circle cx="24" cy="24" r="10.5"/></g>
    <path d="M11.5 17.5a14 14 0 0 1 8-7" fill="none" stroke="#FFFFFF" stroke-opacity=".22" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="24" cy="24" r="6.5" fill="${tint}"/>
    <circle cx="24" cy="24" r="1.4" fill="#121014"/>
  </svg>`
}

const controls = (t: Track) =>
  `<div data-direction="horizontal" data-gap="4">
    <button data-run="${esc(control(t.player, "previous track"))}">⏮︎</button>
    <button data-run="${esc(control(t.player, "playpause"))}">${t.state === "playing" ? "⏸︎" : "▶︎"}</button>
    <button data-run="${esc(control(t.player, "next track"))}">⏭︎</button>
  </div>`

const progress = (t: Track) =>
  t.duration > 0 ? `<progress value="${t.position.toFixed(1)}" max="${t.duration.toFixed(1)}"></progress>` : ""

export const view = (data: NowPlayingData, size: Ir.Size): string => {
  const d = data.now
  const showControls = data.controls
  const open = `<ow-widget title="Now Playing" background="#1F1A24" foreground="#F6F2FA">`
  if (d._tag !== "Track") {
    const [title, note] = d._tag === "NotAllowed"
      ? [`Allow access to ${d.player}`, `System Settings › Privacy & Security › Automation: let omniwidget control ${d.player}.`]
      : d.player
      ? ["Nothing playing", `${d.player} is open but stopped.`]
      : ["Nothing playing", "Play something in Music or Spotify."]
    return `${open}<div data-justify="between">
      ${cover(d.player, size === "small" ? 44 : 52, "No track")}
      <div data-gap="2"><strong>${esc(title)}</strong><small data-tone="muted">${esc(note)}</small></div>
    </div></ow-widget>`
  }
  const t = d.track
  const art = (px: number) => cover(t.player, px, `${t.player}: ${t.album || t.title}`)
  const title = `<strong>${esc(t.title || "Unknown track")}</strong>`
  const elapsed = `<small data-tone="muted">${clock(t.position)}</small>`
  const left = t.duration > 0 ? `<small data-tone="muted">−${clock(t.duration - t.position)}</small>` : ""
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-gap="8">${art(40)}<div data-gap="0">${title}<small data-tone="muted">${esc(t.artist)}</small></div></div>
        ${progress(t)}
        ${showControls ? controls(t) : `<div data-direction="horizontal" data-justify="between">${elapsed}${left}</div>`}
      </div></ow-widget>`
    case "medium":
    case "wide":
    case "large":
      return `${open}<div data-direction="horizontal" data-gap="14">
        ${art(104)}
        <div data-justify="between">
          <small data-tone="muted">${t.player} · ${t.state === "playing" ? "Playing" : "Paused"}</small>
          <div data-gap="0">${title}<small data-tone="muted">${esc([t.artist, t.album].filter(Boolean).join(" — "))}</small></div>
          ${progress(t)}
          <div data-direction="horizontal" data-justify="between">${elapsed}${showControls ? controls(t) : ""}${left}</div>
        </div>
      </div></ow-widget>`
  }
}

export const NowPlayingWidget: Source.WidgetSource<Settings, NowPlayingData> = {
  id: ID,
  title: "Now Playing",
  sizes: ["small", "medium"],
  refresh: 15,
  config: Settings,
  defaults: { players: ["Music", "Spotify"], showControls: true },
  load,
  view,
  sample: {
    controls: true,
    now: {
      _tag: "Track",
      track: {
      player: "Music",
      state: "playing",
      title: "Harbour Lights",
      artist: "The Quiet Signals",
      album: "Low Tide Radio",
      position: 83,
        duration: 227
      }
    }
  }
}
