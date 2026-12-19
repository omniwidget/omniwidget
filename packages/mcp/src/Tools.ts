/**
 * The MCP tools: create, update, list, get and delete widgets; show and hide
 * them on the desktop; report what needs the user's approval; and the
 * authoring guide agents read first.
 *
 * Widgets are saved in the data dir widgetd shares (`<dataDir>/widgets/`), and
 * `create_widget` (unless `show: false`) and `show_widget` add an instance to
 * `<dataDir>/instances.json`, so widgetd starts building it and the companion
 * app shows it. Declarative widgets (`<ow-data>` + `{{…}}`) get a first real
 * load here, so the chat preview shows live data; `http` sources always run,
 * `shell` and `mcp` ones only once the user approved them (this server can
 * read approvals but never grant them).
 */
import { existsSync } from "node:fs"
import { basename } from "node:path"
import { fileURLToPath } from "node:url"
import * as BunServices from "@effect/platform-bun/BunServices"
import { Duration, Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { Prompt, Tool, Toolkit } from "effect/ai"
import { Declarative, Ir, Platform, Source } from "@omniwidget/core"
import {
  editInstances,
  Files,
  hideInstance,
  type Instance,
  isApprovedIn,
  McpServers,
  paths,
  readApprovals,
  readInstanceList,
  readSettings,
  removeInstancesOf,
  showInstance
} from "@omniwidget/daemon"
import { guide, Topic } from "./Guide.ts"
import { PREVIEW_URI } from "./Preview.ts"
import {
  analyze,
  analyzeTemplate,
  DataDir,
  redactMessage,
  redactValue,
  type StoredWidget,
  summarize,
  WidgetError,
  WidgetId,
  WidgetStore
} from "./Widgets.ts"

/** MCP Apps: these tools show the preview (Server.ts only lists `_meta.ui` to hosts that support it). */
const previewMeta = { ui: { resourceUri: PREVIEW_URI } }
/** MCP Apps tool visibility: for the model only, not callable from the preview. */
const modelOnly = { ui: { visibility: ["model"] } }

/** How the user approves (printed for agents to relay). */
export const DAEMON_MAIN = fileURLToPath(new URL("../../daemon/src/main.ts", import.meta.url))
const daemonCmdPrefix = (): string =>
  process.env.OMNIWIDGET_CLI_CMD
    ? `${process.env.OMNIWIDGET_CLI_CMD} daemon`
    : basename(process.execPath) === "omniwidget"
    ? "omniwidget daemon"
    : existsSync(DAEMON_MAIN)
    ? `bun ${DAEMON_MAIN}`
    : "bunx omniwidget daemon"
export const approveCommand = (id: string) => `${daemonCmdPrefix()} approve ${id}`
export const loginCommand = (server: string) => `${daemonCmdPrefix()} login ${server}`

/** How long create/update wait for the first real load before falling back to samples. */
export const FIRST_LOAD_TIMEOUT = Duration.seconds(8)

const Title = Schema.String.annotate({ description: "Shown by hosts in galleries and settings, e.g. \"Sunrise & Sunset\"" })
const Size = Ir.Size.annotate({
  description: "small 170×170, medium 364×170, large 364×382, wide 540×170 (points). Overrides the size attribute of <ow-widget>."
})
const Html = Schema.String.annotate({
  description:
    "The widget as omniwidget semantic HTML, usually one <ow-widget> element. For live data add <ow-data> sources and " +
    "{{…}} placeholders (with sample='…' JSON for the preview). Call widget_guide first for the elements."
})
const Position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite }).annotate({
  description: "Top-left corner on the desktop in points from the top-left of the main screen. Omit to let omniwidget place it."
})
const Show = Schema.Boolean.annotate({
  description: "Put the widget on the user's desktop (companion app, WidgetKit) right away. Default true."
})

const State = Schema.Literals(["ok", "error", "needs-approval", "needs-login"])

const SourceInfo = Schema.Struct({
  name: Schema.String,
  source: Schema.Literals(["http", "shell", "mcp"]),
  /** What runs: `GET …`, `shell: …`, `MCP server → tool(args)`. */
  summary: Schema.String,
  needsApproval: Schema.Boolean,
  approved: Schema.Boolean
})

