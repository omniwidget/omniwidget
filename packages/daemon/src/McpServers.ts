/**
 * The MCP data provider: widgetd as an MCP client to the servers the user
 * lists in `<dataDir>/mcp.json`, in Claude Desktop's `mcpServers` shape:
 *
 *   { "mcpServers": {
 *       "calendar": { "command": "npx", "args": ["-y", "some-calendar-mcp"], "env": { "TOKEN": "…" } },
 *       "remote":   { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } } } }
 *
 * Built on Effect's own MCP client (`effect/ai/McpClient`): stdio servers are
 * spawned with the platform's ChildProcessSpawner, HTTP servers use the
 * Streamable HTTP transport over HttpClient. Connections are shared per
 * server and closed after two idle minutes (an `RcMap`); a changed entry in
 * mcp.json gets a fresh connection. The client offers the newest protocol
 * first and falls back to older ones when a server doesn't support it.
 *
 * Tool results become JSON: `structuredContent` if the server sent it, else
 * the text content parsed as JSON, else the text itself. `isError` results fail.
 *
 * HTTP servers that require OAuth (MCP authorization) are signed in to with
 * `widgetd login <server>` (OAuth.ts); every request then carries the
 * stored bearer token, refreshed before it expires and after a `401`. A
 * server that answers `401` without a usable token fails with
 * `Declarative.NeedsLogin`, so the widget shows "Needs login". An entry with
 * its own `Authorization` header is left alone.
 */
import { join } from "node:path"
import { Context, Data, Duration, Effect, Exit, Layer, Option, RcMap, Schema, Scope } from "effect"
import { McpClient, McpClientError, McpProtocol } from "effect/ai"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import { Adapters, Declarative, VERSION } from "@omniwidget/core"
import { Files } from "./Files.ts"
import { McpAuth, OAuthSettings, TokenStore } from "./OAuth.ts"

