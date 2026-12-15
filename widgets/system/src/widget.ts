/**
 * System — this Mac at a glance: CPU, memory, disk and battery as ring
 * gauges, with load, swap and time left as stats. Reads `top`, `vm_stat`,
 * `sysctl`, `df`, `pmset` and `sw_vers` (macOS only).
 */
import { Clock, Effect, Schema } from "effect"
import type { Ir, Source } from "@omniwidget/core"
import { platform, run } from "./shell.ts"
import { type Battery, parseDf, parsePmset, parseSysctl, parseTopCpu, parseVmStat, type Pressure } from "./stats.ts"

export const Settings = Schema.Struct({
  /** The volume whose free space is shown. On macOS the user's files live on the Data volume. */
  volume: Schema.NonEmptyString,
  /** Hide the battery on desktops or when you don't care. */
  showBattery: Schema.Boolean
})
export type Settings = typeof Settings.Type

export interface SystemData {
  readonly os: string
  readonly uptimeMs: number
  /** Fractions of all cores, 0–1. */
  readonly cpu: { readonly user: number; readonly sys: number }
  readonly load: readonly [number, number, number]
  readonly cores: number
  readonly memory: { readonly total: number; readonly used: number; readonly pressure: Pressure }
  readonly swapUsed: number
  readonly disk: { readonly total: number; readonly free: number }
  readonly battery?: Battery
}

const ID = "system"

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const now = yield* Clock.currentTimeMillis
  const sh = (command: string, ...args: ReadonlyArray<string>) => run(ID, command, args)
  const out = yield* Effect.all({
    top: sh("top", "-l", "2", "-n", "0", "-s", "1"),
    vm: sh("vm_stat"),
    sysctl: sh("sysctl", "-n", "hw.memsize", "hw.ncpu", "vm.loadavg", "kern.memorystatus_vm_pressure_level", "vm.swapusage", "kern.boottime"),
    df: sh("df", "-k", settings.volume),
    batt: settings.showBattery ? sh("pmset", "-g", "batt") : Effect.succeed(""),
    os: sh("sw_vers", "-productVersion")
  }, { concurrency: "unbounded" }).pipe(Effect.provide(platform))
  const sys = parseSysctl(out.sysctl.trim(), now)
  const battery = parsePmset(out.batt)
  return {
    os: `macOS ${out.os.trim()}`,
    uptimeMs: sys.uptimeMs,
    cpu: parseTopCpu(out.top),
    load: sys.load,
    cores: sys.cores,
    memory: { total: sys.memTotal, used: Math.min(sys.memTotal, parseVmStat(out.vm).used), pressure: sys.pressure },
    swapUsed: sys.swapUsed,
    disk: parseDf(out.df),
    ...(battery ? { battery } : {})
  } satisfies SystemData
})

// ── formatting ─────────────────────────────────────────────────────────────

const GiB = 1024 ** 3
const gb = (bytes: number, base = GiB) => {
  const v = bytes / base
  return v >= 1000 ? `${(v / 1000).toFixed(1)} TB` : `${v >= 10 ? Math.round(v) : v.toFixed(1)} GB`
}
const diskGb = (bytes: number) => gb(bytes, 1e9)
const pct = (f: number) => `${Math.round(f * 100)}%`
export const duration = (ms: number) => {
  const mins = Math.floor(ms / 60_000)
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  return d > 0 ? `${d}d ${h}h` : `${h}h ${mins % 60}m`
}
const hm = (mins: number) => `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`
const loadAvg = (n: number) => n.toFixed(n >= 10 ? 1 : 2)

const usageTone = (f: number) => (f >= 0.9 ? "danger" : f >= 0.75 ? "warning" : "default")
const batteryTone = (b: Battery) => (b.state === "charging" ? "success" : b.charge <= 0.2 ? "danger" : "default")
const pressureTone = (p: Pressure) => (p === "critical" ? "danger" : p === "warning" ? "warning" : "success")

export const cpuUsed = (d: SystemData) => Math.min(1, d.cpu.user + d.cpu.sys)
export const diskUsed = (d: SystemData) => (d.disk.total > 0 ? Math.min(1, 1 - d.disk.free / d.disk.total) : 0)
export const memUsed = (d: SystemData) => (d.memory.total > 0 ? Math.min(1, d.memory.used / d.memory.total) : 0)

export const batteryNote = (b: Battery) =>
  b.state === "charged"
    ? "Charged"
    : b.state === "charging"
    ? b.minutesLeft !== undefined ? `${hm(b.minutesLeft)} to full` : "Charging"
    : b.state === "not charging"
    ? "Not charging"
    : b.minutesLeft !== undefined ? `${hm(b.minutesLeft)} left` : "On battery"

