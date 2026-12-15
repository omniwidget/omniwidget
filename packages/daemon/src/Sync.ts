/**
 * Sync: an opt-in, read-only HTTP endpoint that lets Omniwidget for iOS show
 * the widgets widgetd builds on this Mac.
 *
 *   widgetd sync                 run widgetd with the sync endpoint, print the pairing code
 *   widgetd sync pair            print the pairing code (QR + text) and exit
 *   widgetd sync reset-token     new token: every paired phone must pair again
 *   OMNIWIDGET_SYNC=1 widgetd    same as `widgetd sync`
 *
 * It serves exactly two things from the data dir, as they are on disk:
 * `instances.json` and the encoded IR in `instances/<id>.json` (also bundled
 * as one `/v1/snapshot`). Nothing else — no approvals, no MCP config, no saved
 * widget sources — and no way to write.
 *
 * Every request needs `Authorization: Bearer <token>`. The token is 256 random
 * bits in `<dataDir>/sync-token` (mode 0600), shown on the Mac as a QR code
 * / `omniwidget://pair?…` link and stored in the phone's Keychain. Requests
 * from addresses that aren't loopback or private/link-local LAN ranges are
 * refused before the token is looked at. The server is advertised over
 * Bonjour as `_omniwidget._tcp` (with macOS's `dns-sd`; the TXT record never
 * carries the token).
 *
 * Environment: OMNIWIDGET_SYNC_HOST (bind address, default 0.0.0.0),
 * OMNIWIDGET_SYNC_PORT (default 7787), OMNIWIDGET_SYNC_BONJOUR=0 to not advertise.
 */
import { chmod } from "node:fs/promises"
import { hostname, networkInterfaces } from "node:os"
import { join } from "node:path"
import { Config, Context, Effect, Layer, Option, Schema } from "effect"
import { DataDir, paths } from "./Daemon.ts"
import { FileError, Files } from "./Files.ts"
import { InstanceId } from "./Instances.ts"

export const DEFAULT_PORT = 7787
export const SERVICE_TYPE = "_omniwidget._tcp"
export const PROTOCOL_VERSION = 1

export const tokenPath = (dataDir: string) => join(dataDir, "sync-token")

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,}$/

/** 32 random bytes, base64url. */
export const newToken = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")

/** The token in `<dataDir>/sync-token`, created (mode 0600) when missing or malformed. */
export const loadOrCreateToken = Effect.fnUntraced(function*(files: Files["Service"], dataDir: string, reset = false) {
  const file = tokenPath(dataDir)
  const existing = reset ? Option.none() : (yield* files.read(file)).pipe(Option.map((s) => s.trim()))
  if (Option.isSome(existing) && TOKEN_PATTERN.test(existing.value)) return existing.value
  const token = newToken()
  yield* files.writeAtomic(file, `${token}\n`)
  yield* Effect.tryPromise({
    try: () => chmod(file, 0o600),
    catch: (cause) => new FileError({ path: file, op: "chmod", cause })
  })
  return token
})

// ── who may connect ─────────────────────────────────────────────────────────

const ipv4 = (address: string): ReadonlyArray<number> | undefined => {
  const parts = address.split(".")
  if (parts.length !== 4) return undefined
  const n = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  return n.every((x) => x >= 0 && x <= 255) ? n : undefined
}

/**
 * Loopback, private (RFC 1918), shared/CGNAT (100.64/10, e.g. Tailscale) and
 * link-local IPv4; loopback, link-local and unique-local IPv6.
 */
export const isLanAddress = (address: string): boolean => {
  const a = address.toLowerCase().replace(/%.*$/, "")
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  const v4 = ipv4(mapped ? mapped[1]! : a)
  if (v4) {
    const [x, y] = v4 as [number, number, number, number]
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) ||
      (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127)
  }
  if (!a.includes(":")) return false
  return a === "::1" || /^fe[89ab][0-9a-f]:/.test(a) || /^f[cd][0-9a-f]{2}:/.test(a)
}

/** Constant-time comparison of the presented token. */
const tokenMatches = (presented: string, token: string): boolean => {
  const a = new TextEncoder().encode(presented)
  const b = new TextEncoder().encode(token)
  let diff = a.length ^ b.length
  for (let i = 0; i < b.length; i++) diff |= (a[i % Math.max(1, a.length)] ?? 0) ^ b[i]!
  return diff === 0
}

// ── the handler ─────────────────────────────────────────────────────────────

export interface HandlerOptions {
  readonly dataDir: string
  readonly token: string
  /** Refuse clients outside loopback / private LAN ranges (default true). */
  readonly lanOnly?: boolean
}

