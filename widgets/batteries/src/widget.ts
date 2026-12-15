/**
 * Batteries — the Mac's battery and every Bluetooth device that reports one
 * (AirPods with left, right and case; keyboards, mice, trackpads, game
 * controllers), as ring gauges with device icons. Reads `pmset -g accps`,
 * `ioreg -r -k BatteryPercent` and, cached, `system_profiler
 * SPBluetoothDataType -json` (macOS only).
 */
import { Clock, Effect, Schema } from "effect"
import type { Ir, Source } from "@omniwidget/core"
import { deviceIcon } from "./icons.ts"
import {
  type BluetoothDevice,
  BluetoothReport,
  bluetoothDevices,
  type Device,
  type Kind,
  macBattery,
  merge,
  nameKey,
  parseAccps,
  parseIoreg,
  shortName
} from "./parse.ts"
import { run } from "./shell.ts"

export const Settings = Schema.Struct({
  /** Percent at or below which a battery is drawn as low (amber; red at half of it). */
  lowBattery: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 50 })),
  /** Device names to leave out, as shown in the widget or in Bluetooth settings (case doesn't matter). */
  hide: Schema.Array(Schema.String),
  /** Show the Mac's own battery (Macs without one never show it). */
  showMac: Schema.Boolean,
  /** "Sam’s AirPods Pro" → "AirPods Pro". */
  shortNames: Schema.Boolean
})
export type Settings = typeof Settings.Type

export interface BatteriesData {
  /** The Mac first, then the lowest battery first. */
  readonly devices: ReadonlyArray<Device>
  /** 0–1 */
  readonly lowBattery: number
}

const ID = "batteries"

// system_profiler takes 0.1–2 s and wakes the Bluetooth stack; its answer is
// only needed to tell left from right and for devices pmset misses, so it's
// kept for two minutes (levels come from pmset and ioreg on every refresh).
const BLUETOOTH_TTL = 120_000
let bluetoothCache: { readonly at: number; readonly devices: ReadonlyArray<BluetoothDevice> } | undefined

const decodeBluetooth = Schema.decodeUnknownEffect(Schema.fromJsonString(BluetoothReport))

const bluetooth = (now: number) =>
  bluetoothCache !== undefined && now - bluetoothCache.at < BLUETOOTH_TTL
    ? Effect.succeed(bluetoothCache.devices)
    : run(ID, "system_profiler", ["SPBluetoothDataType", "-json"]).pipe(
      Effect.timeout("8 seconds"),
      Effect.flatMap(decodeBluetooth),
      Effect.map(bluetoothDevices),
      Effect.tap((devices) => Effect.sync(() => { bluetoothCache = { at: now, devices } })),
      Effect.catch(() => Effect.succeed(bluetoothCache?.devices ?? []))
    )

/** Order, hiding and names, applied to merged devices. */
export const arrange = (mac: Device | undefined, others: ReadonlyArray<Device>, settings: Settings): BatteriesData => {
  const hidden = new Set(settings.hide.map(nameKey))
  const visible = others
    .filter((d) => !hidden.has(nameKey(d.name)) && !hidden.has(nameKey(shortName(d.name))))
    .map((d) => (settings.shortNames ? { ...d, name: shortName(d.name) } : d))
    .sort((a, b) => a.level - b.level)
  return {
    devices: [...(mac && settings.showMac && !hidden.has("mac") ? [mac] : []), ...visible],
    lowBattery: settings.lowBattery / 100
  }
}

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const out = yield* Effect.all({
    accps: run(ID, "pmset", ["-g", "accps"]),
    ioreg: run(ID, "ioreg", ["-r", "-k", "BatteryPercent"]).pipe(Effect.catch(() => Effect.succeed(""))),
    bluetooth: bluetooth(now)
  }, { concurrency: "unbounded" })
  const accps = parseAccps(out.accps)
  return arrange(macBattery(accps), merge({ accps, ioreg: parseIoreg(out.ioreg), bluetooth: out.bluetooth }), settings)
})

// ── views ──────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const pct = (f: number) => `${Math.round(f * 100)}%`

export const tone = (level: number, charging: boolean, low: number) =>
  charging ? "success" : level <= low / 2 ? "danger" : level <= low ? "warning" : "default"

const KIND_LABEL: Record<Kind, string> = {
  mac: "Mac",
  earbuds: "Earbuds",
  headphones: "Headphones",
  keyboard: "Keyboard",
  mouse: "Mouse",
  trackpad: "Trackpad",
  gamepad: "Controller",
  other: "Battery"
}

/** "L 89 · R 61 · Case 75⚡︎", the Mac's time left, or the kind of device. */
export const detail = (d: Device, withCase = true): string => {
  if (d.status !== undefined) return d.status
  const parts = d.parts.filter((p) => withCase || p.label !== "Case")
  if (parts.length > 0) {
    return parts.map((p) => `${p.label === "Case" ? "Case" : p.label[0]} ${Math.round(p.level * 100)}${p.charging ? "⚡︎" : ""}`).join(" · ")
  }
  return KIND_LABEL[d.kind]
}

const SHORT_LABEL: Record<Kind, string> = {
  mac: "Mac",
  earbuds: "Buds",
  headphones: "Audio",
  keyboard: "Keys",
  mouse: "Mouse",
  trackpad: "Pad",
  gamepad: "Game",
  other: "Other"
}

/** Short enough to sit under a ring in the small size. */
const shortLabel = (d: Device) => (d.name.length <= 6 ? d.name : SHORT_LABEL[d.kind])

