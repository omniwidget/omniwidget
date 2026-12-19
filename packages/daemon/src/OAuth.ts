/**
 * Signing in to remote MCP servers (MCP authorization: OAuth 2.1 with PKCE).
 *
 * `widgetd login <server>` runs the authorization code flow for an HTTP
 * server in `<dataDir>/mcp.json`:
 *
 * 1. Probe the server; a `401` with `WWW-Authenticate: Bearer
 *    resource_metadata="…"` names its Protected Resource Metadata (RFC 9728),
 *    else the well-known URLs are tried.
 * 2. Discover the authorization server's metadata (RFC 8414 / OpenID
 *    Connect discovery), register a client dynamically (RFC 7591) unless
 *    `oauth.clientId` is configured or an earlier registration fits.
 * 3. Listen on `http://127.0.0.1:<port>/callback` (loopback redirect,
 *    RFC 8252), open the browser at the authorization URL (PKCE S256,
 *    `state`, `resource` indicator), wait for the redirect, check `state`
 *    (and `iss`, RFC 9207), exchange the code.
 * 4. Store client and tokens in the macOS Keychain (generic password,
 *    service `dev.omniwidget.mcp`, account = server name), never in a file.
 *
 * Discovery, registration, PKCE, the token exchange and refresh are the
 * official MCP TypeScript SDK's (`@modelcontextprotocol/client` `auth()`):
 * Effect's McpClient has no OAuth. Tokens are only sent to the server URL
 * they were issued for; a changed URL in mcp.json needs a new login.
 *
 * `McpAuth.token` gives McpServers the bearer token for each request,
 * refreshing it shortly before it expires (or after a `401`). When there is
 * no token, or the refresh fails, the source's state is `needs-login` and
 * the widget says so, like "Needs approval".
 */
import {
  auth as sdkAuth,
  extractWWWAuthenticateParams,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens
} from "@modelcontextprotocol/client"
import { Clock, Context, Deferred, Duration, Effect, Layer, Option, Ref, Schema, Semaphore } from "effect"
import { VERSION } from "@omniwidget/core"

export const KEYCHAIN_SERVICE = "dev.omniwidget.mcp"

/** What `oauth` in an mcp.json HTTP entry may say (all optional). */
export const OAuthSettings = Schema.Struct({
  /** A client registered by hand, for servers without dynamic client registration. */
  clientId: Schema.optionalKey(Schema.NonEmptyString),
  clientSecret: Schema.optionalKey(Schema.String),
  /** Scopes to ask for; default: what the server's metadata advertises. */
  scope: Schema.optionalKey(Schema.String),
  /** Loopback port for the redirect (for clients registered with a fixed redirect URI). */
  redirectPort: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })))
})
export type OAuthSettings = typeof OAuthSettings.Type

/** The part of an HTTP server entry sign-in needs. */
export interface AuthTarget {
  readonly url: string
  readonly oauth?: OAuthSettings | undefined
}

/** One server's sign-in, as stored in the Keychain (JSON). */
export const StoredAuth = Schema.Struct({
  /** The MCP server URL the tokens were issued for; they're never sent anywhere else. */
  serverUrl: Schema.String,
  redirectUrl: Schema.optionalKey(Schema.String),
  /** Client information from registration (client_id, maybe client_secret). */
  client: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  /** access_token, refresh_token, expires_in, … as the token endpoint sent them. */
  tokens: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  /** When `tokens` were saved (ms since the epoch), for `expires_in`. */
  savedAt: Schema.optionalKey(Schema.Finite)
})
export type StoredAuth = typeof StoredAuth.Type
const StoredAuthJson = Schema.fromJsonString(StoredAuth)

export class TokenStoreError extends Schema.TaggedError<TokenStoreError>()("TokenStoreError", {
  message: Schema.String
}) {}

export class OAuthFlowError extends Schema.TaggedError<OAuthFlowError>()("OAuthFlowError", {
  server: Schema.String,
  message: Schema.String
}) {}

// ── token store ─────────────────────────────────────────────────────────────

