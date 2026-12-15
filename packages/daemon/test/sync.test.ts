import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Logger } from "effect"
import { DataDir, Files } from "../src/index.ts"
import { handler, isLanAddress, loadOrCreateToken, pairingUrl, Sync, tokenPath } from "../src/Sync.ts"

let dir = ""
const token = "t".repeat(43)
const ir = { id: "a", title: "A", size: "small", root: { _tag: "Text", text: "hi" } }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "widgetd-sync-"))
  await mkdir(join(dir, "instances"), { recursive: true })
  await writeFile(join(dir, "instances.json"), JSON.stringify({ instances: [{ id: "a", widget: "x", size: "small" }, { id: "gone", widget: "x", size: "small" }] }))
  await writeFile(join(dir, "instances", "a.json"), JSON.stringify(ir))
  await writeFile(join(dir, "instances", "a.html"), "<html>web tile</html>")
  await writeFile(join(dir, "approvals.json"), JSON.stringify({ approvals: { secret: {} } }))
  await writeFile(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { x: { env: { TOKEN: "secret" } } } }))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const auth = { authorization: `Bearer ${token}` }
const call = (path: string, init: RequestInit = {}, remote = "127.0.0.1") =>
  handler({ dataDir: dir, token })(new Request(`http://mac.local:7787${path}`, init), remote)

test("every request needs the token", async () => {
  expect((await call("/v1/instances.json")).status).toBe(401)
  expect((await call("/v1/instances.json", { headers: { authorization: "Bearer nope" } })).status).toBe(401)
  expect((await call("/v1/instances.json", { headers: { authorization: `Bearer ${token}x` } })).status).toBe(401)
  expect((await call("/v1/instances.json", { headers: { authorization: token } })).status).toBe(401)
  expect((await call("/v1/ping")).status).toBe(401)
  const r = await call("/v1/instances.json", { headers: auth })
  expect(r.status).toBe(200)
  expect(r.headers.get("cache-control")).toBe("no-store")
  expect((await r.json()).instances[0].id).toBe("a")
})

test("serves instance IR, and the snapshot bundles them", async () => {
  expect(await (await call("/v1/instances/a.json", { headers: auth })).json()).toEqual(ir)
  expect((await call("/v1/instances/gone.json", { headers: auth })).status).toBe(404)
  const snap = await (await call("/v1/snapshot", { headers: auth })).json()
  expect(snap.protocol).toBe(1)
  expect(snap.instances.instances.map((i: { id: string }) => i.id)).toEqual(["a", "gone"])
  expect(snap.documents).toEqual({ a: ir })
  const ping = await (await call("/v1/ping", { headers: auth })).json()
  expect(ping.ok).toBe(true)
})

test("read-only, and nothing outside instances.json and instances/*.json", async () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    expect((await call("/v1/instances.json", { method, headers: auth })).status).toBe(405)
  }
  for (const path of [
    "/v1/approvals.json",
    "/v1/mcp.json",
    "/v1/sync-token",
    "/v1/instances/a.html",
    "/v1/instances/..%2Fapprovals.json",
    "/v1/instances/../mcp.json",
    "/v1/instances/.hidden.json",
    "/instances.json",
    "/"
  ]) {
    const r = await call(path, { headers: auth })
    expect([r.status, path]).toEqual([404, path])
  }
})

test("refuses clients outside the local network", async () => {
  expect((await call("/v1/ping", { headers: auth }, "8.8.8.8")).status).toBe(403)
  expect((await call("/v1/ping", { headers: auth }, "2001:4860::8888")).status).toBe(403)
  expect((await call("/v1/ping", { headers: auth }, "192.168.1.20")).status).toBe(200)
  expect((await handler({ dataDir: dir, token, lanOnly: false })(new Request("http://x/v1/ping", { headers: auth }), "8.8.8.8")).status).toBe(200)
})

test("isLanAddress", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10", "169.254.3.4", "100.100.1.1", "::1", "fe80::1%en0", "fd12:3456::1", "::ffff:192.168.1.2"]) {
    expect([a, isLanAddress(a)]).toEqual([a, true])
  }
  for (const a of ["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "2001:db8::1", "::ffff:8.8.8.8", "", "localhost"]) {
    expect([a, isLanAddress(a)]).toEqual([a, false])
  }
})

test("the token is created once, private, and rotates on reset", async () => {
  const run = <A, E>(e: Effect.Effect<A, E, Files>) => Effect.runPromise(e.pipe(Effect.provide(Files.layer)))
  const files = await run(Effect.service(Files))
  const t1 = await run(loadOrCreateToken(files, dir))
  expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect((await stat(tokenPath(dir))).mode & 0o777).toBe(0o600)
  expect(await run(loadOrCreateToken(files, dir))).toBe(t1)
  const t2 = await run(loadOrCreateToken(files, dir, true))
  expect(t2).not.toBe(t1)
})

test("pairing url", () => {
  const u = new URL(pairingUrl("192.168.1.5", 7787, token, "mac"))
  expect(u.protocol).toBe("omniwidget:")
  expect(u.host).toBe("pair")
  expect(Object.fromEntries(u.searchParams)).toEqual({ host: "192.168.1.5", port: "7787", token, name: "mac" })
})

test("the server binds where it's told (loopback here), with a real socket", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const sync = yield* Sync
    expect(sync.host).toBe("127.0.0.1")
    const base = `http://127.0.0.1:${sync.port}`
    const denied = yield* Effect.promise(() => fetch(`${base}/v1/snapshot`))
    expect(denied.status).toBe(401)
    const ok = yield* Effect.promise(() => fetch(`${base}/v1/snapshot`, { headers: { authorization: `Bearer ${sync.token}` } }))
    expect(ok.status).toBe(200)
    expect((yield* Effect.promise(() => ok.json())).documents.a).toEqual(ir)
  }).pipe(
    Effect.provide(Sync.layerWith({ host: "127.0.0.1", port: 0, bonjour: false }).pipe(
      Layer.provide(Layer.mergeAll(Files.layer, DataDir.layerWith(dir), Logger.layer([])))
    ))
  ))
})
