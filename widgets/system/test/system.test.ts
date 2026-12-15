import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { parseDf, parsePmset, parseSysctl, parseTopCpu, parseVmStat } from "../src/stats.ts"
import { batteryNote, cpuUsed, diskUsed, memUsed, SystemWidget } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

// Captured shapes of the macOS tools' output, with made-up numbers.
const TOP = `Processes: 612 total, 3 running, 609 sleeping, 3021 threads
CPU usage: 9.81% user, 6.50% sys, 83.68% idle
Processes: 612 total, 2 running, 610 sleeping, 3020 threads
CPU usage: 21.50% user, 8.25% sys, 70.25% idle
`
const VM = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   100000.
Pages active:                                 500000.
Pages wired down:                             100000.
Pages purgeable:                               20000.
Anonymous pages:                              620000.
Pages occupied by compressor:                  50000.
`
const SYSCTL = `34359738368
10
{ 2.50 3.00 3.50 }
2
total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)
{ sec = 1797000000, usec = 0 } Fri Dec 11 10:00:00 2026`
const DF = `Filesystem   1024-blocks      Used Available Capacity iused     ifree %iused  Mounted on
/dev/disk3s1   971350180 600000000 300000000    67% 1000000 3000000000    0%   /System/Volumes/Data`

test("CPU uses the second top sample", () => {
  expect(parseTopCpu(TOP)).toEqual({ user: 0.215, sys: 0.0825 })
})

test("memory in use is app + wired + compressed pages", () => {
  expect(parseVmStat(VM).used).toBe((600000 + 100000 + 50000) * 16384)
})

test("sysctl values", () => {
  const s = parseSysctl(SYSCTL, 1797000000_000 + 3_600_000)
  expect(s.memTotal).toBe(32 * 1024 ** 3)
  expect(s.cores).toBe(10)
  expect(s.load).toEqual([2.5, 3, 3.5])
  expect(s.pressure).toBe("warning")
  expect(s.swapUsed).toBe(512 * 1024 * 1024)
  expect(s.uptimeMs).toBe(3_600_000)
})

test("df reports total and available space", () => {
  expect(parseDf(DF)).toEqual({ total: 971350180 * 1024, free: 300000000 * 1024 })
})

test("pmset: discharging, charging, charged, no estimate, no battery", () => {
  expect(parsePmset(`Now drawing from 'Battery Power'
 -InternalBattery-0 (id=1234567)\t55%; discharging; 1:29 remaining present: true`)).toEqual({
    charge: 0.55, state: "discharging", onPower: false, minutesLeft: 89
  })
  expect(parsePmset(`Now drawing from 'AC Power'
 -InternalBattery-0 (id=1234567)\t81%; charging; 0:40 remaining present: true`)).toMatchObject({ state: "charging", onPower: true, minutesLeft: 40 })
  expect(parsePmset(`Now drawing from 'AC Power'
 -InternalBattery-0 (id=1234567)\t100%; charged; 0:00 remaining present: true`)).toEqual({ charge: 1, state: "charged", onPower: true })
  expect(parsePmset(`Now drawing from 'Battery Power'
 -InternalBattery-0 (id=1234567)\t90%; discharging; (no estimate) present: true`)).toEqual({ charge: 0.9, state: "discharging", onPower: false })
  expect(parsePmset(`Now drawing from 'AC Power'\n`)).toBeUndefined()
})

test("derived figures", () => {
  const d = SystemWidget.sample!
  expect(cpuUsed(d)).toBeCloseTo(0.27)
  expect(memUsed(d)).toBeCloseTo(21.4 / 32)
  expect(diskUsed(d)).toBeCloseTo(1 - 312.4 / 994.66)
  expect(batteryNote(d.battery!)).toBe("4:12 left")
})

test("every size renders to a valid widget with ring gauges", () => {
  for (const size of SystemWidget.sizes) {
    const w = Source.render(SystemWidget, SystemWidget.sample!, size)
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
    expect(JSON.stringify(w.root)).toContain(`"variant":"ring"`)
  }
  const { battery: _, ...desktop } = SystemWidget.sample!
  expect(JSON.stringify(Source.render(SystemWidget, desktop, "large").root)).not.toContain("Battery")
})

test("invalid settings are rejected", async () => {
  const r = await runPromise(Effect.result(Source.build(SystemWidget, "small", { volume: "", showBattery: true })))
  expect(r._tag).toBe("Failure")
})

test.skipIf(process.platform !== "darwin" || !process.env.OW_LIVE)("live loader (OW_LIVE=1)", async () => {
  const d = await runPromise(SystemWidget.load(SystemWidget.defaults))
  expect(d.cores).toBeGreaterThan(0)
  expect(d.memory.total).toBeGreaterThan(0)
})