/** Where sign-ins are kept: the Keychain in production, memory in tests. */
export class TokenStore extends Context.Service<TokenStore, {
  readonly get: (server: string) => Effect.Effect<Option.Option<StoredAuth>, TokenStoreError>
  readonly set: (server: string, value: StoredAuth) => Effect.Effect<void, TokenStoreError>
  readonly remove: (server: string) => Effect.Effect<boolean, TokenStoreError>
}>()("@omniwidget/daemon/TokenStore") {
  /** A store in memory (tests, or hosts that keep tokens elsewhere). */
  static readonly memory = (): TokenStore["Service"] => {
    const map = new Map<string, StoredAuth>()
    return TokenStore.of({
      get: (server) => Effect.sync(() => Option.fromNullishOr(map.get(server))),
      set: (server, value) => Effect.sync(() => void map.set(server, value)),
      remove: (server) => Effect.sync(() => map.delete(server))
    })
  }
  static readonly layerMemory = Layer.sync(TokenStore, TokenStore.memory)
  /**
   * The macOS Keychain through `security`. `keychain` names a keychain file
   * (tests use a temporary one); by default the user's default keychain.
   */
  static readonly keychain = (options?: { readonly keychain?: string; readonly service?: string }) =>
    keychainStore(options?.service ?? KEYCHAIN_SERVICE, options?.keychain)
  static readonly layerKeychain = (options?: { readonly keychain?: string; readonly service?: string }) =>
    Layer.sync(TokenStore, () => TokenStore.keychain(options))
}

/**
 * `security` reads commands from stdin with `-i`, so secrets never appear in
 * a process's arguments. Its lines are limited to about 4 KB, so values are
 * split over several items: account `<server>` holds `{"n": parts, "d": part0}`,
 * `<server>#1` … the rest.
 */
const CHUNK = 1000
/** `security -i` reads lines of at most 4 KB. */
const MAX_LINE = 3800

const run = (args: ReadonlyArray<string>, stdin?: string) =>
  Effect.tryPromise({
    try: async () => {
      const proc = Bun.spawn(["/usr/bin/security", ...args], {
        stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
        stdout: "pipe",
        stderr: "pipe"
      })
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      return { out, err, code }
    },
    catch: (cause) => new TokenStoreError({ message: `can't run security: ${String(cause)}` })
  })

/** `"…"` for `security -i`: backslash and double quote escaped; ASCII only. */
const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`
const ascii = (json: string) => json.replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)

const Envelope = Schema.fromJsonString(Schema.Struct({ n: Schema.Int, d: Schema.String }))
const decodeEnvelope = Schema.decodeUnknownOption(Envelope)

const keychainStore = (service: string, keychain: string | undefined): TokenStore["Service"] => {
  const tail = keychain === undefined ? "" : ` ${quote(keychain)}`
  const kc = keychain === undefined ? [] : [keychain]
  const account = (server: string, i: number) => (i === 0 ? server : `${server}#${i}`)

  const find = (acct: string) =>
    run(["find-generic-password", "-s", service, "-a", acct, "-w", ...kc]).pipe(
      Effect.flatMap(({ out, err, code }) =>
        code === 0
          ? Effect.succeed(Option.some(out.replace(/\n$/, "")))
          : code === 44
          ? Effect.succeedNone
          : Effect.fail(new TokenStoreError({ message: `security find-generic-password failed (${code}): ${err.trim()}` }))
      )
    )

  const deleteFrom = (server: string, from: number) =>
    Effect.gen(function*() {
      let removed = false
      for (let i = from; i < 64; i++) {
        const { code } = yield* run(["delete-generic-password", "-s", service, "-a", account(server, i), ...kc])
        if (code !== 0) break
        removed = true
      }
      return removed
    })

  return TokenStore.of({
    get: (server) =>
      Effect.gen(function*() {
        const head = yield* find(account(server, 0))
        if (Option.isNone(head)) return Option.none()
        const envelope = decodeEnvelope(head.value)
        if (Option.isNone(envelope)) return Option.none()
        let json = envelope.value.d
        for (let i = 1; i < envelope.value.n; i++) {
          const part = yield* find(account(server, i))
          if (Option.isNone(part)) return Option.none()
          json += part.value
        }
        return Schema.decodeUnknownOption(StoredAuthJson)(json)
      }),
    set: (server, value) =>
      Effect.gen(function*() {
        const json = ascii(JSON.stringify(value))
        const parts: Array<string> = []
        for (let i = 0; i < json.length; i += CHUNK) parts.push(json.slice(i, i + CHUNK))
        if (parts.length === 0) parts.push("")
        const values = parts.map((p, i) => (i === 0 ? JSON.stringify({ n: parts.length, d: p }) : p))
        const lines = values.map((v, i) =>
          `add-generic-password -U -s ${quote(service)} -a ${quote(account(server, i))} -l ${quote(`omniwidget MCP: ${server}`)} -w ${quote(v)}${tail}`
        )
        // A longer line would be cut, and the cut-off keychain argument would send the item to the default keychain.
        if (lines.some((l) => l.length > MAX_LINE)) {
          return yield* new TokenStoreError({ message: `can't store the sign-in for "${server}": a Keychain command would be too long` })
        }
        const script = lines.map((l) => l + "\n").join("")
        const { code, err } = yield* run(["-i"], script)
        if (code !== 0 || err.trim() !== "") {
          return yield* new TokenStoreError({ message: `security add-generic-password failed (${code}): ${err.trim().slice(0, 300)}` })
        }
        yield* deleteFrom(server, parts.length)
      }),
    remove: (server) => deleteFrom(server, 0)
  })
}

