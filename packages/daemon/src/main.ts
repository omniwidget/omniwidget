#!/usr/bin/env bun
/**
 * widgetd — keeps every widget instance built and written to the data dir.
 *   bun packages/daemon/src/main.ts                     run the daemon
 *   bun packages/daemon/src/main.ts list-pending        data sources waiting for approval
 *   bun packages/daemon/src/main.ts approve <id>        approve a widget's shell/mcp sources
 *   bun packages/daemon/src/main.ts revoke <id>         withdraw them
 *   bun packages/daemon/src/main.ts sync                … plus the read-only sync endpoint for iOS (Sync.ts)
 *   bun packages/daemon/src/main.ts sync pair           print the pairing code; `sync reset-token` rotates it
 *   OMNIWIDGET_DATA_DIR=/tmp/ow bun packages/daemon/src/main.ts
 *
 * `<id>` is an instance id from instances.json or a saved widget's id.
 */
import { Cause, Effect, Fiber, Layer } from "effect"
import { approve, listPending, revoke } from "./Approvals.ts"
import { DataDir, layer } from "./Daemon.ts"
import { Files } from "./Files.ts"
import * as Sync from "./Sync.ts"

const [command, id] = process.argv.slice(2)

const withFiles = <A, E>(f: (files: Files["Service"], dataDir: string) => Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    return yield* f(yield* Files, yield* DataDir)
  }).pipe(Effect.provide(Layer.merge(Files.layer, DataDir.layer)))

const cli = (effect: Effect.Effect<void, unknown>) =>
  Effect.runPromise(effect).then(
    () => process.exit(0),
    (error) => {
      console.error(String(error instanceof Error ? error.message : error))
      process.exit(1)
    }
  )

const usage = "usage: widgetd [list-pending | approve <id> | revoke <id> | sync [pair | reset-token]]"

if (command === "list-pending") {
  cli(withFiles((files, dir) =>
    Effect.map(listPending(files, dir), (pending) => {
      if (pending.length === 0) return console.log("Nothing is waiting for approval.")
      for (const p of pending) console.log(`${p.instance}\t${p.title || p.widget}\t${p.name}\t${p.summary}`)
      console.log(`\nApprove with: widgetd approve <instance>`)
    })
  ))
} else if (command === "approve" || command === "revoke") {
  if (!id) {
    console.error(usage)
    process.exit(2)
  }
  cli(withFiles((files, dir) =>
    command === "approve"
      ? Effect.map(approve(files, dir, id), (r) =>
        console.log(
          r.approved.length === 0
            ? `Nothing new to approve for ${r.title || r.widget}.`
            : `Approved for ${r.title || r.widget}:\n${r.approved.map((s) => `  ${s}`).join("\n")}`
        ))
      : Effect.map(revoke(files, dir, id), (r) =>
        console.log(
          r.revoked.length === 0
            ? `Nothing was approved for ${r.title || r.widget}.`
            : `Revoked for ${r.title || r.widget}:\n${r.revoked.map((s) => `  ${s}`).join("\n")}`
        ))
  ))
} else if (command === "sync" && id !== undefined) {
  cli(Effect.gen(function*() {
    if (!(yield* Sync.cli(id))) {
      console.error(usage)
      process.exit(2)
    }
  }).pipe(Effect.provide(Layer.merge(Files.layer, DataDir.layer))))
} else if (command !== undefined && command !== "sync") {
  console.error(usage)
  process.exit(2)
} else {
  const fiber = Effect.runFork(Layer.launch(command === "sync" || Sync.enabledByEnv() ? Sync.withSync(layer) : layer))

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
}