const isInstanceId = Schema.is(InstanceId)

const json = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  })

const error = (status: number, message: string, extra: Record<string, string> = {}) => {
  const r = json({ error: message }, status)
  for (const [k, v] of Object.entries(extra)) r.headers.set(k, v)
  return r
}

const readText = async (path: string): Promise<string | undefined> => {
  const f = Bun.file(path)
  return (await f.exists()) ? await f.text() : undefined
}

/** Instance ids listed in an instances.json body (invalid entries skipped). */
const instanceIds = (text: string | undefined): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(text ?? "{}")
    const list = (parsed as { instances?: unknown }).instances
    if (!Array.isArray(list)) return []
    return [...new Set(list.flatMap((i) => (i && typeof i.id === "string" && isInstanceId(i.id) ? [i.id as string] : [])))]
  } catch {
    return []
  }
}

/**
 * The request handler, separate from the server so tests (and other hosts)
 * can call it directly. `remote` is the client's address.
 */
export const handler = (options: HandlerOptions) => async (req: Request, remote: string | undefined): Promise<Response> => {
  if (options.lanOnly !== false && (remote === undefined || !isLanAddress(remote))) {
    return error(403, "sync is only served to the local network")
  }
  const auth = req.headers.get("authorization") ?? ""
  const presented = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? ""
  if (!tokenMatches(presented, options.token)) {
    return error(401, "missing or wrong pairing token", { "www-authenticate": 'Bearer realm="omniwidget"' })
  }
  if (req.method !== "GET" && req.method !== "HEAD") return error(405, "read-only", { allow: "GET, HEAD" })
  const p = paths(options.dataDir)
  const path = new URL(req.url).pathname
  if (path === "/v1/ping") {
    return json({ ok: true, protocol: PROTOCOL_VERSION, name: machineName() })
  }
  if (path === "/v1/instances.json") {
    return json((await readText(p.instancesFile)) ?? `{"instances":[]}`)
  }
  const one = /^\/v1\/instances\/([^/]+)\.json$/.exec(path)
  if (one) {
    const id = one[1]!
    if (!isInstanceId(id)) return error(404, "not found")
    const text = await readText(p.json(id))
    return text === undefined ? error(404, "not found") : json(text)
  }
  if (path === "/v1/snapshot") {
    const instancesText = await readText(p.instancesFile)
    const documents: Record<string, unknown> = {}
    for (const id of instanceIds(instancesText)) {
      const text = await readText(p.json(id))
      if (text === undefined) continue
      try {
        documents[id] = JSON.parse(text)
      } catch {
        // widgetd writes atomically; a bad file is skipped, not served half
      }
    }
    let instances: unknown = { instances: [] }
    try {
      instances = JSON.parse(instancesText ?? `{"instances":[]}`)
    } catch {
      // keep empty
    }
    return json({ protocol: PROTOCOL_VERSION, generatedAt: new Date().toISOString(), instances, documents })
  }
  return error(404, "not found")
}

// ── the server ──────────────────────────────────────────────────────────────

export interface ServerOptions {
  readonly host: string
  readonly port: number
  /** Advertise `_omniwidget._tcp` with dns-sd (macOS). */
  readonly bonjour: boolean
  readonly lanOnly?: boolean
}

export interface Running {
  readonly host: string
  readonly port: number
  readonly token: string
}

export class Sync extends Context.Service<Sync, Running>()("@omniwidget/daemon/Sync") {
  /** The endpoint, on a scope: closed (and no longer advertised) when the scope ends. */
  static readonly layerWith = (options: ServerOptions) =>
    Layer.effect(
      Sync,
      Effect.gen(function*() {
        const dataDir = yield* DataDir
        const files = yield* Files
        const token = yield* loadOrCreateToken(files, dataDir)
        const handle = handler({ dataDir, token, lanOnly: options.lanOnly ?? true })
        const server = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              hostname: options.host,
              port: options.port,
              fetch: (req, srv) => handle(req, srv.requestIP(req)?.address)
            })
          ),
          (s) => Effect.promise(() => s.stop(true))
        )
        const port = server.port ?? options.port
        if (options.bonjour) yield* advertise(port)
        yield* Effect.logInfo(`widgetd: sync endpoint on http://${options.host}:${port}/v1 (read-only, token required)`)
        return Sync.of({ host: options.host, port, token })
      })
    )

  /** From OMNIWIDGET_SYNC_HOST / _PORT / _BONJOUR. */
  static readonly layer = Layer.unwrap(Effect.gen(function*() {
    const host = yield* Config.String("OMNIWIDGET_SYNC_HOST").pipe(Config.withDefault("0.0.0.0"))
    const port = yield* Config.Int("OMNIWIDGET_SYNC_PORT").pipe(Config.withDefault(DEFAULT_PORT))
    const bonjour = yield* Config.String("OMNIWIDGET_SYNC_BONJOUR").pipe(Config.withDefault("1"))
    return Sync.layerWith({ host, port, bonjour: bonjour !== "0" })
  }))
}