// ── the SDK provider ────────────────────────────────────────────────────────

/** Mutable state one `auth()` run works on; persisted afterwards. */
interface FlowState {
  client: StoredOAuthClientInformation | undefined
  tokens: StoredOAuthTokens | undefined
  savedAt: number | undefined
  codeVerifier: string | undefined
  discovery: OAuthDiscoveryState | undefined
  authorizationUrl: URL | undefined
}

const clientMetadata = (redirectUrl: string, oauth: OAuthSettings | undefined): OAuthClientMetadata => ({
  client_name: "omniwidget",
  redirect_uris: [redirectUrl],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: oauth?.clientSecret ? "client_secret_post" : "none",
  ...(oauth?.scope ? { scope: oauth.scope } : {})
})

const makeProvider = (
  state: FlowState,
  options: {
    readonly redirectUrl: string
    readonly oauth: OAuthSettings | undefined
    readonly csrf?: string
  }
): OAuthClientProvider => ({
  get redirectUrl() {
    return options.redirectUrl
  },
  get clientMetadata() {
    return clientMetadata(options.redirectUrl, options.oauth)
  },
  ...(options.csrf !== undefined ? { state: () => options.csrf! } : {}),
  clientInformation: () =>
    options.oauth?.clientId !== undefined
      ? { client_id: options.oauth.clientId, ...(options.oauth.clientSecret ? { client_secret: options.oauth.clientSecret } : {}) }
      : state.client,
  saveClientInformation: (info) => {
    if (options.oauth?.clientId === undefined) state.client = info
  },
  tokens: () => state.tokens,
  saveTokens: (tokens) => {
    state.tokens = tokens
    state.savedAt = Date.now()
  },
  redirectToAuthorization: (url) => {
    state.authorizationUrl = url
  },
  saveCodeVerifier: (verifier) => {
    state.codeVerifier = verifier
  },
  codeVerifier: () => {
    if (state.codeVerifier === undefined) throw new Error("no PKCE code verifier for this sign-in")
    return state.codeVerifier
  },
  saveDiscoveryState: (discovery) => {
    state.discovery = discovery
  },
  discoveryState: () => state.discovery,
  invalidateCredentials: (scope) => {
    if (scope === "all" || scope === "tokens") {
      state.tokens = undefined
      state.savedAt = undefined
    }
    if (scope === "all" || scope === "client") state.client = undefined
    if (scope === "all" || scope === "verifier") state.codeVerifier = undefined
    if (scope === "all" || scope === "discovery") state.discovery = undefined
  },
  sdkLogger: { warn: () => undefined, debug: () => undefined, info: () => undefined, error: () => undefined } as never
})

const runAuth = (server: string, provider: OAuthClientProvider, options: Parameters<typeof sdkAuth>[1]) =>
  Effect.tryPromise({
    try: () => sdkAuth(provider, options),
    catch: (cause) => new OAuthFlowError({ server, message: cause instanceof Error ? cause.message : String(cause) })
  })

