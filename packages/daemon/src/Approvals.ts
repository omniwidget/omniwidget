/**
 * Approvals for declarative widgets' `shell` and `mcp` data sources.
 *
 *   <dataDir>/approvals.json   { "approvals": { "<sha256 of the spec>": { source, summary, approvedAt, widget } } }
 *   <dataDir>/pending.json     { "updatedAt", "pending": [{ instance, widget, title, name, source, summary, hash }] }
 *
 * An approval is keyed by the SHA-256 of `Declarative.specKey(spec)`: the
 * command, or the server + tool + arguments. Changing any of those needs a
 * new approval; the same spec in another widget is already approved. Only the
 * user approves: through `widgetd approve` (or a host UI that writes
 * approvals.json). The MCP server can read approvals, never write them.
 * widgetd rewrites pending.json on every reconcile so hosts can show requests.
 * A missing or unreadable approvals.json means nothing is approved.
 */
import { join } from "node:path"
import { Effect, Option, Schema } from "effect"
import { Declarative } from "@omniwidget/core"
import type { Files } from "./Files.ts"
import { type Instance, InstancesJson } from "./Instances.ts"
import { gatedSpecs, readSaved, type SavedWidget } from "./Library.ts"

export const Approval = Schema.Struct({
  source: Schema.Literals(["shell", "mcp"]),
  /** What runs, for people: `shell: uptime`, `MCP calendar → list_events({"max":3})`. */
  summary: Schema.String,
  approvedAt: Schema.String,
  /** The widget it was approved for (informational; the approval applies to the spec anywhere). */
  widget: Schema.optionalKey(Schema.String)
})
export type Approval = typeof Approval.Type

export const ApprovalsFile = Schema.Struct({ approvals: Schema.Record(Schema.String, Approval) })
export type ApprovalsFile = typeof ApprovalsFile.Type
const ApprovalsJson = Schema.fromJsonString(ApprovalsFile)

export const PendingItem = Schema.Struct({
  instance: Schema.String,
  widget: Schema.String,
  title: Schema.String,
  /** The `<ow-data name>`. */
  name: Schema.String,
  source: Schema.Literals(["shell", "mcp"]),
  summary: Schema.String,
  hash: Schema.String
})
export type PendingItem = typeof PendingItem.Type
export const PendingFile = Schema.Struct({ updatedAt: Schema.String, pending: Schema.Array(PendingItem) })
export type PendingFile = typeof PendingFile.Type

export const approvalsPath = (dataDir: string) => join(dataDir, "approvals.json")
export const pendingPath = (dataDir: string) => join(dataDir, "pending.json")

/** SHA-256 (hex) of what the spec runs. */
export const approvalHash = (spec: Declarative.GatedSpec): string =>
  new Bun.CryptoHasher("sha256").update(Declarative.specKey(spec)).digest("hex")

const empty: ApprovalsFile = { approvals: {} }

/** Fails closed: a missing or invalid file approves nothing. */
export const readApprovals = (files: Files["Service"], dataDir: string): Effect.Effect<ApprovalsFile> =>
  files.read(approvalsPath(dataDir)).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed(empty),
      onSome: (text) => Schema.decodeUnknownEffect(ApprovalsJson)(text)
    })),
    Effect.tapError((e) => Effect.logWarning(`ignoring ${approvalsPath(dataDir)}: ${e.message}`)),
    Effect.orElseSucceed(() => empty)
  )

export const isApprovedIn = (file: ApprovalsFile) => (spec: Declarative.GatedSpec): boolean =>
  Object.hasOwn(file.approvals, approvalHash(spec))

/** Unapproved specs of declarative instances. */
export const pendingItems = (
  entries: ReadonlyArray<{ readonly instance: Instance; readonly saved: SavedWidget }>,
  approvals: ApprovalsFile
): ReadonlyArray<PendingItem> =>
  entries.flatMap(({ instance, saved }) =>
    gatedSpecs(saved).flatMap((spec) => {
      const hash = approvalHash(spec)
      return Object.hasOwn(approvals.approvals, hash)
        ? []
        : [{
          instance: instance.id,
          widget: saved.id,
          title: saved.widget.title,
          name: spec.name,
          source: spec.source,
          summary: Declarative.describe(spec),
          hash
        }]
    })
  )

