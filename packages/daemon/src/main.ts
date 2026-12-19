#!/usr/bin/env bun
/**
 * widgetd — keeps every widget instance built and written to the data dir.
 *   bun packages/daemon/src/main.ts                     run the daemon
 *   bun packages/daemon/src/main.ts list-pending        data sources waiting for approval
 *   bun packages/daemon/src/main.ts approve <id>        approve a widget's shell/mcp sources
 *   bun packages/daemon/src/main.ts revoke <id>         withdraw them
 *   bun packages/daemon/src/main.ts login <server>      sign in to an OAuth MCP server from mcp.json
 *   bun packages/daemon/src/main.ts logout <server>     forget that sign-in (Keychain)
 *   bun packages/daemon/src/main.ts logins              which HTTP servers are signed in
 *   bun packages/daemon/src/main.ts sync                … plus the read-only sync endpoint for iOS (Sync.ts)
 *   bun packages/daemon/src/main.ts sync pair           print the pairing code; `sync reset-token` rotates it
 *   OMNIWIDGET_DATA_DIR=/tmp/ow bun packages/daemon/src/main.ts
 *
 * One daemon per data dir (Singleton.ts): a second one exits with code 75.
 * Also compiled to a standalone binary embedded in Omniwidget.app
 * (`bun build --compile`, apps/macos/build-widgetd.sh), so the Bun platform is
 * imported statically here rather than picked lazily by Platform.layer.
 *
 * `<id>` is an instance id from instances.json or a saved widget's id.
 */
import * as BunServices from "@effect/platform-bun/BunServices"
import { VERSION } from "@omniwidget/core"
import { Cause, Effect, Fiber, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { approve, listPending, revoke } from "./Approvals.ts"
import { DataDir, layerWith } from "./Daemon.ts"
import { Files } from "./Files.ts"
import { HttpServer, McpConfigJson, mcpConfigPath } from "./McpServers.ts"
import { McpAuth } from "./OAuth.ts"
import { ALREADY_RUNNING_EXIT, AlreadyRunning, holdDaemonLock } from "./Singleton.ts"
import * as Sync from "./Sync.ts"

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

const usage = "usage: widgetd [list-pending | approve <id> | revoke <id> | login <server> | logout <server> | logins | sync [pair | reset-token]]"

/** The HTTP entries of mcp.json. */
const httpServers = (files: Files["Service"], dir: string) =>
  Effect.gen(function*() {
    const path = mcpConfigPath(dir)
    const text = yield* files.read(path)
    if (Option.isNone(text)) return yield* Effect.fail(new Error(`no ${path}; add the server there first (Claude Desktop's mcpServers format)`))
    const config = yield* Schema.decodeUnknownEffect(McpConfigJson)(text.value)
    const out: Record<string, HttpServer> = {}
    for (const [name, entry] of Object.entries(config.mcpServers)) if ("url" in entry) out[name] = entry
    return out
  })

const withAuth = <A, E>(f: (auth: McpAuth["Service"], files: Files["Service"], dataDir: string) => Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    return yield* f(yield* McpAuth, yield* Files, yield* DataDir)
  }).pipe(Effect.provide(Layer.mergeAll(Files.layer, DataDir.layer, McpAuth.layerKeychain)))

export const runDaemon = (args: ReadonlyArray<string> = process.argv.slice(2)): void => {
  const [command, id] = args
  if (command === "--help" || command === "-h") {
    console.log(usage)
    process.exit(0)
  }
  if (command === "--version" || command === "-v") {
    console.log(VERSION)
    process.exit(0)
  }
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
  } else if (command === "login" || command === "logout") {
    if (!id) {
      console.error(usage)
      process.exit(2)
    }
    cli(withAuth((auth, files, dir) =>
      command === "logout"
        ? Effect.map(auth.logout(id), (had) => console.log(had ? `Signed out of ${id}.` : `Wasn't signed in to ${id}.`))
        : Effect.gen(function*() {
          const server = (yield* httpServers(files, dir))[id]
          if (server === undefined) return yield* Effect.fail(new Error(`no HTTP server "${id}" in ${mcpConfigPath(dir)}`))
          yield* auth.login(id, server)
          console.log(`Signed in to ${id}. Widgets that use it pick it up at their next refresh.`)
        })
    ))
  } else if (command === "logins") {
    cli(withAuth((auth, files, dir) =>
      Effect.gen(function*() {
        const servers = yield* httpServers(files, dir)
        if (Object.keys(servers).length === 0) return console.log("No HTTP servers in mcp.json.")
        for (const [name, server] of Object.entries(servers)) {
          const hasHeader = Object.keys(server.headers ?? {}).some((h) => h.toLowerCase() === "authorization")
          console.log(`${name}\t${server.url}\t${hasHeader ? "Authorization header" : yield* auth.status(name, server)}`)
        }
      })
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
    const layer = layerWith(Layer.merge(BunServices.layer, FetchHttpClient.layer))
    const daemon = command === "sync" || Sync.enabledByEnv() ? Sync.withSync(layer) : layer
    const fiber = Effect.runFork(
      Effect.gen(function*() {
        yield* holdDaemonLock(yield* DataDir)
        return yield* Layer.launch(daemon)
      }).pipe(Effect.scoped, Effect.provide(DataDir.layer))
    )

    const shutdown = () => {
      Effect.runPromise(Fiber.interrupt(fiber)).finally(() => process.exit(0))
    }
    process.once("SIGINT", shutdown)
    process.once("SIGTERM", shutdown)
    // Started by Omniwidget.app or its agent: don't outlive them (we'd keep the
    // data dir's lock, and the restarted host's widgetd would wait for us).
    // OMNIWIDGET_PARENT_PID is the host's pid. (Not process.ppid: Bun can
    // report a stale value for it once read.)
    const parent = Number(process.env.OMNIWIDGET_PARENT_PID)
    if (Number.isInteger(parent) && parent > 1) {
      setInterval(() => {
        try {
          process.kill(parent, 0)
        } catch (error) {
          if ((error as { code?: string }).code === "ESRCH") shutdown()
        }
      }, 2_000).unref()
    }

    fiber.addObserver((exit) => {
      if (exit._tag === "Failure" && !Cause.hasInterruptsOnly(exit.cause)) {
        const already = Cause.findErrorOption(exit.cause).pipe(Option.filter((e) => e instanceof AlreadyRunning))
        if (Option.isSome(already)) {
          console.error(`widgetd: ${already.value.message}`)
          process.exit(ALREADY_RUNNING_EXIT)
        }
        console.error("widgetd stopped:", exit.cause)
        process.exit(1)
      }
    })
  }
}

if (import.meta.main) runDaemon()