/** `dns-sd -R` for as long as the scope lives; skipped quietly where dns-sd doesn't exist. */
const advertise = (port: number) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      try {
        return Bun.spawn(
          ["dns-sd", "-R", `omniwidget on ${machineName()}`, SERVICE_TYPE, "local", String(port), `v=${PROTOCOL_VERSION}`, "path=/v1"],
          { stdout: "ignore", stderr: "ignore" }
        )
      } catch {
        return undefined
      }
    }),
    (proc) => Effect.sync(() => proc?.kill())
  )

// ── pairing ─────────────────────────────────────────────────────────────────

/** A name to show on the phone: macOS's LocalHostName, else the host name. */
let cachedName: string | undefined
export const machineName = (): string => (cachedName ??= lookupName())
const lookupName = (): string => {
  if (process.platform === "darwin") {
    try {
      const out = Bun.spawnSync(["scutil", "--get", "LocalHostName"], { stderr: "ignore" }).stdout.toString().trim()
      if (out !== "") return out
    } catch {
      // fall through
    }
  }
  return hostname().replace(/\.local$/, "")
}

/** This Mac's LAN IPv4 addresses (the phone connects to one of them). */
export const lanAddresses = (): ReadonlyArray<string> =>
  Object.values(networkInterfaces()).flatMap((list) =>
    (list ?? []).flatMap((i) => (i.family === "IPv4" && !i.internal && isLanAddress(i.address) ? [i.address] : []))
  )

/** What the phone scans: `omniwidget://pair?host=…&port=…&token=…&name=…`. */
export const pairingUrl = (host: string, port: number, token: string, name = machineName()) => {
  const q = new URLSearchParams({ host, port: String(port), token, name })
  return `omniwidget://pair?${q.toString()}`
}

/** The pairing code as text and a terminal QR code. */
export const pairingText = async (port: number, token: string): Promise<string> => {
  const [host = "127.0.0.1", ...others] = lanAddresses()
  const url = pairingUrl(host, port, token)
  const { renderUnicodeCompact } = await import("uqr")
  return [
    "Pair Omniwidget for iOS: scan with the iPhone camera (or open the link on the phone).",
    "",
    renderUnicodeCompact(url, { border: 2 }),
    "",
    `  ${url}`,
    "",
    `  host ${host}${others.length > 0 ? ` (also ${others.join(", ")})` : ""}  port ${port}`,
    `  token ${token}`,
    "",
    "The token gives read access to your widgets' contents on this network.",
    "Rotate it with: widgetd sync reset-token"
  ].join("\n")
}

/** `OMNIWIDGET_SYNC=1` turns the endpoint on for a plain `widgetd`. */
export const enabledByEnv = (): boolean => /^(1|true|yes|on)$/i.test(process.env.OMNIWIDGET_SYNC ?? "")

/** `widgetd sync pair` / `widgetd sync reset-token`: print and exit. Returns false for other subcommands. */
export const cli = (sub: string | undefined): Effect.Effect<boolean, FileError, Files | DataDir> =>
  Effect.gen(function*() {
    if (sub !== "pair" && sub !== "reset-token") return false
    const files = yield* Files
    const dataDir = yield* DataDir
    const token = yield* loadOrCreateToken(files, dataDir, sub === "reset-token")
    const port = Number(process.env.OMNIWIDGET_SYNC_PORT) || DEFAULT_PORT
    if (sub === "reset-token") console.log("New sync token. Paired phones must pair again.\n")
    console.log(yield* Effect.promise(() => pairingText(port, token)))
    return true
  })

/** Prints the pairing code once the endpoint is up. */
const announce = Layer.effectDiscard(Effect.gen(function*() {
  const sync = yield* Sync
  const text = yield* Effect.promise(() => pairingText(sync.port, sync.token))
  console.log(`\n${text}\n`)
}))

/** The sync endpoint (from the environment) running next to `daemon`. */
export const withSync = <E, R>(daemon: Layer.Layer<never, E, R>) =>
  Layer.merge(
    daemon,
    announce.pipe(Layer.provide(Sync.layer), Layer.provide(Layer.merge(Files.layer, DataDir.layer)))
  )
