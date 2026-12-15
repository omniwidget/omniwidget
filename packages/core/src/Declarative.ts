/**
 * Declarative widgets: one HTML document that says where its data comes from
 * (`<ow-data>`) and how to show it (the template syntax in Template.ts). No
 * TypeScript: this is what agents write in chat, and what hosts run live.
 *
 *   <ow-widget title="Berlin" refresh="900">
 *     <ow-data name="wx" source="http" select="current" sample='{"temperature_2m":21}'
 *              url="https://api.open-meteo.com/v1/forecast?latitude=52.5&longitude=13.4&current=temperature_2m"></ow-data>
 *     <span data-style="display">{{wx.temperature_2m | number:0}}°</span>
 *   </ow-widget>
 *
 * Sources: `http` (GET, allowed), `shell` (`/bin/sh -c`, needs approval) and
 * `mcp` (a tool on a server the user configured, needs approval). What
 * "approved" means is the host's business: `Runtime.isApproved` decides, and
 * an unapproved source never runs; the widget shows a "Needs approval" state.
 */
import { Clock, Duration, Effect, Schema, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type ChildNode, isTag } from "domhandler"
import { parseDocument } from "htmlparser2"
import { AdapterError } from "./Adapters.ts"
import { parse } from "./HtmlDialect.ts"
import { Size, type Widget } from "./Ir.ts"
import type { Services } from "./Platform.ts"
import type { WidgetSource } from "./Source.ts"
import { check, renderTemplate, select } from "./Template.ts"

// ── specs ───────────────────────────────────────────────────────────────────

/** A data name: what templates refer to (`{{wx.temp}}`). */
export const DataName = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/))

const common = {
  name: DataName,
  /** Dot path into the result (`items`, `data.0.current`). */
  select: Schema.optionalKey(Schema.String),
  /** Seconds, 1–120. Default 10. */
  timeout: Schema.optionalKey(Schema.FiniteFromString.check(Schema.isBetween({ minimum: 1, maximum: 120 }))),
  /** JSON shown in previews and galleries instead of a real load. */
  sample: Schema.optionalKey(Schema.fromJsonString(Schema.Unknown))
}

export const HttpSpec = Schema.Struct({
  source: Schema.Literal("http"),
  url: Schema.String.check(Schema.isPattern(/^https?:\/\/[^\s]+$/i)),
  ...common
})
export const ShellSpec = Schema.Struct({
  source: Schema.Literal("shell"),
  command: Schema.NonEmptyString,
  ...common
})
export const McpSpec = Schema.Struct({
  source: Schema.Literal("mcp"),
  /** A server name from the host's MCP config (`mcp.json`'s `mcpServers`). */
  server: Schema.NonEmptyString,
  tool: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))),
  ...common
})

/** One `<ow-data>` element, decoded straight from its attributes. */
export const DataSpec = Schema.Union([HttpSpec, ShellSpec, McpSpec])
export type DataSpec = typeof DataSpec.Type
export type HttpSpec = typeof HttpSpec.Type
export type ShellSpec = typeof ShellSpec.Type
export type McpSpec = typeof McpSpec.Type
/** Sources that run only after the user approves them. */
export type GatedSpec = ShellSpec | McpSpec

export const DEFAULT_TIMEOUT = 10
/** Refreshes come no faster than this, whatever `refresh` says. */
export const MIN_REFRESH = 15
/** Seconds between refreshes when a widget with data doesn't say. */
export const DEFAULT_REFRESH = 300

export const requiresApproval = (spec: DataSpec): spec is GatedSpec => spec.source !== "http"

/**
 * The part of a spec that decides what runs, as canonical JSON. Approvals are
 * keyed by (a hash of) this: changing the command, server, tool or arguments
 * needs a new approval; renaming it or changing `select`, `timeout` or
 * `sample` doesn't.
 */
export const specKey = (spec: GatedSpec): string =>
  canonical(spec.source === "shell"
    ? { source: "shell", command: spec.command }
    : { source: "mcp", server: spec.server, tool: spec.tool, args: spec.args ?? {} })

const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(",")}]`
    : v !== null && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`
    : JSON.stringify(v) ?? "null"

/** One line a person can read before approving. */
export const describe = (spec: DataSpec): string => {
  switch (spec.source) {
    case "http":
      return `GET ${spec.url}`
    case "shell":
      return `shell: ${spec.command}`
    case "mcp":
      return `MCP ${spec.server} → ${spec.tool}(${spec.args ? canonical(spec.args) : ""})`
  }
}

