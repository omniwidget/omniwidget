/**
 * Parsers for the macOS tools the batteries widget reads, and the merge that
 * turns their overlapping reports into one list of devices. Everything here
 * is pure, so it is tested against captured output.
 *
 *   pmset -g accps                       the Mac's battery and Bluetooth accessories (fast)
 *   ioreg -r -k BatteryPercent           HID devices: Magic Keyboard, Mouse, Trackpad (fast)
 *   system_profiler SPBluetoothDataType  which AirPods bud is left or right, and devices
 *                                        the others miss (slower; the widget caches it)
 */
import { Schema } from "effect"

export type Kind = "mac" | "earbuds" | "headphones" | "keyboard" | "mouse" | "trackpad" | "gamepad" | "other"

export interface Part {
  readonly label: "Left" | "Right" | "Case"
  /** 0–1 */
  readonly level: number
  readonly charging: boolean
}

export interface Device {
  readonly name: string
  readonly kind: Kind
  /** 0–1: its battery, or for earbuds the lower of the two buds. */
  readonly level: number
  /** Earbuds: a bud is charging (the case has its own flag in `parts`). */
  readonly charging: boolean
  /** Earbuds: left, right and case, as far as they're known. */
  readonly parts: ReadonlyArray<Part>
  /** The Mac: "1:45 left", "Charged", … */
  readonly status?: string
}

// ── pmset -g accps ─────────────────────────────────────────────────────────

export interface PowerSource {
  readonly name: string
  readonly id: number
  readonly level: number
  /** "charging", "discharging", "charged", "finishing charge", "AC attached", … */
  readonly state: string
  readonly minutesLeft?: number
}

export interface Accps {
  readonly onAC: boolean
  readonly sources: ReadonlyArray<PowerSource>
}

/** `pmset -g accps` (also reads `pmset -g batt`, which lists only the Mac's battery). */
export const parseAccps = (text: string): Accps => {
  const sources: Array<PowerSource> = []
  for (const line of text.split("\n")) {
    const m = /^\s*-(.+?) \(id=(\d+)\)\s+(\d+)%;\s*(.*)$/.exec(line)
    if (!m) continue
    const rest = m[4]!.replace(/\s*present:.*$/, "")
    const fields = rest.split(";").map((s) => s.trim()).filter(Boolean)
    const left = /(\d+):(\d+) remaining/.exec(rest)
    const minutes = left ? Number(left[1]) * 60 + Number(left[2]) : 0
    sources.push({
      name: m[1]!.trim(),
      id: Number(m[2]),
      level: Math.min(100, Number(m[3])) / 100,
      state: fields[0] ?? "",
      ...(minutes > 0 ? { minutesLeft: minutes } : {})
    })
  }
  return { onAC: /'AC Power'/.test(text), sources }
}

const hm = (mins: number) => `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`

/** The Mac's own battery, if it has one. */
export const macBattery = (a: Accps): Device | undefined => {
  const b = a.sources.find((s) => s.name.startsWith("InternalBattery"))
  if (b === undefined) return undefined
  const charging = b.state === "charging" || b.state === "finishing charge"
  const status = b.state === "charged"
    ? "Charged"
    : charging
    ? b.minutesLeft !== undefined ? `${hm(b.minutesLeft)} to full` : "Charging"
    : a.onAC
    ? "On power adapter"
    : b.minutesLeft !== undefined
    ? `${hm(b.minutesLeft)} left`
    : "On battery"
  return { name: "Mac", kind: "mac", level: b.level, charging, parts: [], status }
}

// ── ioreg -r -k BatteryPercent ─────────────────────────────────────────────

export interface HidDevice {
  readonly name: string
  readonly level: number
  readonly charging: boolean
  readonly address?: string
  readonly usagePage?: number
  readonly usage?: number
}

/** `ioreg -r -k BatteryPercent` (with or without -l): every entry that reports a battery. */
export const parseIoreg = (text: string): ReadonlyArray<HidDevice> =>
  text.split(/^[\s|]*\+-o /m).slice(1).flatMap((block) => {
    const prop = (key: string) => new RegExp(`^[\\s|]*"${key}" = (.+)$`, "m").exec(block)?.[1]?.trim()
    const str = (key: string) => prop(key)?.match(/^"(.*)"$/)?.[1]
    const num = (key: string) => {
      const v = prop(key)
      return v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined
    }
    const percent = num("BatteryPercent")
    const name = str("Product")
    if (percent === undefined || name === undefined) return []
    const flags = num("BatteryStatusFlags") ?? 0
    const address = str("DeviceAddress")
    const usagePage = num("PrimaryUsagePage")
    const usage = num("PrimaryUsage")
    return [{
      name,
      level: Math.min(100, percent) / 100,
      // Bit 1 is set while the device charges over its cable.
      charging: (flags & 2) !== 0,
      ...(address !== undefined ? { address } : {}),
      ...(usagePage !== undefined ? { usagePage } : {}),
      ...(usage !== undefined ? { usage } : {})
    }]
  })

