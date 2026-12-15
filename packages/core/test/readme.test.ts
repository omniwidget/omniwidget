// Keeps the README's "A widget in 20 lines" example honest.
import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import * as Source from "../src/Source.ts"
import * as Platform from "../src/Platform.ts"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

const Uptime: Source.WidgetSource<{ host: string }, { up: number }> = {
  id: "uptime",
  title: "Uptime",
  sizes: ["small"],
  refresh: 60,
  config: Schema.Struct({ host: Schema.String }),
  defaults: { host: "example.com" },
  load: () => Effect.succeed({ up: 0.9993 }),
  view: (d) => `
    <ow-widget background="#0f172a" foreground="#e2e8f0">
      <p data-tone="muted">Uptime</p>
      <h2>${(d.up * 100).toFixed(2)}%</h2>
      <meter value="${d.up}" aria-label="30-day uptime"></meter>
    </ow-widget>`
}

test("README example builds", async () => {
  const w = await runPromise(Source.build(Uptime, "small"))
  expect(w.root._tag === "Stack" && w.root.children.map((n) => n._tag)).toEqual(["Text", "Text", "Gauge"])
  expect(w.appearance?.background).toBe("#0f172a")
})