const toStored = (serverUrl: string, redirectUrl: string, state: FlowState): StoredAuth => ({
  serverUrl,
  redirectUrl,
  ...(state.client ? { client: state.client as Record<string, unknown> } : {}),
  ...(state.tokens ? { tokens: state.tokens as Record<string, unknown> } : {}),
  ...(state.savedAt !== undefined ? { savedAt: state.savedAt } : {})
})

/** Seconds before expiry when a token is refreshed. */
export const REFRESH_MARGIN = Duration.seconds(60)

const expiresAt = (stored: StoredAuth): number | undefined => {
  const expiresIn = stored.tokens?.expires_in
  return typeof expiresIn === "number" && stored.savedAt !== undefined ? stored.savedAt + expiresIn * 1000 : undefined
}

const accessTokenOf = (stored: StoredAuth | undefined): string | undefined => {
  const t = stored?.tokens?.access_token
  return typeof t === "string" && t !== "" ? t : undefined
}

// ── the service ─────────────────────────────────────────────────────────────

export type SignInStatus = "signed-in" | "expired" | "signed-out"

export interface LoginOptions {
  /** Opens the authorization URL; default: macOS `open`. */
  readonly openBrowser?: ((url: string) => Effect.Effect<void>) | undefined
  /** How long to wait for the browser to come back. Default 5 minutes. */
  readonly timeout?: Duration.Input | undefined
}