const Approval = Schema.Struct({
  /** True while any shell/mcp source still waits for the user. */
  needed: Schema.Boolean,
  pending: Schema.Array(Schema.String),
  /** What to tell the user. */
  instructions: Schema.String
})

const InstanceInfo = Schema.Struct({ id: Schema.String, size: Ir.Size, hidden: Schema.Boolean })

/** What create/update/get return: a summary for the model, the IR for apps. */
export const WidgetResult = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  size: Ir.Size,
  nodes: Schema.Record(Schema.String, Schema.Number),
  warnings: Schema.Array(Schema.String),
  html: Schema.String,
  /** The IR to show: rendered with live data where it loaded, else the samples. */
  widget: Ir.Widget,
  /** For declarative widgets: where `widget`'s data came from, and the values. */
  data: Schema.optionalKey(Schema.Struct({
    /** live: every source loaded · mixed: some samples · sample: samples only · desktop: widgetd's latest build */
    mode: Schema.Literals(["live", "mixed", "sample", "desktop"]),
    values: Schema.Record(Schema.String, Schema.Unknown),
    status: Schema.Record(Schema.String, Schema.Struct({ state: State, message: Schema.optionalKey(Schema.String) })),
    /**
     * Sources whose live values are redacted here (shell/mcp data, unless the
     * user set shareDataWithAgent): same shape, strings `‹redacted›`, numbers 0.
     */
    redacted: Schema.optionalKey(Schema.Array(Schema.String))
  })),
  sources: Schema.optionalKey(Schema.Array(SourceInfo)),
  approval: Schema.optionalKey(Approval),
  /** MCP servers (OAuth) the user has to sign in to before their sources load. */
  login: Schema.optionalKey(Schema.Struct({ needed: Schema.Boolean, servers: Schema.Array(Schema.String), instructions: Schema.String })),
  /** The desktop instance, when the widget is on the desktop. */
  instance: Schema.optionalKey(InstanceInfo)
})
export type WidgetResult = typeof WidgetResult.Type

const summaryOutput = (verb: string) => (r: WidgetResult) => {
  const lines = [`${verb} ${summarize(r.widget, { nodes: r.nodes, warnings: r.warnings })}`]
  if (r.instance) {
    lines.push(
      r.instance.hidden
        ? `On the desktop as instance ${r.instance.id} (${r.instance.size}), currently hidden; show_widget shows it.`
        : `On the desktop as instance ${r.instance.id} (${r.instance.size}); it stays live and refreshes on its own.`
    )
  } else if (verb === "Created") lines.push("Not on the desktop; call show_widget to put it there.")
  if (r.data) {
    const states = Object.entries(r.data.status).map(([k, v]) => `${k} ${v.state}${v.message ? ` (${v.message})` : ""}`)
    lines.push(`Data (${r.data.mode}): ${states.join("; ") || "none"}.`)
    if (r.data.redacted && r.data.redacted.length > 0) {
      lines.push(
        `Values from ${r.data.redacted.join(", ")} are redacted for you (‹redacted›, numbers 0; the shape is real) because the user ` +
          `hasn't chosen to share shell/MCP data with agents. The user sees the real values.`
      )
    }
  }
  if (r.approval?.needed) lines.push(r.approval.instructions)
  if (r.login?.needed) lines.push(r.login.instructions)
  return [Prompt.textPart({ text: lines.join("\n") })]
}

export const CreateWidget = Tool.make("create_widget", {
  description:
    "Create a widget from omniwidget semantic HTML and (by default) put it on the user's desktop, where it stays live. " +
    "The HTML is parsed into native widget nodes, validated and saved; returns its id, a summary of the parsed nodes, " +
    "warnings, and whether any data source needs the user's approval (shell and mcp sources do; tell the user how to approve). " +
    "Hosts that support MCP Apps show a live preview. Call widget_guide before your first widget.",
  parameters: Schema.Struct({
    title: Title,
    size: Schema.optionalKey(Size),
    html: Html,
    show: Schema.optionalKey(Show),
    position: Schema.optionalKey(Position)
  }),
  success: WidgetResult,
  failure: WidgetError,
  toModelOutput: summaryOutput("Created")
}).annotate(Tool.Title, "Create widget").annotate(Tool.Meta, previewMeta).annotate(Tool.Destructive, false)

