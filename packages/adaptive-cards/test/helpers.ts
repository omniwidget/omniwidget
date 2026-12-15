import { Clock, Effect } from "effect"
import { type SunData, SunWidget } from "@omniwidget/widget-sun"
import Ajv from "ajv"
import draft6 from "ajv/dist/refs/json-schema-draft-06.json"
import { type Ir, Platform } from "@omniwidget/core"
import { Card } from "../src/index.ts"
import { spacingFor, textOf } from "../src/Output.ts"

const fixedClock = (ms: number): Clock.Clock => ({
  currentTimeMillisUnsafe: () => ms,
  currentTimeMillis: Effect.succeed(ms),
  currentTimeNanosUnsafe: () => BigInt(ms) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(ms) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => BigInt(ms) * 1_000_000n,
  monotonicTimeNanos: Effect.succeed(BigInt(ms) * 1_000_000n),
  sleep: () => Effect.void
})

/** Sun data for the widget's default place (Toronto) at a fixed instant. */
export const sunAt = (iso: string): SunData =>
  Effect.runSync(SunWidget.load(SunWidget.defaults).pipe(Effect.provideService(Clock.Clock, fixedClock(Date.parse(iso))), Effect.provide(Platform.browser)))

const validators = new Map<string, (card: unknown) => ReadonlyArray<string>>()

/** Validates against the vendored official JSON schema; returns error messages. */
export const validate = async (card: unknown, version: "1.5" | "1.6" = "1.5"): Promise<ReadonlyArray<string>> => {
  let v = validators.get(version)
  if (!v) {
    const schema = await Bun.file(new URL(`fixtures/adaptive-card-${version}.0.schema.json`, import.meta.url)).json()
    // draft-06 uses `$id`; these files still carry the draft-04 `id`, which Ajv rejects.
    delete schema.id
    delete schema.$schema
    // The 1.6.0 file has draft-03 style `"required": false` inside two property
    // definitions (Media.captionSources, MediaSource.mimeType), which Ajv
    // refuses to compile. Drop those two keys (a no-op in draft-06 terms).
    for (const [def, prop] of [["Media", "captionSources"], ["MediaSource", "mimeType"]] as const) {
      const p = schema.definitions?.[def]?.properties?.[prop]
      if (p && typeof p.required === "boolean") delete p.required
    }
    const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false })
    ajv.addMetaSchema(draft6)
    const compiled = ajv.compile(schema)
    v = (c) => (compiled(c) ? [] : (compiled.errors ?? []).map((e) => `${e.instancePath} ${e.message}`))
    validators.set(version, v)
  }
  return v(card)
}

/**
 * What the round trip IR → card → IR is documented to keep: everything but
 * gaps snapped to named spacings, explicit `align: "start"`, Stat tones,
 * Run buttons, accent Badge tones, Gauge variants, and Html/Raster (which
 * arrive as muted text when the host gives no snapshot).
 */
export const expectedAfterRoundTrip = (n: Ir.Node): Ir.Node | undefined => {
  switch (n._tag) {
    case "Stack": {
      const children = n.children.flatMap((c) => {
        const e = expectedAfterRoundTrip(c)
        return e ? [e] : []
      })
      if (children.length === 1) return children[0]
      if (children.length === 0) return undefined
      const { align, gap, ...rest } = n
      const spacing = spacingFor(gap)
      return {
        ...rest,
        ...(spacing === undefined ? {} : { gap: Card.SPACING_POINTS[spacing] }),
        ...(align && align !== "start" ? { align } : {}),
        children
      }
    }
    case "Stat": {
      const { tone: _, ...rest } = n
      return rest
    }
    case "Button":
      return n.action._tag === "Run" ? undefined : n
    case "Badge":
      return n.tone === "accent" ? { _tag: "Badge", label: n.label } : n
    case "Gauge": {
      const { variant: _, ...rest } = n
      return rest
    }
    case "Html":
    case "Raster":
      return { _tag: "Text", text: textOf(n), style: "body", tone: "muted" }
    default:
      return n
  }
}