export const StdioServer = Schema.Struct({
  command: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  cwd: Schema.optionalKey(Schema.String)
})
export const HttpServer = Schema.Struct({
  url: Schema.String.check(Schema.isPattern(/^https?:\/\//i)),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** OAuth settings for servers that need them (all optional; `widgetd login <name>` signs in). */
  oauth: Schema.optionalKey(OAuthSettings)
})
export type HttpServer = typeof HttpServer.Type
export const ServerConfig = Schema.Union([StdioServer, HttpServer])
export type ServerConfig = typeof ServerConfig.Type

export const McpConfig = Schema.Struct({ mcpServers: Schema.Record(Schema.String, ServerConfig) })
export const McpConfigJson = Schema.fromJsonString(McpConfig)

export const mcpConfigPath = (dataDir: string) => join(dataDir, "mcp.json")

/** Newest first; older servers answer `initialize` with an older version. */
const PROTOCOLS = [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26] as const

const CLIENT = { name: "omniwidget", version: VERSION, timeout: Duration.seconds(30) }

/** Tool result → JSON (structuredContent, else text parsed as JSON, else the text). */
export const resultToJson = (result: {
  readonly content: ReadonlyArray<unknown>
  readonly structuredContent?: unknown
}): unknown => {
  if (result.structuredContent !== undefined && result.structuredContent !== null) return result.structuredContent
  const text = result.content
    .flatMap((c) => (c !== null && typeof c === "object" && "type" in c && c.type === "text" && "text" in c && typeof c.text === "string" ? [c.text] : []))
    .join("\n")
  return Declarative.jsonOrText(text)
}

type Needs = Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient

/** A bearer token for each request, if there is one. */
type TokenFor = Effect.Effect<Option.Option<string>>

const hasOwnAuthorization = (config: HttpServer) =>
  Object.keys(config.headers ?? {}).some((h) => h.toLowerCase() === "authorization")

const transportFor = (
  config: ServerConfig,
  protocol: (typeof PROTOCOLS)[number],
  token: TokenFor
): Effect.Effect<McpClient.Transport, McpClientError.McpClientError, Needs> =>
  "command" in config
    ? McpClient.stdio({
      protocol,
      command: ChildProcess.make(config.command, [...(config.args ?? [])], {
        ...(config.env ? { env: config.env } : {}),
        extendEnv: true,
        ...(config.cwd ? { cwd: config.cwd } : {})
      })
    })
    : Effect.flatMap(HttpClient.HttpClient, (client: HttpClient.HttpClient) =>
      McpClient.http({ protocol, url: config.url, ...(config.headers ? { headers: config.headers } : {}) }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          hasOwnAuthorization(config)
            ? client
            : HttpClient.mapRequestEffect(client, (request) =>
              Effect.map(token, Option.match({
                onNone: () => request,
                onSome: (t) => HttpClientRequest.bearerToken(request, t)
              })))
        )
      ))

/** A 401 from an HTTP server. */
export const isUnauthorized = (e: unknown): boolean =>
  e instanceof McpClientError.McpClientError && e.reason._tag === "HttpError" && e.reason.status === 401

class Unauthorized extends Data.TaggedError("Unauthorized")<{ readonly message: string }> {}

/** Connects with the newest protocol the server accepts. Each failed attempt's process is cleaned up. */
const connect = (config: ServerConfig, token: TokenFor): Effect.Effect<McpClient.McpClient, unknown, Needs> =>
  Effect.gen(function*() {
    const scope = yield* Scope.Scope
    let last: unknown = "no protocol version worked"
    for (const protocol of PROTOCOLS) {
      const attempt = yield* Scope.fork(scope)
      const exit = yield* transportFor(config, protocol, token).pipe(
        Effect.flatMap((transport) => McpClient.make(CLIENT).pipe(Effect.provideService(McpClient.Transport, transport))),
        Scope.provide(attempt),
        Effect.exit
      )
      if (Exit.isSuccess(exit)) return exit.value
      yield* Scope.close(attempt, exit)
      const error = Exit.findErrorOption(exit)
      last = Option.isSome(error) ? error.value : exit.cause
      if (!(Option.isSome(error) && error.value.reason._tag === "UnsupportedError")) break
    }
    return yield* Effect.fail(last)
  })

export class McpServers extends Context.Service<McpServers, {
  /** Calls `tool` on the configured server `server`; the result as JSON. */
  readonly call: Declarative.McpCaller
  /** Server names in mcp.json (empty when it's missing). */
  readonly names: Effect.Effect<ReadonlyArray<string>>
  /** The entries of mcp.json (empty when it's missing or invalid). */
  readonly servers: Effect.Effect<Readonly<Record<string, ServerConfig>>>
  /** Sign-ins for OAuth servers. */
  readonly auth: McpAuth["Service"]
}>()("@omniwidget/daemon/McpServers") {
  static readonly layerAt = (dataDir: string) =>
    Layer.effect(
      McpServers,
      Effect.gen(function*() {
        const files = yield* Files
        const auth = yield* Effect.serviceOption(McpAuth).pipe(
          Effect.flatMap(Option.match({ onSome: Effect.succeed, onNone: () => McpAuth.make.pipe(Effect.provideService(TokenStore, TokenStore.keychain())) }))
        )
        const path = mcpConfigPath(dataDir)
        const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient>()

        const readConfig = files.read(path).pipe(
          Effect.mapError((e) => `can't read ${path}: ${String(e.cause)}`),
          Effect.flatMap(Option.match({
            onNone: () => Effect.fail(`no ${path}; add the server there (Claude Desktop's mcpServers format)`),
            onSome: (text) =>
              Schema.decodeUnknownEffect(McpConfigJson)(text).pipe(Effect.mapError((e) => `invalid ${path}: ${e.message}`))
          }))
        )

        /** Bearer tokens for OAuth servers; a failure to get one just means "no token" (the server's 401 says the rest). */
        const tokenFor = (server: string, config: ServerConfig): TokenFor =>
          "command" in config || hasOwnAuthorization(config)
            ? Effect.succeedNone
            : auth.token(server, config).pipe(
              Effect.tapError((e) => Effect.logWarning(`no OAuth token for MCP server "${server}": ${e.message}`)),
              Effect.orElseSucceed(() => Option.none<string>())
            )

        /** Keyed by name + config, so an edited entry reconnects. */
        const connections = yield* RcMap.make({
          lookup: (key: string) => {
            const [server, config] = JSON.parse(key) as [string, ServerConfig]
            return connect(config, tokenFor(server, config)).pipe(Effect.provideContext(services))
          },
          idleTimeToLive: Duration.minutes(2)
        })

        const unauthorizedOr = (message: string) => (e: unknown) =>
          isUnauthorized(e) ? new Unauthorized({ message: messageOf(e) }) : `${message}: ${messageOf(e)}`

        const attempt = (server: string, config: ServerConfig, tool: string, args: Readonly<Record<string, unknown>>, timeout: Duration.Duration) =>
          Effect.gen(function*() {
            const key = JSON.stringify([server, config])
            const client = yield* RcMap.get(connections, key).pipe(
              Effect.tapError(() => RcMap.invalidate(connections, key)),
              Effect.mapError(unauthorizedOr(`can't connect to "${server}"`))
            )
            const tools = yield* client.listTools().pipe(
              Effect.tapError(() => RcMap.invalidate(connections, key)),
              Effect.mapError(unauthorizedOr("listing tools failed"))
            )
            const found = tools.find((t) => t.name === tool)
            if (found === undefined) {
              return yield* Effect.fail(`"${server}" has no tool "${tool}" (it has: ${tools.map((t) => t.name).join(", ")})`)
            }
            const result = yield* client.callTool({ tool: found, arguments: { ...args } }, { timeout }).pipe(
              Effect.tapError(() => RcMap.invalidate(connections, key)),
              Effect.mapError(unauthorizedOr(`${tool} failed`))
            )
            if (result.isError === true) return yield* Effect.fail(`${tool} returned an error: ${String(resultToJson(result)).slice(0, 300)}`)
            return resultToJson(result)
          }).pipe(Effect.scoped)

        const needsLogin = (server: string, detail: string) =>
          new Adapters.AdapterError({
            adapter: `mcp:${server}`,
            message: `"${server}" needs you to sign in: run widgetd login ${server}`,
            cause: new Declarative.NeedsLogin({ server, message: detail })
          })

        const call: Declarative.McpCaller = ({ server, tool, args, timeout }) =>
          Effect.gen(function*() {
            const config = (yield* readConfig).mcpServers[server]
            if (config === undefined) return yield* Effect.fail(`no server "${server}" in ${path}`)
            return yield* attempt(server, config, tool, args, timeout).pipe(
              Effect.catchTag("Unauthorized", (e) => {
                if ("command" in config || hasOwnAuthorization(config)) return Effect.fail(`"${server}" refused the request: ${e.message}`)
                // Rejected: refresh (or pick up a new login) once and retry, else the user has to sign in.
                return auth.token(server, config, { forceRefresh: true }).pipe(
                  Effect.orElseSucceed(() => Option.none<string>()),
                  Effect.flatMap(Option.match({
                    onNone: () => Effect.fail(needsLogin(server, `the server answered 401 (${e.message})`)),
                    onSome: () =>
                      attempt(server, config, tool, args, timeout).pipe(
                        Effect.catchTag("Unauthorized", (again) => Effect.fail(needsLogin(server, `still 401 after a refresh (${again.message})`)))
                      )
                  }))
                )
              })
            )
          }).pipe(
            Effect.mapError((e) => typeof e === "string" ? new Adapters.AdapterError({ adapter: `mcp:${server}`, message: e }) : e)
          )

        const names = readConfig.pipe(
          Effect.map((c) => Object.keys(c.mcpServers)),
          Effect.orElseSucceed(() => [])
        )
        return McpServers.of({ call, names, servers: readConfig.pipe(Effect.map((c) => c.mcpServers), Effect.orElseSucceed(() => ({}))), auth })
      })
    )
}

const messageOf = (e: unknown): string =>
  e !== null && typeof e === "object" && "message" in e && typeof e.message === "string" ? e.message : String(e)