export const UpdateWidget = Tool.make("update_widget", {
  description:
    "Change a widget: replace its HTML and/or its title or size. Omitted fields keep their current values; a desktop " +
    "instance picks the change up. Returns the same summary as create_widget.",
  parameters: Schema.Struct({
    id: WidgetId,
    html: Schema.optionalKey(Html),
    title: Schema.optionalKey(Title),
    size: Schema.optionalKey(Size)
  }),
  success: WidgetResult,
  failure: WidgetError,
  toModelOutput: summaryOutput("Updated")
}).annotate(Tool.Title, "Update widget").annotate(Tool.Meta, previewMeta).annotate(Tool.Idempotent, true)

export const ListWidgets = Tool.make("list_widgets", {
  description: "List saved widgets, most recently changed first, and whether each is on the desktop.",
  success: Schema.Struct({
    widgets: Schema.Array(Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      size: Ir.Size,
      updatedAt: Schema.String,
      shown: Schema.Boolean
    }))
  })
}).annotate(Tool.Title, "List widgets").annotate(Tool.Readonly, true)

export const GetWidget = Tool.make("get_widget", {
  description:
    "Get one widget: its HTML source and its IR (the typed node tree every surface renders). When it's on the desktop, " +
    "the IR is the latest live build.",
  parameters: Schema.Struct({ id: WidgetId }),
  success: WidgetResult,
  failure: WidgetError
}).annotate(Tool.Title, "Get widget").annotate(Tool.Meta, previewMeta).annotate(Tool.Readonly, true)

export const DeleteWidget = Tool.make("delete_widget", {
  description: "Delete a widget, its saved file and its desktop instances.",
  parameters: Schema.Struct({ id: WidgetId }),
  success: Schema.Struct({ id: Schema.String, deleted: Schema.Boolean }),
  failure: WidgetError
}).annotate(Tool.Title, "Delete widget").annotate(Tool.Destructive, true).annotate(Tool.Idempotent, false)

const DesktopResult = Schema.Struct({ id: Schema.String, instance: InstanceInfo })

export const ShowWidget = Tool.make("show_widget", {
  description:
    "Put a saved widget on the user's desktop (companion app, WidgetKit), or change the size or position of the one " +
    "that's there and unhide it.",
  parameters: Schema.Struct({ id: WidgetId, size: Schema.optionalKey(Size), position: Schema.optionalKey(Position) }),
  success: DesktopResult,
  failure: WidgetError,
  toModelOutput: (r) => [Prompt.textPart({ text: `Widget ${r.id} is on the desktop (${r.instance.size}).` })]
}).annotate(Tool.Title, "Show widget on the desktop").annotate(Tool.Idempotent, true)

export const HideWidget = Tool.make("hide_widget", {
  description: "Hide a widget's desktop instance. The widget and its position are kept; show_widget brings it back.",
  parameters: Schema.Struct({ id: WidgetId }),
  success: DesktopResult,
  failure: WidgetError,
  toModelOutput: (r) => [Prompt.textPart({ text: `Widget ${r.id} is hidden.` })]
}).annotate(Tool.Title, "Hide widget").annotate(Tool.Idempotent, true)

export const ApprovalStatus = Tool.make("approval_status", {
  description:
    "Which of a widget's data sources need the user's approval, and how the user approves them. Read-only: approval is " +
    "the user's decision and can't be given through this server.",
  parameters: Schema.Struct({ id: WidgetId }),
  success: Schema.Struct({ id: Schema.String, sources: Schema.Array(SourceInfo), approval: Approval }),
  failure: WidgetError,
  toModelOutput: (r) => [
    Prompt.textPart({
      text: [
        ...r.sources.map((s) => `${s.name}: ${s.summary} — ${s.needsApproval ? (s.approved ? "approved" : "waiting for approval") : "no approval needed"}`),
        r.approval.instructions
      ].join("\n")
    })
  ]
}).annotate(Tool.Title, "Approval status").annotate(Tool.Readonly, true).annotate(Tool.Meta, modelOnly)

