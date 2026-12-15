/**
 * Runs a command and returns its stdout, failing on a non-zero exit. Needs a
 * ChildProcessSpawner, which the host provides (see core's Platform.ts).
 *
 * Output is read as UTF-8, falling back to Mac Roman: `pmset` prints
 * accessory names in Mac Roman ("AirPods’s" arrives as byte 0xD5).
 */
import { Effect, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Adapters } from "@omniwidget/core"

export const decode = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return decodeMacRoman(bytes)
  }
}

// Mac Roman's upper half (0x80–0xFF). Inlined because a `bun build --compile`
// binary (the widgetd embedded in Omniwidget.app) has no "macintosh" decoder.
const MAC_ROMAN_HIGH =
  "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø" +
  "¿¡¬√ƒ≈∆«»…\u00A0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uF8FFÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ"

export const decodeMacRoman = (bytes: Uint8Array): string => {
  let out = ""
  for (const b of bytes) out += b < 0x80 ? String.fromCharCode(b) : MAC_ROMAN_HIGH[b - 0x80]!
  return out
}

export const run = (adapter: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make(command, args))
    const [stdout, stderr, code] = yield* Effect.all([
      Stream.mkUint8Array(handle.stdout),
      handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      handle.exitCode
    ], { concurrency: "unbounded" })
    if (code !== 0) {
      return yield* new Adapters.AdapterError({ adapter, message: `${command} exited with ${code}: ${stderr.trim().slice(0, 200)}` })
    }
    return decode(stdout)
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (cause) => Effect.fail(new Adapters.AdapterError({ adapter, message: `Could not run ${command}`, cause })))
  )