// ── system_profiler SPBluetoothDataType -json ──────────────────────────────

const BluetoothProps = Schema.Struct({
  device_address: Schema.optionalKey(Schema.String),
  device_minorType: Schema.optionalKey(Schema.String),
  device_batteryLevelMain: Schema.optionalKey(Schema.String),
  device_batteryLevelLeft: Schema.optionalKey(Schema.String),
  device_batteryLevelRight: Schema.optionalKey(Schema.String),
  device_batteryLevelCase: Schema.optionalKey(Schema.String)
})

/** The parts of `system_profiler SPBluetoothDataType -json` the widget reads. */
export const BluetoothReport = Schema.Struct({
  SPBluetoothDataType: Schema.Array(Schema.Struct({
    device_connected: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, BluetoothProps)))
  }))
})
export type BluetoothReport = typeof BluetoothReport.Type

export interface BluetoothDevice {
  readonly name: string
  readonly address?: string
  readonly minorType?: string
  readonly main?: number
  readonly left?: number
  readonly right?: number
  readonly case?: number
}

const percent = (s: string | undefined) => {
  const m = s === undefined ? undefined : /(\d+)\s*%/.exec(s)
  return m ? Math.min(100, Number(m[1])) / 100 : undefined
}

/** Connected devices that report at least one battery level. */
export const bluetoothDevices = (report: BluetoothReport): ReadonlyArray<BluetoothDevice> =>
  report.SPBluetoothDataType.flatMap((c) => c.device_connected ?? []).flatMap((entry) =>
    Object.entries(entry).flatMap(([name, p]) => {
      const levels = {
        main: percent(p.device_batteryLevelMain),
        left: percent(p.device_batteryLevelLeft),
        right: percent(p.device_batteryLevelRight),
        case: percent(p.device_batteryLevelCase)
      }
      if (Object.values(levels).every((v) => v === undefined)) return []
      return [{
        name,
        ...(p.device_address ? { address: p.device_address } : {}),
        ...(p.device_minorType ? { minorType: p.device_minorType } : {}),
        ...Object.fromEntries(Object.entries(levels).filter(([, v]) => v !== undefined))
      }]
    })
  )

// ── merging ────────────────────────────────────────────────────────────────