export const WidgetGuide = Tool.make("widget_guide", {
  description:
    "How to write omniwidget widgets: the HTML elements and what they become, layout, sizes, colors, actions, live data " +
    "(<ow-data> sources, {{…}} templates, permissions) and examples. Read it before your first create_widget. Pass topics to get only some sections.",
  parameters: Schema.Struct({
    topics: Schema.optionalKey(Schema.Array(Topic).annotate({ description: "Sections to include; all when omitted." }))
  }),
  success: Schema.String
}).annotate(Tool.Title, "Widget authoring guide").annotate(Tool.Readonly, true).annotate(Tool.Meta, modelOnly)

export const WidgetToolkit = Toolkit.make(
  CreateWidget,
  UpdateWidget,
  ListWidgets,
  GetWidget,
  DeleteWidget,
  ShowWidget,
  HideWidget,
  ApprovalStatus,
  WidgetGuide
)

const decodeIr = Schema.decodeUnknownOption(Schema.fromJsonString(Ir.Widget))

export const WidgetToolkitLayer = WidgetToolkit.toLayer(Effect.gen(function*() {
  const store = yield* WidgetStore
  const files = yield* Files
  const servers = yield* McpServers
  const platform = yield* Effect.context<Platform.Services>()
  const dataDir = store.dataDir

  const io = <A, E extends { readonly message: string }>(what: string) => (effect: Effect.Effect<A, E>) =>
    Effect.mapError(effect, (e) => new WidgetError({ message: `Could not ${what}: ${e.message}` }))

  const instanceOf = (id: string) =>
    readInstanceList(files, dataDir).pipe(
      Effect.map((all) => all.find((i) => i.id === id && i.widget === id)),
      Effect.orElseSucceed(() => undefined)
    )

  const instanceInfo = (i: Instance) => ({ id: i.id, size: i.size, hidden: i.hidden === true })

  /** Sources, approval state and instructions for a widget's HTML. */
  const approvalOf = Effect.fnUntraced(function*(id: string, html: string) {
    const approvals = yield* readApprovals(files, dataDir)
    const approved = isApprovedIn(approvals)
    const specs = Declarative.define(html).specs
    const sources = specs.map((s) => ({
      name: s.name,
      source: s.source,
      summary: Declarative.describe(s),
      needsApproval: Declarative.requiresApproval(s),
      approved: Declarative.requiresApproval(s) ? approved(s) : true
    }))
    const pending = sources.filter((s) => s.needsApproval && !s.approved).map((s) => s.summary)
    const instructions = pending.length > 0
      ? `Needs the user's approval before it can run: ${pending.join("; ")}. Until then the desktop widget shows "Needs approval". ` +
        `Ask the user to approve it by running: ${approveCommand(id)} (pending requests are also listed in ${dataDir}/pending.json). ` +
        `You can't approve it yourself; approval_status shows whether they have.`
      : specs.some(Declarative.requiresApproval)
      ? "Every shell and mcp source is approved."
      : "No data source needs approval."
    return { specs, approved, sources, approval: { needed: pending.length > 0, pending, instructions } }
  })

  /**
   * Whether the agent may see this widget's shell/mcp data: the instance's
   * `shareDataWithAgent`, else settings.json's, else no (redact).
   */
  const sharesData = (instance: Instance | undefined) =>
    instance?.shareDataWithAgent !== undefined
      ? Effect.succeed(instance.shareDataWithAgent)
      : Effect.map(readSettings(files, dataDir), (s) => s.shareDataWithAgent)

  /**
   * The first real load: http, plus shell/mcp the user already approved. Samples fill the rest.
   * Unless `share`, live values of shell/mcp sources are redacted (shape kept) before rendering.
   */
  const firstLoad = Effect.fnUntraced(function*(
    stored: StoredWidget,
    specs: ReadonlyArray<Declarative.DataSpec>,
    approved: (s: Declarative.GatedSpec) => boolean,
    share: boolean
  ) {
    const samples = Declarative.sampleData(specs)
    const live = yield* Declarative.load(specs, { isApproved: approved, mcp: servers.call }).pipe(
      Effect.provideContext(platform),
      Effect.timeoutOption(FIRST_LOAD_TIMEOUT),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined)
    )
    const values: Record<string, unknown> = { ...samples.values, ...live?.values }
    const status: Record<string, { readonly state: Declarative.State; readonly message?: string }> = {
      ...(live?.status ?? Object.fromEntries(specs.map((s) => [s.name, { state: "error" as const, message: "didn't load in time" }])))
    }
    const redacted: Array<string> = []
    if (!share) {
      for (const spec of specs) {
        if (!Declarative.requiresApproval(spec)) continue
        if (live?.values && Object.hasOwn(live.values, spec.name)) {
          values[spec.name] = redactValue(live.values[spec.name])
          redacted.push(spec.name)
        }
        const st = status[spec.name]
        if (st?.message !== undefined) status[spec.name] = { ...st, message: redactMessage(st.message) }
      }
    }
    const loaded = specs.filter((s) => status[s.name]?.state === "ok").length
    const mode = loaded === specs.length ? "live" as const : loaded === 0 ? "sample" as const : "mixed" as const
    const source = Declarative.source({ id: stored.id, html: stored.html, title: stored.widget.title }, Declarative.httpOnly)
    const rendered = Source.render(source, { ...samples, values, now: live?.now ?? samples.now }, stored.widget.size)
    const widget = new Ir.Widget({ ...rendered, title: stored.widget.title })
    return { widget, data: { mode, values, status, ...(redacted.length > 0 ? { redacted } : {}) } }
  })

  /** Builds the result; `live` runs a first load (create/update), otherwise the desktop's latest build is used. */
  const toResult = Effect.fnUntraced(function*(stored: StoredWidget, options: { readonly live: boolean }) {
    const { specs, approved, sources, approval } = yield* approvalOf(stored.id, stored.html)
    const instance = yield* instanceOf(stored.id)
    const share = yield* sharesData(instance)
    let widget = stored.widget
    let data: WidgetResult["data"]
    // widgetd's build has the real shell/mcp data in it: unless the user shares it, load again and redact instead.
    const desktopHasPrivateData = !share && specs.some((s) => Declarative.requiresApproval(s) && approved(s))
    if (specs.length > 0 && (options.live || (instance && desktopHasPrivateData))) {
      const first = yield* firstLoad(stored, specs, approved, share)
      widget = first.widget
      data = first.data
    } else if (instance) {
      const built = yield* files.read(paths(dataDir).json(instance.id)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
      const ir = Option.flatMap(built, decodeIr)
      if (Option.isSome(ir) && ir.value.id === stored.id) {
        widget = new Ir.Widget({ ...ir.value, title: stored.widget.title })
        if (specs.length > 0) data = { mode: "desktop", values: {}, status: {} }
      }
    }
    const analysis = analyze(widget)
    const warnings = [...analysis.warnings, ...analyzeTemplate(stored.html)]
    const configured = specs.some((s) => s.source === "mcp") ? yield* serverNames : []
    const unknownServers = [...new Set(specs.flatMap((s) => (s.source === "mcp" && !configured.includes(s.server) ? [s.server] : [])))]
    if (unknownServers.length > 0) {
      warnings.push(
        `MCP server(s) ${unknownServers.map((n) => `"${n}"`).join(", ")} aren't in ${dataDir}/mcp.json ` +
          `(configured: ${configured.length > 0 ? configured.join(", ") : "none"}); those sources will fail until the user adds them.`
      )
    }
    const loginServers = data
      ? [...new Set(specs.flatMap((s) => (s.source === "mcp" && data.status[s.name]?.state === "needs-login" ? [s.server] : [])))].sort()
      : []
    const login = loginServers.length > 0
      ? {
        needed: true,
        servers: loginServers,
        instructions: `MCP server(s) ${loginServers.join(", ")} need the user to sign in (OAuth) before their sources load; the desktop widget shows ` +
          `"Needs login". Ask the user to run: ${loginServers.map(loginCommand).join(" and ")} (it opens their browser). You can't sign in for them.`
      }
      : undefined
    const result: WidgetResult = {
      id: stored.id,
      title: stored.widget.title,
      size: stored.widget.size,
      nodes: analysis.nodes,
      warnings,
      html: stored.html,
      widget,
      ...(data ? { data } : {}),
      ...(specs.length > 0 ? { sources, approval } : {}),
      ...(login ? { login } : {}),
      ...(instance ? { instance: instanceInfo(instance) } : {})
    }
    return result
  })

  const serverNames = servers.names

  const show = (id: string, size: Ir.Size, position?: { readonly x: number; readonly y: number }) =>
    showInstance(files, dataDir, id, id, { size, position }).pipe(io("update instances.json"))

  return WidgetToolkit.of({
    create_widget: Effect.fnUntraced(function*({ show: visible, position, ...input }) {
      const stored = yield* store.create(input)
      if (visible !== false) yield* show(stored.id, stored.widget.size, position)
      return yield* toResult(stored, { live: true })
    }),
    update_widget: Effect.fnUntraced(function*(input) {
      const stored = yield* store.update(input)
      if (input.size !== undefined) {
        yield* editInstances(files, dataDir, (all) => ({
          instances: all.map((i) => (i.widget === stored.id ? { ...i, size: input.size } : i)),
          result: undefined
        })).pipe(io("update instances.json"))
      }
      return yield* toResult(stored, { live: true })
    }),
    list_widgets: () =>
      Effect.gen(function*() {
        const all = yield* store.list
        const instances = yield* readInstanceList(files, dataDir).pipe(Effect.orElseSucceed(() => []))
        const shown = new Set(instances.filter((i) => i.hidden !== true).map((i) => i.widget))
        return {
          widgets: all.map((s) => ({ id: s.id, title: s.widget.title, size: s.widget.size, updatedAt: s.updatedAt, shown: shown.has(s.id) }))
        }
      }),
    get_widget: ({ id }) => Effect.flatMap(store.get(id), (s) => toResult(s, { live: false })),
    delete_widget: Effect.fnUntraced(function*({ id }) {
      yield* store.remove(id)
      yield* removeInstancesOf(files, dataDir, id).pipe(io("update instances.json"))
      return { id, deleted: true }
    }),
    show_widget: Effect.fnUntraced(function*({ id, size, position }) {
      const stored = yield* store.get(id)
      const current = yield* instanceOf(id)
      const instance = yield* show(id, size ?? current?.size ?? stored.widget.size, position)
      return { id, instance: instanceInfo({ ...instance, hidden: false }) }
    }),
    hide_widget: Effect.fnUntraced(function*({ id }) {
      yield* store.get(id)
      const hidden = yield* hideInstance(files, dataDir, id).pipe(io("update instances.json"))
      if (Option.isNone(hidden)) return yield* new WidgetError({ message: `Widget ${id} isn't on the desktop.` })
      return { id, instance: instanceInfo({ ...hidden.value, hidden: true }) }
    }),
    approval_status: Effect.fnUntraced(function*({ id }) {
      const stored = yield* store.get(id)
      const { sources, approval } = yield* approvalOf(id, stored.html)
      return { id, sources, approval }
    }),
    widget_guide: ({ topics }) => Effect.succeed(guide(topics))
  })
}))

const staticPlatform = Layer.merge(BunServices.layer, FetchHttpClient.layer)

/** What the toolkit needs besides the store: the daemon's files, the MCP data provider and a platform. */
export const ToolDeps = Layer.mergeAll(
  Files.layer,
  Layer.unwrap(Effect.gen(function*() {
    return McpServers.layerAt(yield* DataDir)
  })).pipe(Layer.provide(Layer.merge(Files.layer, staticPlatform))),
  staticPlatform
)
