import { expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { Clock, Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { HabitsWidget, shellQuote, streaks, summarize } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

const NOW = Date.parse("2026-12-15T15:13:00Z")
const fixed = (ms: number): Clock.Clock => ({
  currentTimeMillisUnsafe: () => ms,
  currentTimeMillis: Effect.succeed(ms),
  currentTimeNanosUnsafe: () => BigInt(ms) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(ms) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => 0n,
  monotonicTimeNanos: Effect.succeed(0n),
  sleep: () => Effect.void
})

test("a streak stays alive until today is over", () => {
  expect(streaks(["2026-12-13", "2026-12-14", "2026-12-15"], "2026-12-15")).toEqual({ streak: 3, best: 3 })
  expect(streaks(["2026-12-13", "2026-12-14"], "2026-12-15")).toEqual({ streak: 2, best: 2 })
  expect(streaks(["2026-12-12", "2026-12-13"], "2026-12-15")).toEqual({ streak: 0, best: 2 })
  expect(streaks(["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-12-15"], "2026-12-15")).toEqual({ streak: 1, best: 4 })
  expect(streaks([], "2026-12-15")).toEqual({ streak: 0, best: 0 })
})

test("summary: today's progress and the last 14 days", () => {
  const d = summarize({ habits: [
    { name: "A", done: ["2026-12-15", "2026-12-14", "2026-12-02"] },
    { name: "B", done: ["2026-12-14", "2026-12-01"] }
  ] }, "2026-12-15", "/x")
  expect(d.habits.map((h) => h.doneToday)).toEqual([true, false])
  expect(d.last14.length).toBe(14)
  expect(d.last14.slice(-2)).toEqual([2, 1])
  expect(d.last14[0]).toBe(1) // Dec 2
})

test("shell quoting for the edit command", () => {
  expect(shellQuote("/a b/it's.json")).toBe(`'/a b/it'\\''s.json'`)
})

test("loads a habits file and builds every size", async () => {
  const path = `${tmpdir()}/omniwidget-habits-${process.pid}.json`
  await Bun.write(path, JSON.stringify({ habits: [{ name: "Read", icon: "📚", done: ["2026-12-14", "2026-12-15"] }, { name: "Run", done: [] }] }))
  for (const size of HabitsWidget.sizes) {
    const w = await runPromise(
      Source.build(HabitsWidget, size, { file: path, timeZone: "America/New_York" }).pipe(Effect.provideService(Clock.Clock, fixed(NOW)))
    )
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
    const json = JSON.stringify(w.root)
    expect(json).toContain(`"variant":"ring"`)
    if (size === "large") {
      expect(json).toContain(`"kind":"bar"`)
      expect(json).toContain(`{"_tag":"Run","command":"open -t '${path}'"}`)
    }
  }
})

test("a missing or malformed file is an error, not a crash", async () => {
  const bad = `${tmpdir()}/omniwidget-habits-bad-${process.pid}.json`
  await Bun.write(bad, `{"habits":[{"name":"x","done":["yesterday"]}]}`)
  for (const file of ["/nonexistent/habits.json", bad]) {
    const r = await runPromise(Effect.result(HabitsWidget.load({ file, timeZone: "local" })))
    expect(r._tag).toBe("Failure")
  }
})

test("sample renders every size", () => {
  for (const size of HabitsWidget.sizes) {
    const w = Source.render(HabitsWidget, HabitsWidget.sample!, size)
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
  }
})

test("invalid settings are rejected", async () => {
  for (const s of [{ file: "", timeZone: "local" }, { file: "/x.json", timeZone: "Moon/Base" }]) {
    const r = await runPromise(Effect.result(Source.build(HabitsWidget, "small", s)))
    expect(r._tag).toBe("Failure")
  }
})