const ring = (d: Device, low: number, label: string) =>
  `<meter data-variant="ring" min="0" max="1" value="${d.level.toFixed(3)}" aria-label="${esc(label)}" data-tone="${tone(d.level, d.charging, low)}"></meter>`

/** Icon over a ring labelled with the device's name; the Mac's time left or the buds under it. */
const cell = (d: Device, low: number, caption: boolean) =>
  `<div data-gap="3" data-align="center">${deviceIcon(d.kind, 18, d.name, d.charging)}${ring(d, low, d.name)}${
    caption && (d.status !== undefined || d.parts.length > 0) ? `<small data-tone="muted">${esc(detail(d, false))}</small>` : ""
  }</div>`

/** One device per row: icon, name and detail, the percentage. */
const row = (d: Device, low: number) => {
  const t = tone(d.level, d.charging, low)
  const note = d.charging && d.kind !== "mac" && d.parts.length === 0 ? " · Charging" : t === "danger" || t === "warning" ? " · Low" : ""
  return `<div data-direction="horizontal" data-justify="between">
    <div data-direction="horizontal" data-gap="10">${deviceIcon(d.kind, 22, d.name, d.charging)}<div data-gap="0"><strong>${esc(d.name)}</strong><small data-tone="muted">${esc(detail(d) + note)}</small></div></div>
    <strong data-tone="${t}">${pct(d.level)}</strong>
  </div>`
}

const NONE = `<div data-gap="2"><strong>No batteries</strong><small data-tone="muted">Connect AirPods, a keyboard or a mouse to see their charge here.</small></div>`

export const view = (data: BatteriesData, size: Ir.Size): string => {
  const open = `<ow-widget title="Batteries" background="#E7EFEA" foreground="#14302A">`
  const { devices, lowBattery: low } = data
  if (devices.length === 0) return `${open}${NONE}</ow-widget>`
  const lowCount = devices.filter((d) => !d.charging && d.level <= low).length
  const badge = lowCount > 0
    ? `<mark data-tone="warning">${lowCount} low</mark>`
    : devices.some((d) => d.charging)
    ? `<mark data-tone="success">Charging</mark>`
    : ""
  const header = (title: string) =>
    `<div data-direction="horizontal" data-justify="between" data-align="center"><strong>${title}</strong>${badge}</div>`
  switch (size) {
    case "small": {
      const shown = devices.slice(0, 4)
      const smallCell = (d: Device) =>
        `<div data-direction="horizontal" data-gap="1" data-align="start">${deviceIcon(d.kind, 14, d.name, d.charging)}${ring(d, low, shortLabel(d))}</div>`
      if (shown.length <= 2) {
        return `${open}<div data-justify="between">${header("Batteries")}
          <div data-direction="horizontal" data-justify="between">${shown.map((d) => cell(d, low, false)).join("")}</div>
        </div></ow-widget>`
      }
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between">${shown.slice(0, 2).map(smallCell).join("")}</div>
        <div data-direction="horizontal" data-justify="between">${shown.slice(2, 4).map(smallCell).join("")}</div>
      </div></ow-widget>`
    }
    case "medium":
    case "wide": {
      const shown = devices.slice(0, size === "wide" ? 6 : 4)
      return `${open}<div data-justify="between">
        ${header(devices.length > shown.length ? `Batteries · ${devices.length}` : "Batteries")}
        <div data-direction="horizontal" data-justify="${shown.length > 1 ? "between" : "start"}" data-align="start">${shown.map((d) => cell(d, low, true)).join("")}</div>
      </div></ow-widget>`
    }
    case "large": {
      const rings = devices.slice(0, 4)
      return `${open}<div data-gap="12">
        ${header("Batteries")}
        <div data-direction="horizontal" data-justify="${rings.length > 1 ? "between" : "start"}" data-align="start">${rings.map((d) => cell(d, low, false)).join("")}</div>
        <div data-gap="10">${devices.slice(0, 6).map((d) => row(d, low)).join("")}</div>
      </div></ow-widget>`
    }
  }
}

// Fictional devices, with the names a Bluetooth menu shows out of the box.
const SAMPLE_MAC: Device = { name: "Mac", kind: "mac", level: 0.74, charging: false, parts: [], status: "3:05 left" }
const SAMPLE_DEVICES: ReadonlyArray<Device> = [
  {
    name: "AirPods Pro",
    kind: "earbuds",
    level: 0.61,
    charging: false,
    parts: [
      { label: "Left", level: 0.68, charging: false },
      { label: "Right", level: 0.61, charging: false },
      { label: "Case", level: 0.45, charging: true }
    ]
  },
  { name: "Magic Mouse", kind: "mouse", level: 0.14, charging: false, parts: [] },
  { name: "Magic Keyboard", kind: "keyboard", level: 0.82, charging: true, parts: [] },
  { name: "Game Controller", kind: "gamepad", level: 0.37, charging: false, parts: [] }
]

export const BatteriesWidget: Source.WidgetSource<Settings, BatteriesData> = {
  id: ID,
  title: "Batteries",
  sizes: ["small", "medium", "large", "wide"],
  refresh: 60,
  config: Settings,
  defaults: { lowBattery: 20, hide: [], showMac: true, shortNames: true },
  load,
  view,
  sample: arrange(SAMPLE_MAC, SAMPLE_DEVICES, { lowBattery: 20, hide: [], showMac: true, shortNames: true })
}
