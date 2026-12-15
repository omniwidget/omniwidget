#!/usr/bin/env bun
/**
 * widgetd — keeps every widget instance built and written to the data dir.
 *   bun packages/daemon/src/main.ts
 *   OMNIWIDGET_DATA_DIR=/tmp/ow bun packages/daemon/src/main.ts
 */
import { Cause, Effect, Fiber, Layer } from "effect"
import { layer } from "./Daemon.ts"

const fiber = Effect.runFork(Layer.launch(layer))

const shutdown = () => {
  Effect.runPromise(Fiber.interrupt(fiber)).finally(() => process.exit(0))
}
process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)

fiber.addObserver((exit) => {
  if (exit._tag === "Failure" && !Cause.hasInterruptsOnly(exit.cause)) {
    console.error("widgetd stopped:", exit.cause)
    process.exit(1)
  }
})
