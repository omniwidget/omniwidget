import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Ir, Platform, Source } from "@omniwidget/core"
import { control, pick, PlayerReport, script } from "../src/player.ts"
import { clock, NowPlayingWidget, type NowPlayingData } from "../src/widget.ts"

const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(PlayerReport))

// The script's output captured on macOS 27 with Music paused and Spotify not
// installed; the track is replaced with a made-up one.
const CAPTURED = `[{"app":"Music","state":"paused","title":"Harbour Lights","artist":"The Quiet Signals","album":"Low Tide Radio","duration":193.5760040283203,"position":54.50600051879883},null]`

test("the script never launches or controls an app", () => {
  const s = script(["Music", "Spotify"])
  // running() is checked before anything else is read
  expect(s.indexOf("app.running()")).toBeLessThan(s.indexOf("app.playerState()"))
  expect(s).toContain(`["Music","Spotify"].map(query)`)
  expect(s).not.toMatch(/playpause|nextTrack|previousTrack|next track|activate|launch|\.play\(|\.pause\(/)
})

test("captured output: Music paused", () => {
  expect(pick(decode(CAPTURED))).toEqual({
    _tag: "Track",
    track: {
      player: "Music",
      state: "paused",
      title: "Harbour Lights",
      artist: "The Quiet Signals",
      album: "Low Tide Radio",
      position: 54.50600051879883,
      duration: 193.5760040283203
    }
  })
})

test("a playing app wins over a paused one; Spotify durations are milliseconds", () => {
  const r = decode(JSON.stringify([
    { app: "Music", state: "paused", title: "A", artist: "x", album: "y", duration: 200, position: 10 },
    { app: "Spotify", state: "playing", title: "B", artist: "x", album: "y", duration: 245000, position: 12.5 }
  ]))
  const p = pick(r)
  expect(p._tag === "Track" && p.track).toMatchObject({ player: "Spotify", title: "B", duration: 245, position: 12.5 })
})

test("stopped, closed, unknown duration and Automation denied", () => {
  expect(pick(decode(`[null,null]`))).toEqual({ _tag: "Idle" })
  expect(pick(decode(`[{"app":"Music","state":"stopped"},null]`))).toEqual({ _tag: "Idle", player: "Music" })
  const radio = pick(decode(`[{"app":"Music","state":"playing","title":"Live","artist":null,"album":null,"duration":null,"position":3600}]`))
  expect(radio._tag === "Track" && radio.track).toMatchObject({ duration: 0, position: 3600, artist: "" })
  const denied = pick(decode(`[{"app":"Spotify","state":"error","error":"Error: Not authorized to send Apple events to Spotify. (-1743)"}]`))
  expect(denied).toMatchObject({ _tag: "NotAllowed", player: "Spotify" })
  // a denied app doesn't hide one that answers
  expect(pick(decode(`[{"app":"Spotify","state":"error","error":"x"},{"app":"Music","state":"playing","title":"T"}]`))._tag).toBe("Track")
})

test("bad output is rejected by the schema", () => {
  expect(() => decode(`[{"app":"Winamp","state":"playing"}]`)).toThrow()
  expect(() => decode(`not json`)).toThrow()
})

test("clock", () => {
  expect(clock(0)).toBe("0:00")
  expect(clock(83.9)).toBe("1:23")
  expect(clock(3725)).toBe("1:02:05")
})

const roundTrip = (w: Ir.Widget) => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))

test("every size: progress, a vector cover and playback buttons for the app that's playing", () => {
  for (const size of NowPlayingWidget.sizes) {
    const w = Source.render(NowPlayingWidget, NowPlayingWidget.sample!, size)
    expect(() => roundTrip(w)).not.toThrow()
    const json = JSON.stringify(w.root)
    expect(json).toContain(`"_tag":"Gauge"`)
    expect(json).toContain(`"_tag":"Vector"`)
    expect(json).not.toContain(`"_tag":"Html"`)
    for (const verb of ["previous track", "playpause", "next track"] as const) {
      expect(json).toContain(JSON.stringify({ _tag: "Run", command: control("Music", verb) }))
    }
  }
  expect(control("Spotify", "playpause")).toBe(`osascript -e 'tell application "Spotify" to playpause'`)
})

test("without controls, idle and not allowed", () => {
  const cases: ReadonlyArray<NowPlayingData> = [
    { ...NowPlayingWidget.sample!, controls: false },
    { now: { _tag: "Idle" }, controls: true },
    { now: { _tag: "Idle", player: "Spotify" }, controls: true },
    { now: { _tag: "NotAllowed", player: "Music", message: "" }, controls: true }
  ]
  for (const data of cases) {
    for (const size of NowPlayingWidget.sizes) {
      const w = Source.render(NowPlayingWidget, data, size)
      expect(() => roundTrip(w)).not.toThrow()
      expect(JSON.stringify(w.root)).not.toContain(`"_tag":"Run"`)
    }
  }
  expect(JSON.stringify(Source.render(NowPlayingWidget, cases[3]!, "medium").root)).toContain("Automation")
})

test("invalid settings are rejected", async () => {
  for (const s of [{ players: [], showControls: true }, { players: ["Music", "Music"], showControls: true }, { players: ["Winamp"], showControls: true }]) {
    const r = await runPromise(Effect.result(Source.build(NowPlayingWidget, "small", s)))
    expect(r._tag).toBe("Failure")
  }
})

test.skipIf(process.platform !== "darwin" || !process.env.OW_LIVE)("live loader (OW_LIVE=1; read-only)", async () => {
  const d = await runPromise(NowPlayingWidget.load(NowPlayingWidget.defaults))
  expect(["Track", "Idle", "NotAllowed"]).toContain(d.now._tag)
})