const readInstances = (files: Files["Service"], dataDir: string) =>
  files.read(join(dataDir, "instances.json")).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed<ReadonlyArray<Instance>>([]),
      onSome: (text) => Schema.decodeUnknownEffect(InstancesJson)(text).pipe(Effect.map((f) => f.instances))
    }))
  )

/** Every instance whose widget is a saved declarative widget, with it. */
export const declarativeInstances = Effect.fnUntraced(function*(files: Files["Service"], dataDir: string) {
  const out: Array<{ instance: Instance; saved: SavedWidget }> = []
  for (const instance of yield* readInstances(files, dataDir)) {
    const saved = yield* readSaved(files, dataDir, instance.widget)
    if (Option.isSome(saved)) out.push({ instance, saved: saved.value })
  }
  return out
})

/** What needs approval right now, read fresh from the data dir. */
export const listPending = Effect.fnUntraced(function*(files: Files["Service"], dataDir: string) {
  return pendingItems(yield* declarativeInstances(files, dataDir), yield* readApprovals(files, dataDir))
})

export class ApprovalTargetError extends Schema.TaggedError<ApprovalTargetError>()("ApprovalTargetError", {
  message: Schema.String
}) {}

/** The saved widget an instance id or widget id names. */
const resolve = Effect.fnUntraced(function*(files: Files["Service"], dataDir: string, id: string) {
  const byInstance = (yield* readInstances(files, dataDir)).find((i) => i.id === id)
  const saved = yield* readSaved(files, dataDir, byInstance?.widget ?? id)
  if (Option.isNone(saved)) {
    return yield* new ApprovalTargetError({
      message: byInstance
        ? `instance ${id} uses "${byInstance.widget}", which isn't a saved declarative widget (built-in widgets need no approval)`
        : `no instance or saved widget "${id}"`
    })
  }
  return saved.value
})

const writeApprovals = (files: Files["Service"], dataDir: string, file: ApprovalsFile) =>
  files.writeAtomic(approvalsPath(dataDir), JSON.stringify(file, null, 2) + "\n")

/**
 * Approves every shell/mcp source of a widget (by instance id or widget id).
 * Only for the user: the CLI and host UIs call this, never the MCP server.
 */
export const approve = Effect.fnUntraced(function*(files: Files["Service"], dataDir: string, id: string, now = new Date()) {
  const saved = yield* resolve(files, dataDir, id)
  const current = yield* readApprovals(files, dataDir)
  const approvals = { ...current.approvals }
  const added: Array<string> = []
  for (const spec of gatedSpecs(saved)) {
    const hash = approvalHash(spec)
    if (Object.hasOwn(approvals, hash)) continue
    approvals[hash] = { source: spec.source, summary: Declarative.describe(spec), approvedAt: now.toISOString(), widget: saved.id }
    added.push(Declarative.describe(spec))
  }
  if (added.length > 0) yield* writeApprovals(files, dataDir, { approvals })
  return { widget: saved.id, title: saved.widget.title, approved: added }
})

/** Withdraws the approvals of a widget's sources (they stop running at the next reconcile). */
export const revoke = Effect.fnUntraced(function*(files: Files["Service"], dataDir: string, id: string) {
  const saved = yield* resolve(files, dataDir, id)
  const current = yield* readApprovals(files, dataDir)
  const approvals = { ...current.approvals }
  const removed: Array<string> = []
  for (const spec of gatedSpecs(saved)) {
    const hash = approvalHash(spec)
    if (!Object.hasOwn(approvals, hash)) continue
    delete approvals[hash]
    removed.push(Declarative.describe(spec))
  }
  if (removed.length > 0) yield* writeApprovals(files, dataDir, { approvals })
  return { widget: saved.id, title: saved.widget.title, revoked: removed }
})