const ring = (label: string, value: number, tone: string) =>
  `<meter data-variant="ring" min="0" max="1" value="${value.toFixed(3)}" aria-label="${label}" data-tone="${tone}"></meter>`

const rings = (d: SystemData) =>
  [
    ring("CPU", cpuUsed(d), usageTone(cpuUsed(d))),
    ring("Memory", memUsed(d), usageTone(memUsed(d))),
    ring("Disk", diskUsed(d), usageTone(diskUsed(d))),
    d.battery ? ring("Battery", d.battery.charge, batteryTone(d.battery)) : ""
  ].filter(Boolean)

export const view = (d: SystemData, size: Ir.Size): string => {
  const open = `<ow-widget title="System" background="#ECEFF3" foreground="#1B2430">`
  const [cpu = "", mem = "", disk = "", batt = ""] = rings(d)
  const pressure = `<mark data-tone="${pressureTone(d.memory.pressure)}">${d.memory.pressure === "normal" ? "Memory OK" : `Memory ${d.memory.pressure}`}</mark>`
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between">${cpu}${mem}</div>
        <div data-direction="horizontal" data-justify="between">${disk}${batt}</div>
      </div></ow-widget>`
    case "medium":
    case "wide":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between" data-align="center">
          <div data-gap="0"><strong>This Mac</strong><small data-tone="muted">${d.os} · up ${duration(d.uptimeMs)}</small></div>
          ${pressure}
        </div>
        <div data-direction="horizontal" data-justify="between">${rings(d).join("")}</div>
        <small data-tone="muted">${[
          `Load ${loadAvg(d.load[0])}`,
          `${diskGb(d.disk.free)} free`,
          d.battery ? batteryNote(d.battery) : `Swap ${gb(d.swapUsed)}`
        ].join(" · ")}</small>
      </div></ow-widget>`
    case "large":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between" data-align="center">
          <div data-gap="0"><h2>This Mac</h2><small data-tone="muted">${d.os} · ${d.cores} cores · up ${duration(d.uptimeMs)}</small></div>
          ${pressure}
        </div>
        <div data-direction="horizontal" data-justify="between">${rings(d).join("")}</div>
        <div data-direction="horizontal" data-justify="between"><dl>
          <dt>CPU</dt><dd data-delta="${pct(d.cpu.user)} user · ${pct(d.cpu.sys)} sys">${pct(cpuUsed(d))}</dd>
          <dt>Load</dt><dd data-delta="${loadAvg(d.load[1])} · ${loadAvg(d.load[2])}">${loadAvg(d.load[0])}</dd>
          <dt>Swap</dt><dd data-delta="in use">${gb(d.swapUsed)}</dd>
        </dl></div>
        <div data-direction="horizontal" data-justify="between"><dl>
          <dt>Memory</dt><dd data-delta="of ${gb(d.memory.total)}">${gb(d.memory.used)}</dd>
          <dt>Disk free</dt><dd data-delta="of ${diskGb(d.disk.total)}" data-tone="${diskUsed(d) >= 0.9 ? "danger" : "default"}">${diskGb(d.disk.free)}</dd>
          ${d.battery
            ? `<dt>Battery</dt><dd data-delta="${batteryNote(d.battery)}" data-tone="${batteryTone(d.battery)}">${pct(d.battery.charge)}</dd>`
            : `<dt>Cores</dt><dd data-delta="logical">${d.cores}</dd>`}
        </dl></div>
      </div></ow-widget>`
  }
}

export const SystemWidget: Source.WidgetSource<Settings, SystemData> = {
  id: ID,
  title: "System",
  sizes: ["small", "medium", "large"],
  refresh: 60,
  config: Settings,
  defaults: { volume: "/System/Volumes/Data", showBattery: true },
  load,
  view,
  sample: {
    os: "macOS 26.2",
    uptimeMs: (3 * 24 + 6) * 3_600_000 + 17 * 60_000,
    cpu: { user: 0.18, sys: 0.09 },
    load: [3.21, 2.94, 2.71],
    cores: 10,
    memory: { total: 32 * GiB, used: 21.4 * GiB, pressure: "normal" },
    swapUsed: 0.8 * GiB,
    disk: { total: 994.66e9, free: 312.4e9 },
    battery: { charge: 0.76, state: "discharging", onPower: false, minutesLeft: 252 }
  }
}
