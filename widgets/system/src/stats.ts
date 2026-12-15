/**
 * Parsers for the macOS tools the system widget reads. Each takes the raw
 * command output and returns plain numbers, so they can be tested against
 * captured output without running anything.
 */

/** `top -l 2 -n 0 -s 1`: the last "CPU usage" line (the first is since boot). */
export const parseTopCpu = (text: string): { readonly user: number; readonly sys: number } => {
  const lines = text.split("\n").filter((l) => l.startsWith("CPU usage:"))
  const last = lines[lines.length - 1] ?? ""
  const pct = (name: string) => Number(new RegExp(`([\\d.]+)% ${name}`).exec(last)?.[1] ?? 0) / 100
  return { user: pct("user"), sys: pct("sys") }
}

/** `vm_stat`: memory in use (app + wired + compressed), in bytes. */
export const parseVmStat = (text: string): { readonly used: number } => {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 4096)
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(text)?.[1] ?? 0)
  const app = pages("Anonymous pages") - pages("Pages purgeable")
  return { used: Math.max(0, app + pages("Pages wired down") + pages("Pages occupied by compressor")) * pageSize }
}

export type Pressure = "normal" | "warning" | "critical"

/**
 * `sysctl -n hw.memsize hw.ncpu vm.loadavg kern.memorystatus_vm_pressure_level vm.swapusage kern.boottime`,
 * one value per line in that order.
 */
export const parseSysctl = (text: string, now: number) => {
  const [memsize = "0", ncpu = "1", loadavg = "", pressure = "1", swap = "", boot = ""] = text.split("\n")
  const load = (loadavg.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
  const swapUsed = /used = ([\d.]+)M/.exec(swap)?.[1]
  const bootSec = Number(/sec = (\d+)/.exec(boot)?.[1] ?? 0)
  const level = Number(pressure)
  return {
    memTotal: Number(memsize),
    cores: Math.max(1, Number(ncpu)),
    load: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0] as const,
    pressure: (level >= 4 ? "critical" : level >= 2 ? "warning" : "normal") as Pressure,
    swapUsed: swapUsed === undefined ? 0 : Number(swapUsed) * 1024 * 1024,
    uptimeMs: bootSec > 0 ? Math.max(0, now - bootSec * 1000) : 0
  }
}

/** `df -k <path>`: the volume's size and free space, in bytes. */
export const parseDf = (text: string): { readonly total: number; readonly free: number } => {
  const row = text.trim().split("\n").at(-1)?.trim().split(/\s+/) ?? []
  return { total: Number(row[1] ?? 0) * 1024, free: Number(row[3] ?? 0) * 1024 }
}

export interface Battery {
  /** 0–1 */
  readonly charge: number
  readonly state: "charging" | "discharging" | "charged" | "not charging"
  readonly onPower: boolean
  /** Minutes to empty (discharging) or full (charging), when macOS has an estimate. */
  readonly minutesLeft?: number
}

/** `pmset -g batt`; undefined on Macs without a battery. */
export const parsePmset = (text: string): Battery | undefined => {
  const line = text.split("\n").find((l) => /\d+%;/.test(l))
  if (line === undefined) return undefined
  const charge = Number(/(\d+)%;/.exec(line)?.[1] ?? 0) / 100
  const raw = /%;\s*([^;]+);/.exec(line)?.[1]?.trim() ?? ""
  const state: Battery["state"] = raw === "charging" || raw === "finishing charge"
    ? "charging"
    : raw === "charged"
    ? "charged"
    : raw === "discharging"
    ? "discharging"
    : "not charging"
  const left = /(\d+):(\d+) remaining/.exec(line)
  const minutes = left ? Number(left[1]) * 60 + Number(left[2]) : undefined
  return {
    charge,
    state,
    onPower: text.includes("'AC Power'"),
    ...(minutes !== undefined && minutes > 0 && state !== "charged" ? { minutesLeft: minutes } : {})
  }
}
