/**
 * Asks Music and Spotify what they're playing, through one JavaScript for
 * Automation script run by `osascript`. An app that isn't running is never
 * touched: the script checks `running()` first, which doesn't launch it, and
 * reads nothing else from it. Only read-only properties are queried.
 */
import { Schema } from "effect"

export type Player = "Music" | "Spotify"

/** The JXA script; prints a JSON array with one entry (or null) per app, in the order given. */
export const script = (players: ReadonlyArray<Player>) => `
function query(name) {
  var app
  try { app = Application(name) } catch (e) { return null }
  try { if (!app.running()) return null } catch (e) { return null }
  try {
    var state = String(app.playerState())
    if (state === "stopped") return { app: name, state: state }
    var t = app.currentTrack
    return { app: name, state: state, title: t.name(), artist: t.artist(), album: t.album(),
             duration: t.duration(), position: app.playerPosition() }
  } catch (e) { return { app: name, state: "error", error: String(e) } }
}
JSON.stringify(${JSON.stringify(players)}.map(query))`

const Num = Schema.NullOr(Schema.Finite)
const Str = Schema.NullOr(Schema.String)

export const PlayerReport = Schema.Array(Schema.NullOr(Schema.Struct({
  app: Schema.Literals(["Music", "Spotify"]),
  state: Schema.String,
  title: Schema.optionalKey(Str),
  artist: Schema.optionalKey(Str),
  album: Schema.optionalKey(Str),
  duration: Schema.optionalKey(Num),
  position: Schema.optionalKey(Num),
  error: Schema.optionalKey(Schema.String)
})))
export type PlayerReport = typeof PlayerReport.Type

export interface Track {
  readonly player: Player
  readonly state: "playing" | "paused"
  readonly title: string
  readonly artist: string
  readonly album: string
  /** Seconds. */
  readonly position: number
  /** Seconds; 0 when unknown (a live stream). */
  readonly duration: number
}

export type Pick =
  | { readonly _tag: "Track"; readonly track: Track }
  /** Nothing playing; `player` is open but stopped. */
  | { readonly _tag: "Idle"; readonly player?: Player }
  | { readonly _tag: "NotAllowed"; readonly player: Player; readonly message: string }

/**
 * The track to show: the first app that is playing, else the first paused
 * one; an app that's open but stopped makes it Idle. Spotify reports durations in
 * milliseconds, Music in seconds.
 */
export const pick = (report: PlayerReport): Pick => {
  const entries = report.flatMap((e) => (e === null ? [] : [e]))
  const denied = entries.find((e) => e.state === "error")
  const ok = entries.filter((e) => e.state !== "error")
  const best = ok.find((e) => e.state === "playing") ?? ok.find((e) => e.state === "paused")
  if (best === undefined) {
    if (denied) return { _tag: "NotAllowed", player: denied.app, message: denied.error ?? "" }
    return ok[0] ? { _tag: "Idle", player: ok[0].app } : { _tag: "Idle" }
  }
  const rawDuration = best.duration ?? 0
  const duration = best.app === "Spotify" ? rawDuration / 1000 : rawDuration
  const state = best.state === "playing" ? "playing" : "paused"
  return {
    _tag: "Track",
    track: {
      player: best.app,
      state,
      title: best.title ?? "",
      artist: best.artist ?? "",
      album: best.album ?? "",
      position: Math.max(0, Math.min(best.position ?? 0, duration > 0 ? duration : Infinity)),
      duration: Math.max(0, duration)
    }
  }
}

/** The command a playback button runs: `osascript -e 'tell application "Music" to playpause'`. */
export const control = (player: Player, verb: "previous track" | "playpause" | "next track") =>
  `osascript -e 'tell application "${player}" to ${verb}'`
