/**
 * A fake OAuth 2.1 authorization server and an MCP server it protects, on
 * one loopback origin, for the sign-in tests. Nothing here talks to the
 * network beyond 127.0.0.1.
 *
 *   /.well-known/oauth-protected-resource/mcp   RFC 9728 metadata
 *   /.well-known/oauth-authorization-server     RFC 8414 metadata
 *   POST /register                              RFC 7591 dynamic client registration
 *   GET  /authorize                             auto-approves; checks PKCE S256, redirect_uri, resource
 *   POST /token                                 authorization_code (PKCE) and refresh_token (rotating)
 *   POST /mcp                                   Streamable HTTP MCP (JSON responses), Bearer required
 */
import { createHash, randomUUID } from "node:crypto"

export interface FakeOAuthOptions {
  /** Seconds the access tokens say they live (`expires_in`). Default 3600. */
  readonly ttl?: number
  /** Advertise dynamic client registration. Default true. */
  readonly registration?: boolean
}

const b64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

export const startFakeOAuth = (options: FakeOAuthOptions = {}) => {
  const clients = new Map<string, { redirect_uris: Array<string> }>()
  const codes = new Map<string, { clientId: string; challenge: string; redirectUri: string; resource: string | null; scope: string | null }>()
  const access = new Set<string>()
  const refresh = new Set<string>()
  const stats = {
    registrations: 0,
    authorizations: [] as Array<Record<string, string>>,
    codeGrants: 0,
    refreshGrants: 0,
    /** Authorization header of every /mcp request. */
    mcpAuth: [] as Array<string | null>,
    toolCalls: 0
  }
  let ttl = options.ttl ?? 3600

  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

  const issue = (scope: string | null) => {
    const accessToken = `at-${randomUUID()}`
    const refreshToken = `rt-${randomUUID()}`
    access.add(accessToken)
    refresh.add(refreshToken)
    return json({ access_token: accessToken, token_type: "Bearer", expires_in: ttl, refresh_token: refreshToken, ...(scope ? { scope } : {}) })
  }

  const server: Bun.Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request): Promise<Response> => {
      const url = new URL(request.url)
      const base = `http://127.0.0.1:${server.port}`
      const resource = `${base}/mcp`
      const prm = `${base}/.well-known/oauth-protected-resource/mcp`
      switch (url.pathname) {
        case "/.well-known/oauth-protected-resource/mcp":
        case "/.well-known/oauth-protected-resource":
          return json({ resource, authorization_servers: [base], scopes_supported: ["widgets.read"], bearer_methods_supported: ["header"] })
        case "/.well-known/oauth-authorization-server":
          return json({
            issuer: base,
            authorization_endpoint: `${base}/authorize`,
            token_endpoint: `${base}/token`,
            ...(options.registration === false ? {} : { registration_endpoint: `${base}/register` }),
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            scopes_supported: ["widgets.read"],
            authorization_response_iss_parameter_supported: true
          })
        case "/register": {
          const body = await request.json() as { redirect_uris: Array<string> }
          stats.registrations++
          const clientId = `client-${randomUUID()}`
          clients.set(clientId, { redirect_uris: body.redirect_uris })
          return json({ ...body, client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000) }, 201)
        }
        case "/authorize": {
          const q = Object.fromEntries(url.searchParams)
          stats.authorizations.push(q)
          const client = clients.get(q.client_id ?? "")
          if (q.response_type !== "code" || !client || !client.redirect_uris.includes(q.redirect_uri ?? "")) {
            return new Response("bad authorization request", { status: 400 })
          }
          if (q.code_challenge_method !== "S256" || !q.code_challenge) return new Response("PKCE S256 required", { status: 400 })
          const code = `code-${randomUUID()}`
          codes.set(code, { clientId: q.client_id!, challenge: q.code_challenge, redirectUri: q.redirect_uri!, resource: q.resource ?? null, scope: q.scope ?? null })
          const to = new URL(q.redirect_uri!)
          to.searchParams.set("code", code)
          if (q.state) to.searchParams.set("state", q.state)
          to.searchParams.set("iss", base)
          return new Response(null, { status: 302, headers: { location: to.toString() } })
        }
        case "/token": {
          const form = new URLSearchParams(await request.text())
          if (form.get("grant_type") === "authorization_code") {
            const grant = codes.get(form.get("code") ?? "")
            codes.delete(form.get("code") ?? "")
            const verifier = form.get("code_verifier") ?? ""
            if (
              !grant || grant.clientId !== form.get("client_id") || grant.redirectUri !== form.get("redirect_uri") ||
              b64url(createHash("sha256").update(verifier).digest()) !== grant.challenge
            ) return json({ error: "invalid_grant" }, 400)
            stats.codeGrants++
            return issue(grant.scope)
          }
          if (form.get("grant_type") === "refresh_token") {
            const token = form.get("refresh_token") ?? ""
            if (!refresh.has(token)) return json({ error: "invalid_grant", error_description: "refresh token revoked" }, 400)
            refresh.delete(token)
            stats.refreshGrants++
            return issue(form.get("scope"))
          }
          return json({ error: "unsupported_grant_type" }, 400)
        }
        case "/mcp": {
          if (request.method !== "POST") return new Response(null, { status: 405 })
          const header = request.headers.get("authorization")
          stats.mcpAuth.push(header)
          const token = header?.replace(/^Bearer /, "")
          if (!token || !access.has(token)) {
            return json({ error: "invalid_token" }, 401, {
              "www-authenticate": `Bearer resource_metadata="${prm}", scope="widgets.read"`
            })
          }
          const msg = await request.json() as { id?: number; method: string; params?: any }
          if (msg.id === undefined) return new Response(null, { status: 202 })
          switch (msg.method) {
            case "initialize":
              return json({
                jsonrpc: "2.0",
                id: msg.id,
                result: { protocolVersion: msg.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake-cloud", version: "1.0.0" } }
              })
            case "tools/list":
              return json({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "whoami", inputSchema: { type: "object" } }] } })
            case "tools/call":
              stats.toolCalls++
              return json({
                jsonrpc: "2.0",
                id: msg.id,
                result: { content: [{ type: "text", text: "ada" }], structuredContent: { user: "ada", calls: stats.toolCalls } }
              })
            default:
              return json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unknown method ${msg.method}` } })
          }
        }
        default:
          return new Response("Not found", { status: 404 })
      }
    }
  })

  return {
    url: `http://127.0.0.1:${server.port}`,
    mcpUrl: `http://127.0.0.1:${server.port}/mcp`,
    stats,
    /** Every access token stops working (as if expired server-side). */
    expireAccessTokens: () => access.clear(),
    /** Every refresh token stops working (the user revoked the grant). */
    revokeRefreshTokens: () => refresh.clear(),
    setTtl: (seconds: number) => {
      ttl = seconds
    },
    stop: () => server.stop(true)
  }
}

/** Plays the browser: follows the authorization URL's redirect to the loopback callback. */
export const fakeBrowser = async (authorizationUrl: string) => {
  const res = await fetch(authorizationUrl, { redirect: "manual" })
  const location = res.headers.get("location")
  if (res.status !== 302 || !location) throw new Error(`authorize failed: ${res.status} ${await res.text()}`)
  const back = await fetch(location)
  await back.text()
}