const decodeSpec = Schema.decodeUnknownExit(DataSpec)

export interface Definition {
  readonly specs: ReadonlyArray<DataSpec>
  /** `<ow-data>` elements that didn't decode, with why. While streaming these are usually just unfinished. */
  readonly errors: ReadonlyArray<string>
  readonly title: string
  readonly size: Size
  /** Seconds, from `<ow-widget refresh>`, at least MIN_REFRESH. */
  readonly refresh: number | undefined
  /** Template problems (unknown formatters, unsafe interpolation…). */
  readonly warnings: ReadonlyArray<string>
}

const decodeSize = Schema.decodeUnknownOption(Size)

/**
 * Reads the `<ow-data>` specs and root attributes. Accepts partial (streaming)
 * input: an unfinished tag isn't seen yet, and an element that doesn't decode
 * is reported in `errors` and ignored.
 */
export const define = (html: string): Definition => {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true })
  const specs: Array<DataSpec> = []
  const errors: Array<string> = []
  let root: Record<string, string> = {}
  const visit = (nodes: ReadonlyArray<ChildNode>): void => {
    for (const node of nodes) {
      if (!isTag(node)) continue
      if (node.name === "ow-widget" && Object.keys(root).length === 0) root = node.attribs
      if (node.name === "ow-data") {
        const exit = decodeSpec(node.attribs)
        const label = node.attribs.name ? `<ow-data name="${node.attribs.name}">` : "<ow-data>"
        if (exit._tag === "Failure") {
          errors.push(`${label}: ${String(exit.cause).replace(/^[\s\S]*?(Expected|Missing)/, "$1").split("\n")[0]}`)
        } else if (specs.some((s) => s.name === exit.value.name)) {
          errors.push(`${label}: the name is used twice; the later one is ignored`)
        } else specs.push(exit.value)
        continue
      }
      visit(node.children)
    }
  }
  visit(doc.children)
  const refresh = Number(root.refresh)
  return {
    specs,
    errors,
    title: root.title ?? "",
    size: decodeSize(root.size).pipe((o) => (o._tag === "Some" ? o.value : "medium")),
    refresh: Number.isFinite(refresh) && refresh > 0 ? Math.max(MIN_REFRESH, refresh) : undefined,
    warnings: check(html, specs.map((s) => s.name))
  }
}

// ── loading ─────────────────────────────────────────────────────────────────

export interface McpCall {
  readonly server: string
  readonly tool: string
  readonly args: Readonly<Record<string, unknown>>
  readonly timeout: Duration.Duration
}

/**
 * An MCP server that needs the user to sign in (OAuth) before it can be
 * called. Callers fail with an `AdapterError` whose `cause` is this; the
 * source's state becomes `needs-login` and the widget shows how to sign in.
 */
export class NeedsLogin extends Schema.TaggedError<NeedsLogin>()("NeedsLogin", {
  server: Schema.String,
  message: Schema.String
}) {}

/** Whether a failure (an `AdapterError` from an `McpCaller`) means "sign in first". */
export const needsLoginOf = (error: unknown): NeedsLogin | undefined =>
  error instanceof NeedsLogin
    ? error
    : error instanceof AdapterError && error.cause instanceof NeedsLogin
    ? error.cause
    : undefined

/** Calls a tool on a configured MCP server and returns its result as JSON. */
export type McpCaller = (call: McpCall) => Effect.Effect<unknown, AdapterError>

/** What a host gives declarative widgets: its approval decision and an MCP client. */
export interface Runtime {
  readonly isApproved: (spec: GatedSpec) => boolean
  /** Without one, `mcp` sources fail with a clear message. */
  readonly mcp?: McpCaller | undefined
}

/** Runs nothing that needs approval. For previews and tests. */
export const httpOnly: Runtime = { isApproved: () => false }

export type State = "ok" | "error" | "needs-approval" | "needs-login"

export interface Loaded {
  /** Data name → selected value. Missing for sources that didn't load. */
  readonly values: Readonly<Record<string, unknown>>
  readonly status: Readonly<Record<string, { readonly state: State; readonly message?: string }>>
  /** Specs that didn't run because they need approval. */
  readonly pending: ReadonlyArray<GatedSpec>
  /** MCP servers that need the user to sign in (sources in state `needs-login`). */
  readonly needsLogin?: ReadonlyArray<string>
  /** When the load ran (ms since the epoch); `relative` counts from here. */
  readonly now: number
  /** True for sample data. */
  readonly sample?: boolean
}

