import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Duration, Effect, Exit, Layer, Option } from "effect"
import { Declarative, Platform } from "@omniwidget/core"
import { Files, McpAuth, McpServers, TokenStore } from "../src/index.ts"
import { fakeBrowser, startFakeOAuth } from "./fixtures/fake-oauth.ts"

let dir = ""
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "widgetd-oauth-"))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

const writeConfig = (servers: Record<string, unknown>) => Bun.write(join(dir, "mcp.json"), JSON.stringify({ mcpServers: servers }))

const browser = (url: string) => Effect.promise(() => fakeBrowser(url))

/** McpServers + McpAuth over one in-memory token store (no Keychain in tests). */
const program = <A, E>(store: TokenStore["Service"], f: (s: McpServers["Service"], auth: McpAuth["Service"]) => Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    return yield* f(yield* McpServers, yield* McpAuth)
  }).pipe(
    Effect.provide(McpServers.layerAt(dir).pipe(Layer.provideMerge(McpAuth.layer))),
    Effect.provide(Layer.mergeAll(Files.layer, Platform.layer, Layer.succeed(TokenStore, store))),
    Effect.scoped
  )
const run = <A, E>(store: TokenStore["Service"], f: (s: McpServers["Service"], auth: McpAuth["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(program(store, f))
const runExit = <A, E>(store: TokenStore["Service"], f: (s: McpServers["Service"], auth: McpAuth["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromiseExit(program(store, f))

const whoami = (s: McpServers["Service"], server = "cloud") => s.call({ server, tool: "whoami", args: {}, timeout: Duration.seconds(10) })

describe("remote MCP servers with OAuth", () => {
  test("login runs discovery, registration, PKCE and the code exchange; calls carry the token", async () => {
    const fake = startFakeOAuth()
    try {
      await writeConfig({ cloud: { url: fake.mcpUrl } })
      const store = TokenStore.memory()
      const result = await run(store, (s, auth) =>
        Effect.gen(function*() {
          const before = yield* Effect.exit(whoami(s))
          yield* auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: browser })
          const status = yield* auth.status("cloud", { url: fake.mcpUrl })
          const value = yield* whoami(s)
          return { before, status, value }
        }))
      // Before login: needs-login, not a generic error.
      expect(Exit.isFailure(result.before)).toBe(true)
      const cause = Exit.isFailure(result.before) ? Option.getOrUndefined(Exit.findErrorOption(result.before)) : undefined
      expect(Declarative.needsLoginOf(cause)?.server).toBe("cloud")
      expect(result.status).toBe("signed-in")
      expect(result.value).toEqual({ user: "ada", calls: 1 })

      expect(fake.stats.registrations).toBe(1)
      expect(fake.stats.codeGrants).toBe(1)
      const authz = fake.stats.authorizations[0]!
      expect(authz.code_challenge_method).toBe("S256")
      expect(authz.resource).toBe(fake.mcpUrl)
      expect(authz.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
      expect(authz.state).toMatch(/^[0-9a-f]{32}$/)
      expect(authz.scope).toContain("widgets.read")
      expect(fake.stats.mcpAuth.at(-1)).toMatch(/^Bearer at-/)

      const stored = Option.getOrThrow(await Effect.runPromise(store.get("cloud")))
      expect(stored.serverUrl).toBe(fake.mcpUrl)
      expect(typeof stored.tokens?.refresh_token).toBe("string")
      expect(typeof stored.client?.client_id).toBe("string")
    } finally {
      fake.stop()
    }
  }, 30_000)

  test("a rejected token is refreshed once and the call retried; a revoked grant means needs-login", async () => {
    const fake = startFakeOAuth()
    try {
      await writeConfig({ cloud: { url: fake.mcpUrl } })
      const store = TokenStore.memory()
      await run(store, (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: browser }))
      const tokenBefore = Option.getOrThrow(await Effect.runPromise(store.get("cloud"))).tokens?.access_token

      fake.expireAccessTokens()
      const refreshed = await run(store, (s) => whoami(s))
      expect(refreshed).toEqual({ user: "ada", calls: 1 })
      expect(fake.stats.refreshGrants).toBe(1)
      const tokenAfter = Option.getOrThrow(await Effect.runPromise(store.get("cloud"))).tokens?.access_token
      expect(tokenAfter).not.toBe(tokenBefore)

      fake.expireAccessTokens()
      fake.revokeRefreshTokens()
      const exit = await runExit(store, (s) => whoami(s))
      const error = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined
      expect(Declarative.needsLoginOf(error)?.server).toBe("cloud")
      // The dead tokens are gone; the registration is kept for the next login.
      const after = Option.getOrThrow(await Effect.runPromise(store.get("cloud")))
      expect(after.tokens).toBeUndefined()
      expect(after.client?.client_id).toBeDefined()
    } finally {
      fake.stop()
    }
  }, 30_000)

  test("tokens about to expire are refreshed before the request", async () => {
    const fake = startFakeOAuth({ ttl: 30 })
    try {
      await writeConfig({ cloud: { url: fake.mcpUrl } })
      const store = TokenStore.memory()
      await run(store, (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: browser }))
      fake.setTtl(3600)
      const unauthorizedBefore = fake.stats.mcpAuth.length
      await run(store, (s) => whoami(s))
      expect(fake.stats.refreshGrants).toBe(1)
      // No 401 round trip: the refreshed token went out with the first request.
      const sent = fake.stats.mcpAuth.slice(unauthorizedBefore)
      expect(sent.every((h) => h?.startsWith("Bearer at-"))).toBe(true)
    } finally {
      fake.stop()
    }
  }, 30_000)

  test("a second login reuses the registered client when its redirect port is free", async () => {
    const fake = startFakeOAuth()
    try {
      const store = TokenStore.memory()
      await run(store, (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: browser }))
      await run(store, (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: browser }))
      expect(fake.stats.registrations).toBe(1)
      expect(fake.stats.codeGrants).toBe(2)
      expect(fake.stats.authorizations[1]!.redirect_uri).toBe(fake.stats.authorizations[0]!.redirect_uri)
    } finally {
      fake.stop()
    }
  }, 30_000)

  test("tokens are never sent to a different URL under the same server name", async () => {
    const fake = startFakeOAuth()
    const other = startFakeOAuth()
    try {
      const store = TokenStore.memory()
      await run(store, (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: browser }))
      await writeConfig({ cloud: { url: other.mcpUrl } })
      const exit = await runExit(store, (s) => whoami(s))
      expect(Exit.isFailure(exit)).toBe(true)
      expect(other.stats.mcpAuth.every((h) => h === null)).toBe(true)
    } finally {
      fake.stop()
      other.stop()
    }
  }, 30_000)

  test("a source on a server that needs login shows the Needs login state, not an error", async () => {
    const fake = startFakeOAuth()
    try {
      await writeConfig({ cloud: { url: fake.mcpUrl } })
      const html = `<ow-widget title="Me">
        <ow-data name="me" source="mcp" server="cloud" tool="whoami" sample='{"user":"x"}'></ow-data>
        <p>{{me.user}}</p></ow-widget>`
      const def = Declarative.define(html)
      const loaded = await run(TokenStore.memory(), (s) =>
        Declarative.load(def.specs, { isApproved: () => true, mcp: s.call }).pipe(Effect.provide(Platform.layer)))
      expect(loaded.status.me?.state).toBe("needs-login")
      expect(loaded.needsLogin).toEqual(["cloud"])
      const view = Declarative.view(html, "Me")(loaded)
      expect(view).toContain("Needs login")
      expect(view).toContain("widgetd login cloud")
    } finally {
      fake.stop()
    }
  }, 30_000)

  test("the browser coming back with an error or a wrong state fails the login", async () => {
    const fake = startFakeOAuth()
    try {
      const forged = (url: string) =>
        Effect.promise(async () => {
          const redirect = new URL(new URL(url).searchParams.get("redirect_uri")!)
          redirect.searchParams.set("code", "x")
          redirect.searchParams.set("state", "not-the-state")
          await (await fetch(redirect)).text()
        })
      const exit = await runExit(TokenStore.memory(), (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: forged }))
      expect(String(exit)).toContain("state doesn't match")
      const denied = (url: string) =>
        Effect.promise(async () => {
          const redirect = new URL(new URL(url).searchParams.get("redirect_uri")!)
          redirect.searchParams.set("error", "access_denied")
          await (await fetch(redirect)).text()
        })
      const exit2 = await runExit(TokenStore.memory(), (_, auth) => auth.login("cloud", { url: fake.mcpUrl }, { openBrowser: denied }))
      expect(String(exit2)).toContain("access_denied")
      expect(fake.stats.codeGrants).toBe(0)
    } finally {
      fake.stop()
    }
  }, 30_000)
})

