import { Clock, Effect } from "effect"
import { SunWidget } from "@omniwidget/widget-sun"
import { Source, type Ir, Platform } from "@omniwidget/core"

/** 10:13 AM in Toronto on 2026-12-15: the reference moment used by the sun widget tests. */
export const NOW = Date.parse("2026-12-15T15:13:00Z")

export const fixedClock = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const clock = yield* Clock.Clock
    return yield* Effect.provideService(self, Clock.Clock, {
      ...clock,
      currentTimeMillisUnsafe: () => NOW,
      currentTimeMillis: Effect.succeed(NOW)
    })
  })

export const sunAt = (size: Ir.Size) =>
  Effect.runPromise(fixedClock(Source.build(SunWidget, size)).pipe(Effect.provide(Platform.layer)))