/** Tries JSON, else returns the text (trimmed). */
export const jsonOrText = (text: string): unknown => {
  const t = text.trim()
  if (t === "") return ""
  if (/^[[{"\d-]|^(true|false|null)$/.test(t)) {
    try {
      return JSON.parse(t)
    } catch {
      // not JSON
    }
  }
  return t
}

const MAX_BYTES = 1_000_000

const fail = (spec: DataSpec, message: string, cause?: unknown) =>
  new AdapterError({ adapter: `ow-data:${spec.name}`, message, ...(cause === undefined ? {} : { cause }) })

const runHttp = (spec: HttpSpec) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const response = yield* client.execute(HttpClientRequest.get(spec.url).pipe(HttpClientRequest.acceptJson))
    const text = yield* response.text
    return jsonOrText(text.slice(0, MAX_BYTES))
  }).pipe(Effect.mapError((cause) => fail(spec, `GET ${spec.url} failed: ${cause.message}`, cause)))

const runShell = (spec: ShellSpec) =>
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make("/bin/sh", ["-c", spec.command]))
    const [stdout, stderr, code] = yield* Effect.all([
      handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
      handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      handle.exitCode
    ], { concurrency: "unbounded" })
    if (code !== 0) return yield* fail(spec, `exited with ${code}: ${stderr.trim().slice(0, 200)}`)
    return jsonOrText(stdout.slice(0, MAX_BYTES))
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (cause) => Effect.fail(fail(spec, `could not run: ${cause.message}`, cause)))
  )

/** Runs one spec, without any approval check. Use `load`, which gates. */
export const run = (spec: DataSpec, runtime: Runtime): Effect.Effect<unknown, AdapterError, Services> => {
  const timeout = Duration.seconds(spec.timeout ?? DEFAULT_TIMEOUT)
  const effect: Effect.Effect<unknown, AdapterError, Services> = spec.source === "http"
    ? runHttp(spec)
    : spec.source === "shell"
    ? runShell(spec)
    : runtime.mcp === undefined
    ? Effect.fail(fail(spec, "this host has no MCP client for mcp sources"))
    : runtime.mcp({ server: spec.server, tool: spec.tool, args: spec.args ?? {}, timeout })
  return effect.pipe(
    Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.fail(fail(spec, `timed out after ${Duration.format(timeout)}`)) }),
    Effect.map((value) => select(value, spec.select))
  )
}

/**
 * Runs every spec concurrently, each with its timeout. Specs that need
 * approval and don't have it never run. Fails only when every spec that ran
 * failed, so a host can keep its last good output.
 */
export const load = Effect.fnUntraced(function*(specs: ReadonlyArray<DataSpec>, runtime: Runtime) {
  type Result =
    | { readonly spec: DataSpec; readonly state: "ok"; readonly value: unknown }
    | { readonly spec: DataSpec; readonly state: "error"; readonly message: string }
    | { readonly spec: GatedSpec; readonly state: "needs-approval" }
    | { readonly spec: McpSpec; readonly state: "needs-login"; readonly message: string }
  const results = yield* Effect.forEach(specs, (spec): Effect.Effect<Result, never, Services> => {
    if (requiresApproval(spec) && !runtime.isApproved(spec)) {
      return Effect.succeed({ spec, state: "needs-approval" })
    }
    return run(spec, runtime).pipe(
      Effect.map((value): Result => ({ spec, state: "ok", value })),
      Effect.catch((error) => {
        const login = spec.source === "mcp" ? needsLoginOf(error) : undefined
        return Effect.succeed<Result>(
          login && spec.source === "mcp"
            ? { spec, state: "needs-login", message: login.message }
            : { spec, state: "error", message: error.message }
        )
      })
    )
  }, { concurrency: "unbounded" })
  const values: Record<string, unknown> = {}
  const status: Record<string, { state: State; message?: string }> = {}
  const pending: Array<GatedSpec> = []
  const needsLogin = new Set<string>()
  for (const r of results) {
    if (r.state === "ok") values[r.spec.name] = r.value
    if (r.state === "needs-approval") pending.push(r.spec)
    if (r.state === "needs-login") needsLogin.add(r.spec.server)
    status[r.spec.name] = r.state === "error" || r.state === "needs-login" ? { state: r.state, message: r.message } : { state: r.state }
  }
  // Waiting for the user (approval, sign-in) isn't a failed load: the widget says what it waits for.
  const ran = results.filter((r) => r.state !== "needs-approval" && r.state !== "needs-login")
  if (ran.length > 0 && ran.every((r) => r.state === "error")) {
    return yield* new AdapterError({
      adapter: "ow-data",
      message: results.flatMap((r) => (r.state === "error" ? [`${r.spec.name}: ${r.message}`] : [])).join("; ")
    })
  }
  const loaded: Loaded = {
    values,
    status,
    pending,
    ...(needsLogin.size > 0 ? { needsLogin: [...needsLogin].sort() } : {}),
    now: yield* Clock.currentTimeMillis
  }
  return loaded
})