describe.skipIf(!existsSync("/usr/bin/security"))("Keychain token store", () => {
  test("stores, reads (in chunks) and removes items in a temporary keychain", async () => {
    const kdir = await mkdtemp(join(tmpdir(), "widgetd-keychain-"))
    const keychain = join(kdir, "test.keychain-db")
    const sh = (args: Array<string>) => Bun.spawnSync(["/usr/bin/security", ...args], { stdout: "ignore", stderr: "ignore" }).exitCode
    expect(sh(["create-keychain", "-p", "test", keychain])).toBe(0)
    try {
      expect(sh(["unlock-keychain", "-p", "test", keychain])).toBe(0)
      const store = TokenStore.keychain({ keychain, service: "dev.omniwidget.mcp.test" })
      const value = {
        serverUrl: "https://example.com/mcp",
        redirectUrl: "http://127.0.0.1:5555/callback",
        tokens: { access_token: "a".repeat(5000), refresh_token: "r\"\\é", token_type: "Bearer", expires_in: 3600 },
        savedAt: 1
      }
      expect(Option.isNone(await Effect.runPromise(store.get("srv")))).toBe(true)
      await Effect.runPromise(store.set("srv", value))
      expect(Option.getOrThrow(await Effect.runPromise(store.get("srv")))).toEqual(value)
      // Overwrite with something shorter: leftover chunks go.
      await Effect.runPromise(store.set("srv", { serverUrl: "https://example.com/mcp" }))
      expect(Option.getOrThrow(await Effect.runPromise(store.get("srv")))).toEqual({ serverUrl: "https://example.com/mcp" })
      expect(sh(["find-generic-password", "-s", "dev.omniwidget.mcp.test", "-a", "srv#1", keychain])).toBe(44)
      expect(await Effect.runPromise(store.remove("srv"))).toBe(true)
      expect(Option.isNone(await Effect.runPromise(store.get("srv")))).toBe(true)
    } finally {
      sh(["delete-keychain", keychain])
      await rm(kdir, { recursive: true, force: true })
    }
  }, 30_000)
})
