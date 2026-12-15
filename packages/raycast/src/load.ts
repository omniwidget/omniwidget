/**
 * Loading a widget source for a Raycast card: run `load`, render one size,
 * map it. If `load` fails, fall back to the source's `sample` data (marked
 * stale), and failing that, to a Status card that says what went wrong.
 *
 * Returns a Promise so the generated React component doesn't need Effect.
 */
import { Cause, Effect, type Layer } from "effect"
import { type Ir, Platform, Source } from "@omniwidget/core"
import { type Options, type RaycastCard, toRaycast } from "./mapping.ts"

export interface Loaded {
  readonly card: RaycastCard
  /** "live" from `load`, "sample" after a failed load, "error" with neither. */
  readonly from: "live" | "sample" | "error"
  readonly error?: string
  /** The built widget and mapping options, so a card can be re-mapped with new state values. */
  readonly widget?: Ir.Widget
  readonly options?: Options
}

export const loadCardEffect = <Config, Data>(
  source: Source.WidgetSource<Config, Data>,
  size: Ir.Size,
  settings?: unknown
): Effect.Effect<Loaded, never, Platform.Services> =>
  Source.build(source, size, settings ?? source.defaults).pipe(
    Effect.map((widget): Loaded => ({ card: toRaycast(widget), from: "live", widget })),
    Effect.catchCause((cause) => {
      const error = Cause.pretty(cause).split("\n")[0] ?? "Couldn't load"
      return Effect.sync((): Loaded => {
        if (source.sample !== undefined) {
          const widget = Source.render(source, source.sample, size)
          const options = { stale: true, staleNote: `Sample data: ${error}` }
          return { card: toRaycast(widget, options), from: "sample", error, widget, options }
        }
        return {
          card: { template: "Status", title: `${source.title} couldn't load`, subtitle: error, actions: [], losses: [] },
          from: "error",
          error
        }
      })
    })
  )

/** `platform` defaults to just-in-time detection; bundled hosts pass their own (see node.ts). */
export const loadCard = <Config, Data>(
  source: Source.WidgetSource<Config, Data>,
  size: Ir.Size,
  settings?: unknown,
  platform: Layer.Layer<Platform.Services> = Platform.layer
) => Effect.runPromise(Effect.provide(loadCardEffect(source, size, settings), platform))