/** Name key for matching the same device across tools: case, apostrophes and spaces normalized. */
export const nameKey = (name: string) =>
  name.normalize("NFKC").replace(/[’‘`]/g, "'").replace(/\s+/g, " ").trim().toLowerCase()
const addressKey = (a: string) => a.toLowerCase().replace(/[^0-9a-f]/g, "")

export const kindOf = (name: string, hint?: { readonly minorType?: string; readonly earbuds?: boolean; readonly usagePage?: number; readonly usage?: number }): Kind => {
  const n = name.toLowerCase()
  if (/airpods max|headphones|headset|beats (studio|solo)|wh-1000/.test(n)) return "headphones"
  if (hint?.earbuds || /airpods|buds|powerbeats|beats fit|beats flex/.test(n)) return "earbuds"
  if (/keyboard|keys\b/.test(n)) return "keyboard"
  if (/trackpad/.test(n)) return "trackpad"
  if (/mouse|mx (master|anywhere|ergo)/.test(n)) return "mouse"
  if (/controller|gamepad|dualsense|dualshock|joy-con|8bitdo/.test(n)) return "gamepad"
  const t = hint?.minorType?.toLowerCase() ?? ""
  if (/headphone|headset/.test(t)) return "headphones"
  if (/keyboard/.test(t)) return "keyboard"
  if (/mouse/.test(t)) return "mouse"
  if (/trackpad|digitizer/.test(t)) return "trackpad"
  if (/gamepad|joystick/.test(t)) return "gamepad"
  if (hint?.usagePage === 1 && hint.usage === 6) return "keyboard"
  if (hint?.usagePage === 1 && hint.usage === 2) return "mouse"
  if (hint?.usagePage === 13) return "trackpad"
  return "other"
}

const isCharging = (s: PowerSource) => s.state === "charging" || s.state === "finishing charge"

/** Lower of the buds (the ones that run out first); the case alone if no bud is out. */
const levelOf = (parts: ReadonlyArray<Part>) => {
  const buds = parts.filter((p) => p.label !== "Case")
  return Math.min(...(buds.length > 0 ? buds : parts).map((p) => p.level))
}

/**
 * One list from all three tools. pmset is the base (it has charging state and
 * covers AirPods Max, which system_profiler often lists without a level);
 * system_profiler says which bud is left and right and adds devices pmset
 * misses; ioreg adds HID devices neither has. Duplicates are matched by name
 * or Bluetooth address.
 */
export const merge = (input: {
  readonly accps: Accps
  readonly ioreg: ReadonlyArray<HidDevice>
  readonly bluetooth: ReadonlyArray<BluetoothDevice>
}): ReadonlyArray<Device> => {
  const devices: Array<Device> = []
  const seen = new Set<string>()
  const bt = new Map(input.bluetooth.map((b) => [nameKey(b.name), b]))

  // pmset accessories, grouped: "X" (one per bud) and "X Case"
  const groups = new Map<string, { name: string; buds: Array<PowerSource>; case?: PowerSource }>()
  for (const s of input.accps.sources) {
    if (s.name.startsWith("InternalBattery")) continue
    const isCase = / case$/i.test(s.name)
    const name = isCase ? s.name.replace(/ case$/i, "") : s.name
    const g = groups.get(nameKey(name)) ?? { name, buds: [] }
    if (isCase) g.case = s
    else g.buds.push(s)
    groups.set(nameKey(name), g)
  }
  for (const [key, g] of groups) {
    const info = bt.get(key)
    const buds = [...g.buds].sort((a, b) => a.id - b.id)
    const parts: Array<Part> = []
    const earbuds = buds.length === 2 || g.case !== undefined || info?.left !== undefined || info?.right !== undefined
    if (earbuds && buds.length > 0) {
      // pmset's levels are current; system_profiler's (cached) only say which bud is which,
      // by matching levels. Without a match, pmset lists the left bud first.
      const pool = [...buds]
      const take = (level: number | undefined) => {
        const i = level === undefined ? -1 : pool.findIndex((b) => Math.abs(b.level - level) < 0.005)
        return i >= 0 ? pool.splice(i, 1)[0] : undefined
      }
      let left = take(info?.left)
      let right = take(info?.right)
      if (buds.length === 2) {
        left ??= pool.shift()
        right ??= pool.shift()
      } else if (left === undefined && right === undefined) {
        // One bud out: its side is whichever one system_profiler reports alone.
        if (info?.left !== undefined && info.right === undefined) left = pool.shift()
        else if (info?.right !== undefined && info.left === undefined) right = pool.shift()
      }
      if (left) parts.push({ label: "Left", level: left.level, charging: isCharging(left) })
      if (right) parts.push({ label: "Right", level: right.level, charging: isCharging(right) })
    } else if (earbuds && info) {
      if (info.left !== undefined) parts.push({ label: "Left", level: info.left, charging: false })
      if (info.right !== undefined) parts.push({ label: "Right", level: info.right, charging: false })
    }
    const caseLevel = g.case?.level ?? info?.case
    if (caseLevel !== undefined) parts.push({ label: "Case", level: caseLevel, charging: g.case ? isCharging(g.case) : false })
    // A lone bud whose side is unknown still counts, as the device's level.
    const lone = earbuds && buds.length === 1 && !parts.some((p) => p.label !== "Case") ? buds[0] : undefined
    const single = !earbuds && buds.length >= 1 ? buds[0] : undefined
    if (!single && parts.length === 0 && !lone) continue
    devices.push({
      name: g.name,
      kind: kindOf(g.name, { earbuds, ...(info?.minorType ? { minorType: info.minorType } : {}) }),
      level: single ? single.level : lone ? lone.level : levelOf(parts),
      // Earbuds count as charging when a bud is; a charging case shows on the case alone.
      charging: single ? isCharging(single) : lone ? isCharging(lone) : parts.some((p) => p.label !== "Case" && p.charging),
      parts: single ? [] : parts
    })
    seen.add(key)
    if (info?.address) seen.add(addressKey(info.address))
  }

  // Bluetooth devices pmset didn't list
  for (const b of input.bluetooth) {
    if (seen.has(nameKey(b.name)) || (b.address && seen.has(addressKey(b.address)))) continue
    const parts: Array<Part> = [
      ...(b.left !== undefined ? [{ label: "Left" as const, level: b.left, charging: false }] : []),
      ...(b.right !== undefined ? [{ label: "Right" as const, level: b.right, charging: false }] : []),
      ...(b.case !== undefined ? [{ label: "Case" as const, level: b.case, charging: false }] : [])
    ]
    const level = b.main ?? levelOf(parts)
    devices.push({
      name: b.name,
      kind: kindOf(b.name, { earbuds: parts.length > 0, ...(b.minorType ? { minorType: b.minorType } : {}) }),
      level,
      charging: false,
      parts: b.main !== undefined ? [] : parts
    })
    seen.add(nameKey(b.name))
    if (b.address) seen.add(addressKey(b.address))
  }

  // HID devices (Magic Keyboard, Mouse, Trackpad) not seen yet
  for (const h of input.ioreg) {
    if (seen.has(nameKey(h.name)) || (h.address && seen.has(addressKey(h.address)))) continue
    devices.push({
      name: h.name,
      kind: kindOf(h.name, { ...(h.usagePage !== undefined ? { usagePage: h.usagePage } : {}), ...(h.usage !== undefined ? { usage: h.usage } : {}) }),
      level: h.level,
      charging: h.charging,
      parts: []
    })
    seen.add(nameKey(h.name))
    if (h.address) seen.add(addressKey(h.address))
  }
  return devices
}

/** "Sam’s AirPods Pro" → "AirPods Pro". */
export const shortName = (name: string) => name.replace(/^\S+(?:\s\S+)?[’']s\s+(?=\S)/u, "")