/** The samples from `<ow-data sample='…'>` as a load result. */
export const sampleData = (specs: ReadonlyArray<DataSpec>, now = Date.now()): Loaded => {
  const values: Record<string, unknown> = {}
  const status: Record<string, { state: State }> = {}
  for (const s of specs) {
    if (s.sample !== undefined) values[s.name] = s.sample
    status[s.name] = { state: "ok" }
  }
  return { values, status, pending: [], now, sample: true }
}

// ── views ───────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** What a widget with unapproved sources shows instead of its template. */
export const approvalView = (title: string, pending: ReadonlyArray<GatedSpec>, id?: string): string =>
  `<ow-widget title="${esc(title)}">
  <div data-gap="6">
    <h3>${esc(title || "Widget")}</h3>
    <div data-direction="horizontal"><mark data-tone="warning">Needs approval</mark></div>
    <ul>${pending.map((s) => `<li>${esc(describe(s))}</li>`).join("")}</ul>
    <small data-tone="muted">${id ? `Approve with: widgetd approve ${esc(id)}` : "Approve it in omniwidget before it can run."}</small>
  </div>
</ow-widget>`

/** What a widget shows while an MCP server it reads needs the user to sign in. */
export const loginView = (title: string, servers: ReadonlyArray<string>): string =>
  `<ow-widget title="${esc(title)}">
  <div data-gap="6">
    <h3>${esc(title || "Widget")}</h3>
    <div data-direction="horizontal"><mark data-tone="warning">Needs login</mark></div>
    <ul>${servers.map((s) => `<li>MCP server ${esc(s)}</li>`).join("")}</ul>
    <small data-tone="muted">Sign in with: ${servers.map((s) => `widgetd login ${esc(s)}`).join(", ")}</small>
  </div>
</ow-widget>`

/** The template's scope: data names, plus `$now` and `$status` (name → ok | error | needs-approval | needs-login). */
export const scope = (data: Loaded): Record<string, unknown> => ({
  ...data.values,
  $now: data.now,
  $status: Object.fromEntries(Object.entries(data.status).map(([k, v]) => [k, v.state]))
})

export const view = (html: string, title: string, id?: string) => (data: Loaded): string =>
  data.pending.length > 0
    ? approvalView(title, data.pending, id)
    : data.needsLogin !== undefined && data.needsLogin.length > 0
    ? loginView(title, data.needsLogin)
    : renderTemplate(html, scope(data), { now: data.now })

/** Renders a (possibly partial) template with its samples: what chat previews show while the agent writes. */
export const preview = (html: string, id = "widget"): Widget => {
  const def = define(html)
  return parse(renderTemplate(html, scope(sampleData(def.specs)), {}), id)
}

export const Settings = Schema.Struct({})

/**
 * A `WidgetSource` from a declarative document. Hosts pass their runtime
 * (approvals, MCP client); `sizes` are all four, the instance picks.
 */
export const source = (
  options: { readonly id: string; readonly html: string; readonly title?: string | undefined },
  runtime: Runtime
): WidgetSource<{}, Loaded> & { readonly definition: Definition } => {
  const definition = define(options.html)
  const title = options.title || definition.title
  const refresh = definition.refresh ?? (definition.specs.length > 0 ? DEFAULT_REFRESH : undefined)
  return {
    id: options.id,
    title,
    sizes: ["small", "medium", "large", "wide"],
    ...(refresh !== undefined ? { refresh } : {}),
    config: Settings,
    defaults: {},
    load: () => load(definition.specs, runtime),
    view: view(options.html, title, options.id),
    sample: sampleData(definition.specs),
    definition
  }
}