export class McpAuth extends Context.Service<McpAuth, {
  /**
   * The bearer token for `server` at `target.url`: refreshed when it's about
   * to expire (or always, with `forceRefresh`, after a 401). None when the
   * user hasn't signed in or the refresh failed: the source needs a login.
   */
  readonly token: (
    server: string,
    target: AuthTarget,
    options?: { readonly forceRefresh?: boolean }
  ) => Effect.Effect<Option.Option<string>, OAuthFlowError | TokenStoreError>
  /** The interactive sign-in (`widgetd login`). */
  readonly login: (server: string, target: AuthTarget, options?: LoginOptions) => Effect.Effect<void, OAuthFlowError | TokenStoreError>
  /** Forgets the sign-in; true when there was one. */
  readonly logout: (server: string) => Effect.Effect<boolean, TokenStoreError>
  readonly status: (server: string, target: AuthTarget) => Effect.Effect<SignInStatus, TokenStoreError>
}>()("@omniwidget/daemon/McpAuth") {
  static readonly make = Effect.gen(function*() {
    const store = yield* TokenStore
    /** server → what we last read or wrote (the CLI may sign in from another process, so misses re-read). */
    const cache = yield* Ref.make(new Map<string, StoredAuth>())
    const locks = new Map<string, Semaphore.Semaphore>()
    const lockOf = (server: string) => {
      let s = locks.get(server)
      if (s === undefined) {
        s = Semaphore.makeUnsafe(1)
        locks.set(server, s)
      }
      return s
    }

    const load = (server: string) =>
      store.get(server).pipe(
        Effect.tap((stored) =>
          Ref.update(cache, (m) => {
            const next = new Map(m)
            if (Option.isSome(stored)) next.set(server, stored.value)
            else next.delete(server)
            return next
          })
        ),
        Effect.map(Option.getOrUndefined)
      )

    const save = (server: string, stored: StoredAuth) =>
      store.set(server, stored).pipe(Effect.andThen(Ref.update(cache, (m) => new Map(m).set(server, stored))))

    const usable = (stored: StoredAuth | undefined, target: AuthTarget, now: number) => {
      if (stored === undefined || stored.serverUrl !== target.url) return undefined
      const token = accessTokenOf(stored)
      const exp = expiresAt(stored)
      return token !== undefined && (exp === undefined || exp - Duration.toMillis(REFRESH_MARGIN) > now) ? token : undefined
    }

    const refresh = Effect.fnUntraced(function*(server: string, target: AuthTarget, stored: StoredAuth) {
      if (typeof stored.tokens?.refresh_token !== "string" || stored.redirectUrl === undefined) return Option.none<string>()
      const state: FlowState = {
        client: stored.client as StoredOAuthClientInformation | undefined,
        tokens: stored.tokens as StoredOAuthTokens,
        savedAt: stored.savedAt,
        codeVerifier: undefined,
        discovery: undefined,
        authorizationUrl: undefined
      }
      const provider = makeProvider(state, { redirectUrl: stored.redirectUrl, oauth: target.oauth })
      const before = accessTokenOf(stored)
      const result = yield* runAuth(server, provider, { serverUrl: target.url, ...(target.oauth?.scope ? { scope: target.oauth.scope } : {}) })
      const next = toStored(target.url, stored.redirectUrl, state)
      if (result === "AUTHORIZED" && accessTokenOf(next) !== undefined && accessTokenOf(next) !== before) {
        yield* save(server, next)
        yield* Effect.logInfo(`refreshed the OAuth token for MCP server "${server}"`)
        return Option.some(accessTokenOf(next)!)
      }
      if (state.tokens === undefined) {
        // The authorization server rejected the grant (invalid_grant): the user has to sign in again.
        yield* save(server, { serverUrl: target.url, redirectUrl: stored.redirectUrl, ...(next.client ? { client: next.client } : {}) })
        yield* Effect.logWarning(`the OAuth grant for MCP server "${server}" is no longer valid; it needs a new login`)
      } else {
        // Something else went wrong (e.g. the token endpoint was down): keep the tokens and try again next time.
        yield* Effect.logWarning(`couldn't refresh the OAuth token for MCP server "${server}"; will retry`)
      }
      return Option.none<string>()
    })

    const token = (server: string, target: AuthTarget, options?: { readonly forceRefresh?: boolean }) =>
      Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        if (options?.forceRefresh !== true) {
          const cached = usable((yield* Ref.get(cache)).get(server), target, now)
          if (cached !== undefined) return Option.some(cached)
        }
        /** The token the caller used (and the server rejected, with forceRefresh). */
        const rejected = accessTokenOf((yield* Ref.get(cache)).get(server))
        return yield* lockOf(server).withPermits(1)(Effect.gen(function*() {
          const stored = yield* load(server)
          if (stored === undefined || stored.serverUrl !== target.url) return Option.none<string>()
          const fresh = usable(stored, target, yield* Clock.currentTimeMillis)
          // Another fiber (or `widgetd login` in another process) may have renewed it meanwhile.
          if (fresh !== undefined && (options?.forceRefresh !== true || fresh !== rejected)) return Option.some(fresh)
          return yield* refresh(server, target, stored)
        }))
      })

    const login = Effect.fnUntraced(function*(server: string, target: AuthTarget, options?: LoginOptions) {
      const previous = yield* load(server)
      // Probe: a 401 names the protected resource metadata (and maybe the scope).
      const challenge = yield* Effect.tryPromise({
        try: async () => {
          const response = await fetch(target.url, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 0,
              method: "initialize",
              params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "omniwidget", version: VERSION } }
            })
          })
          await response.body?.cancel()
          return response.status === 401 ? extractWWWAuthenticateParams(response) : {}
        },
        catch: (cause) => new OAuthFlowError({ server, message: `can't reach ${target.url}: ${String(cause)}` })
      })

      // Reuse the port of an earlier registration, so that client still fits; else any free port.
      const previousRedirect = previous?.serverUrl === target.url ? previous.redirectUrl : undefined
      const previousPort = previousRedirect ? Number(new URL(previousRedirect).port) : undefined
      const callback = yield* Deferred.make<URLSearchParams>()
      const listener = yield* Effect.acquireRelease(
        Effect.try({
          try: () => {
            const fetchHandler = (request: Request) => {
              const url = new URL(request.url)
              if (url.pathname !== "/callback") return new Response("Not found", { status: 404 })
              Deferred.doneUnsafe(callback, Effect.succeed(url.searchParams))
              const ok = !url.searchParams.has("error")
              return new Response(
                `<!doctype html><meta charset="utf-8"><title>omniwidget</title><body style="font:15px system-ui;margin:3em">` +
                  (ok ? `Signed in to <b>${server.replace(/</g, "&lt;")}</b>. You can close this window.` : `Sign-in failed. You can close this window.`),
                { headers: { "content-type": "text/html; charset=utf-8" } }
              )
            }
            const ports = [target.oauth?.redirectPort, previousPort, 0].filter((p): p is number => p !== undefined && !Number.isNaN(p))
            let lastError: unknown
            for (const port of ports) {
              try {
                return Bun.serve({ hostname: "127.0.0.1", port, fetch: fetchHandler })
              } catch (error) {
                lastError = error
                if (port === target.oauth?.redirectPort) throw error
              }
            }
            throw lastError
          },
          catch: (cause) => new OAuthFlowError({ server, message: `can't listen on 127.0.0.1 for the redirect: ${String(cause)}` })
        }),
        (s) => Effect.promise(() => s.stop(true))
      )
      const redirectUrl = `http://127.0.0.1:${listener.port}/callback`
      const csrf = crypto.randomUUID().replace(/-/g, "")
      const fits = previous?.serverUrl === target.url && previous.redirectUrl === redirectUrl
      const state: FlowState = {
        client: fits ? previous.client as StoredOAuthClientInformation | undefined : undefined,
        tokens: undefined,
        savedAt: undefined,
        codeVerifier: undefined,
        discovery: undefined,
        authorizationUrl: undefined
      }
      const provider = makeProvider(state, { redirectUrl, oauth: target.oauth, csrf })
      const authOptions = {
        serverUrl: target.url,
        ...(challenge.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}),
        ...((target.oauth?.scope ?? challenge.scope) ? { scope: (target.oauth?.scope ?? challenge.scope)! } : {})
      }
      const first = yield* runAuth(server, provider, authOptions)
      if (first !== "REDIRECT" || state.authorizationUrl === undefined) {
        return yield* new OAuthFlowError({ server, message: "the authorization server didn't start an authorization" })
      }
      const authorizationUrl = state.authorizationUrl.toString()
      yield* (options?.openBrowser ?? openInBrowser)(authorizationUrl)
      const params = yield* Deferred.await(callback).pipe(
        Effect.timeoutOrElse({
          duration: options?.timeout ?? Duration.minutes(5),
          orElse: () => Effect.fail(new OAuthFlowError({ server, message: "timed out waiting for the browser sign-in" }))
        })
      )
      if (params.has("error")) {
        return yield* new OAuthFlowError({
          server,
          message: `the authorization server said ${params.get("error")}${params.get("error_description") ? `: ${params.get("error_description")}` : ""}`
        })
      }
      if (params.get("state") !== csrf) {
        return yield* new OAuthFlowError({ server, message: "the redirect's state doesn't match this sign-in (possible CSRF); try again" })
      }
      const code = params.get("code")
      if (!code) return yield* new OAuthFlowError({ server, message: "the redirect carried no authorization code" })
      const iss = params.get("iss")
      const second = yield* runAuth(server, provider, { ...authOptions, authorizationCode: code, ...(iss ? { iss } : {}) })
      if (second !== "AUTHORIZED" || state.tokens === undefined) {
        return yield* new OAuthFlowError({ server, message: "the token exchange didn't return tokens" })
      }
      yield* save(server, toStored(target.url, redirectUrl, state))
    }, Effect.scoped)

    const logout = (server: string) =>
      store.remove(server).pipe(Effect.tap(() => Ref.update(cache, (m) => {
        const next = new Map(m)
        next.delete(server)
        return next
      })))

    const status = (server: string, target: AuthTarget) =>
      Effect.gen(function*() {
        const stored = yield* load(server)
        if (stored === undefined || stored.serverUrl !== target.url || accessTokenOf(stored) === undefined) return "signed-out" as const
        const exp = expiresAt(stored)
        const now = yield* Clock.currentTimeMillis
        return exp !== undefined && exp <= now && typeof stored.tokens?.refresh_token !== "string" ? "expired" as const : "signed-in" as const
      })

    return McpAuth.of({ token, login, logout, status })
  })

  static readonly layer = Layer.effect(McpAuth, McpAuth.make)
  /** The production setup: tokens in the user's Keychain. */
  static readonly layerKeychain = McpAuth.layer.pipe(Layer.provide(TokenStore.layerKeychain()))
}

const openInBrowser = (url: string) =>
  Effect.sync(() => {
    console.error(`Opening your browser to sign in. If it doesn't open, visit:\n  ${url}`)
    Bun.spawn(["/usr/bin/open", url], { stdout: "ignore", stderr: "ignore" })
  })
