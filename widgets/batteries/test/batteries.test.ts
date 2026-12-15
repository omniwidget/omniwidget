import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Ir, Platform, Source } from "@omniwidget/core"
import {
  BluetoothReport,
  bluetoothDevices,
  type Device,
  kindOf,
  macBattery,
  merge,
  parseAccps,
  parseIoreg,
  shortName
} from "../src/parse.ts"
import { decode } from "../src/shell.ts"
import { arrange, BatteriesWidget, detail, tone } from "../src/widget.ts"

const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

// Fixtures: pmset and system_profiler output captured on a MacBook (macOS 27)
// with AirPods Pro and AirPods Max connected; device names, addresses and
// serials replaced with generic ones. pmset prints names in Mac Roman (’ is
// byte 0xD5), kept as is. No HID device with a battery was connected, so the
// ioreg fixture and the system_profiler "Game Controller" (a device with
// device_batteryLevelMain) follow the tools' format with made-up values.
const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/${name}`)
const ACCPS = decode(new Uint8Array(await fixture("pmset-accps.txt").arrayBuffer()))
const IOREG = await fixture("ioreg-battery.txt").text()
const BLUETOOTH = Schema.decodeUnknownSync(Schema.fromJsonString(BluetoothReport))(await fixture("system-profiler-bluetooth.json").text())

test("pmset output is read as Mac Roman when it isn't UTF-8", () => {
  expect(ACCPS).toContain("Sam’s AirPods Pro")
  expect(decode(new TextEncoder().encode("Sam’s Mouse"))).toBe("Sam’s Mouse")
})

test("pmset -g accps: the Mac and each accessory battery", () => {
  const a = parseAccps(ACCPS)
  expect(a.onAC).toBe(false)
  expect(a.sources.map((s) => [s.name, s.level, s.state])).toEqual([
    ["InternalBattery-0", 0.73, "discharging"],
    ["Sam’s AirPods Pro", 0.89, "discharging"],
    ["Sam’s AirPods Pro", 0.61, "discharging"],
    ["Sam’s AirPods Max", 0.99, "discharging"],
    ["Sam’s AirPods Pro Case", 0.75, "charging"]
  ])
  expect(a.sources[0]!.minutesLeft).toBe(102)
})

test("the Mac's battery: time left, charging, charged, on AC, desktops", () => {
  expect(macBattery(parseAccps(ACCPS))).toEqual({ name: "Mac", kind: "mac", level: 0.73, charging: false, parts: [], status: "1:42 left" })
  const mac = (text: string) => macBattery(parseAccps(text))
  expect(mac(`Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t81%; charging; 0:40 remaining present: true`))
    .toMatchObject({ charging: true, status: "0:40 to full" })
  expect(mac(`Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true`)?.status).toBe("Charged")
  expect(mac(`Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; AC attached; not charging present: true`))
    .toMatchObject({ charging: false, status: "On power adapter" })
  expect(mac(`Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t90%; discharging; (no estimate) present: true`)?.status).toBe("On battery")
  // A desktop: no internal battery, maybe a UPS or AirPods
  expect(mac(`Now drawing from 'AC Power'\n -Sam’s AirPods Max (id=2)\t99%; discharging present: true`)).toBeUndefined()
  expect(mac("")).toBeUndefined()
})

test("ioreg: HID devices that report a battery", () => {
  expect(parseIoreg(IOREG)).toEqual([
    { name: "Magic Keyboard", level: 0.82, charging: true, address: "00-00-00-00-00-20", usagePage: 1, usage: 6 },
    { name: "Magic Mouse", level: 0.14, charging: false, address: "00-00-00-00-00-21", usagePage: 1, usage: 2 },
    { name: "Game Controller", level: 0.4, charging: false, address: "00-00-00-00-00-12", usagePage: 13 }
  ])
  expect(parseIoreg("")).toEqual([])
})

test("system_profiler: connected devices with a battery level", () => {
  expect(bluetoothDevices(BLUETOOTH)).toEqual([
    { name: "Sam’s AirPods Pro", address: "00:00:00:00:00:11", minorType: "Headphones", left: 0.89, right: 0.61, case: 0.75 },
    { name: "Game Controller", address: "00:00:00:00:00:12", minorType: "Gamepad", main: 0.4 }
  ])
  expect(bluetoothDevices({ SPBluetoothDataType: [{}] })).toEqual([])
})

const byName = (ds: ReadonlyArray<Device>) => Object.fromEntries(ds.map((d) => [d.name, d]))

test("merge: one entry per device, earbuds labelled, duplicates dropped", () => {
  const ds = merge({ accps: parseAccps(ACCPS), ioreg: parseIoreg(IOREG), bluetooth: bluetoothDevices(BLUETOOTH) })
  expect(ds.map((d) => d.name)).toEqual(["Sam’s AirPods Pro", "Sam’s AirPods Max", "Game Controller", "Magic Keyboard", "Magic Mouse"])
  const d = byName(ds)
  expect(d["Sam’s AirPods Pro"]).toEqual({
    name: "Sam’s AirPods Pro",
    kind: "earbuds",
    level: 0.61,
    // The case charges, the buds don't
    charging: false,
    parts: [
      { label: "Left", level: 0.89, charging: false },
      { label: "Right", level: 0.61, charging: false },
      { label: "Case", level: 0.75, charging: true }
    ]
  })
  expect(d["Sam’s AirPods Max"]).toMatchObject({ kind: "headphones", level: 0.99, parts: [] })
  expect(d["Game Controller"]).toMatchObject({ kind: "gamepad", level: 0.4 })
  expect(d["Magic Keyboard"]).toMatchObject({ kind: "keyboard", charging: true })
  expect(d["Magic Mouse"]).toMatchObject({ kind: "mouse", level: 0.14 })
})

test("merge: buds are labelled from pmset alone, and fresh levels win over cached ones", () => {
  const accps = parseAccps(ACCPS)
  const alone = byName(merge({ accps, ioreg: [], bluetooth: [] }))["Sam’s AirPods Pro"]!
  expect(alone.parts.map((p) => [p.label, p.level])).toEqual([["Left", 0.89], ["Right", 0.61], ["Case", 0.75]])
  // system_profiler's answer is cached; when its levels no longer match, pmset's order decides
  const stale = bluetoothDevices(BLUETOOTH).map((b) => ({ ...b, left: 0.95, right: 0.7 }))
  const fresh = byName(merge({ accps, ioreg: [], bluetooth: stale }))["Sam’s AirPods Pro"]!
  expect(fresh.parts.map((p) => [p.label, p.level])).toEqual([["Left", 0.89], ["Right", 0.61], ["Case", 0.75]])
  // system_profiler says the right bud is out when only one is
  const oneBud = parseAccps(` -Sam’s AirPods Pro (id=1)\t40%; discharging present: true\n -Sam’s AirPods Pro Case (id=2)\t70%; discharging present: true`)
  const right = byName(merge({ accps: oneBud, ioreg: [], bluetooth: [{ name: "Sam’s AirPods Pro", right: 0.4, case: 0.7 }] }))["Sam’s AirPods Pro"]!
  expect(right.parts.map((p) => p.label)).toEqual(["Right", "Case"])
  expect(right.level).toBe(0.4)
  // …and without it, a lone bud is still the device's level
  const lone = byName(merge({ accps: oneBud, ioreg: [], bluetooth: [] }))["Sam’s AirPods Pro"]!
  expect(lone.level).toBe(0.4)
  expect(lone.parts.map((p) => p.label)).toEqual(["Case"])
})

test("device kinds from names, Bluetooth types and HID usages", () => {
  expect(kindOf("AirPods Max")).toBe("headphones")
  expect(kindOf("Galaxy Buds2")).toBe("earbuds")
  expect(kindOf("MX Keys Mac")).toBe("keyboard")
  expect(kindOf("Magic Trackpad")).toBe("trackpad")
  expect(kindOf("MX Master 3")).toBe("mouse")
  expect(kindOf("DualSense Wireless Controller")).toBe("gamepad")
  expect(kindOf("Speaker", { minorType: "Headset" })).toBe("headphones")
  expect(kindOf("Thing", { usagePage: 1, usage: 6 })).toBe("keyboard")
  expect(kindOf("Thing")).toBe("other")
})

test("short names drop the owner", () => {
  expect(shortName("Sam’s AirPods Pro")).toBe("AirPods Pro")
  expect(shortName("Mary Ann's Magic Mouse")).toBe("Magic Mouse")
  expect(shortName("Magic Keyboard")).toBe("Magic Keyboard")
})

test("arrange: Mac first, lowest next, hidden devices left out", () => {
  const ds = merge({ accps: parseAccps(ACCPS), ioreg: parseIoreg(IOREG), bluetooth: bluetoothDevices(BLUETOOTH) })
  const mac = macBattery(parseAccps(ACCPS))
  const settings = { ...BatteriesWidget.defaults, hide: ["airpods max", "Magic Keyboard"] }
  const d = arrange(mac, ds, settings)
  expect(d.devices.map((x) => x.name)).toEqual(["Mac", "Magic Mouse", "Game Controller", "AirPods Pro"])
  expect(d.lowBattery).toBe(0.2)
  expect(arrange(mac, ds, { ...settings, showMac: false, shortNames: false }).devices[2]!.name).toBe("Sam’s AirPods Pro")
  expect(arrange(mac, ds, { ...settings, hide: ["Mac"] }).devices[0]!.name).not.toBe("Mac")
})

test("tones and details", () => {
  expect(tone(0.14, false, 0.2)).toBe("warning")
  expect(tone(0.08, false, 0.2)).toBe("danger")
  expect(tone(0.08, true, 0.2)).toBe("success")
  expect(tone(0.5, false, 0.2)).toBe("default")
  const pods = BatteriesWidget.sample!.devices.find((d) => d.kind === "earbuds")!
  expect(detail(pods)).toBe("L 68 · R 61 · Case 45⚡︎")
  expect(detail(pods, false)).toBe("L 68 · R 61")
})

const roundTrip = (w: Ir.Widget) => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))

test("every size renders rings and vector icons", () => {
  for (const size of BatteriesWidget.sizes) {
    const w = Source.render(BatteriesWidget, BatteriesWidget.sample!, size)
    expect(() => roundTrip(w)).not.toThrow()
    const json = JSON.stringify(w.root)
    expect(json).toContain(`"variant":"ring"`)
    expect(json).toContain(`"_tag":"Vector"`)
    expect(json).not.toContain(`"_tag":"Html"`)
  }
})

test("no devices and a desktop Mac render a message", () => {
  for (const size of BatteriesWidget.sizes) {
    const w = Source.render(BatteriesWidget, { devices: [], lowBattery: 0.2 }, size)
    expect(() => roundTrip(w)).not.toThrow()
    expect(JSON.stringify(w.root)).toContain("No batteries")
  }
  const desktop = arrange(macBattery(parseAccps("Now drawing from 'AC Power'\n")), [], BatteriesWidget.defaults)
  expect(desktop.devices).toEqual([])
})

test("invalid settings are rejected", async () => {
  for (const s of [{ ...BatteriesWidget.defaults, lowBattery: 0 }, { ...BatteriesWidget.defaults, hide: "x" }]) {
    const r = await runPromise(Effect.result(Source.build(BatteriesWidget, "small", s)))
    expect(r._tag).toBe("Failure")
  }
})

test.skipIf(process.platform !== "darwin" || !process.env.OW_LIVE)("live loader (OW_LIVE=1)", async () => {
  const d = await runPromise(BatteriesWidget.load(BatteriesWidget.defaults))
  for (const x of d.devices) expect(x.level).toBeGreaterThanOrEqual(0)
})

test("decodeMacRoman matches the platform's Mac Roman decoder for every byte", async () => {
  const { decodeMacRoman } = await import("../src/shell.ts")
  const all = Uint8Array.from({ length: 256 }, (_, i) => i)
  expect(decodeMacRoman(all)).toBe(new TextDecoder("macintosh").decode(all))
  expect(decodeMacRoman(Uint8Array.of(0xd5))).toBe("’")
})
