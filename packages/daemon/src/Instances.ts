/**
 * `instances.json`: which widgets are on the desktop. Shared by widgetd (reads
 * widget/size/settings) and the companion app (reads and writes position,
 * hidden and the panel level). Unknown keys are kept by both sides.
 */
import { join } from "node:path"
import { Effect, Option, Schema } from "effect"
import { Ir } from "@omniwidget/core"
import type { Files } from "./Files.ts"
import { withLock } from "./Lock.ts"

/** Instance ids become file names, so keep them path-safe. */
export const InstanceId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/))

/** Top-left corner of the panel in points, measured from the top-left of the main screen. */
export const Position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

export const Instance = Schema.Struct({
  id: InstanceId,
  /** `WidgetSource.id` of a registered source. */
  widget: Schema.String,
  size: Ir.Size,
  /** Overrides for the source's `defaults`; merged key by key. */
  settings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  position: Schema.optionalKey(Position),
  hidden: Schema.optionalKey(Schema.Boolean),
  /** `auto` draws natively unless the widget contains `Html` nodes. */
  renderer: Schema.optionalKey(Schema.Literals(["auto", "native", "web"])),
  /**
   * Whether the MCP server may show this instance's shell/mcp data to the
   * agent (`get_widget`). Overrides `shareDataWithAgent` in settings.json;
   * only the user sets it (the MCP server never writes it).
   */
  shareDataWithAgent: Schema.optionalKey(Schema.Boolean)
})
export type Instance = typeof Instance.Type

export const InstancesFile = Schema.Struct({
  /** `desktop` sits just above the desktop icons; `floating` stays above windows. */
  panelLevel: Schema.optionalKey(Schema.Literals(["desktop", "floating"])),
  instances: Schema.Array(Instance)
})
export type InstancesFile = typeof InstancesFile.Type

export const InstancesJson = Schema.fromJsonString(InstancesFile)

/** Written when `instances.json` is missing: the sun widget in three sizes. */
export const defaultInstances: InstancesFile = {
  panelLevel: "desktop",
  instances: [
    { id: "sun-small", widget: "sunrise-sunset", size: "small", position: { x: 40, y: 60 } },
    { id: "sun-medium", widget: "sunrise-sunset", size: "medium", position: { x: 230, y: 60 } },
    { id: "sun-large", widget: "sunrise-sunset", size: "large", position: { x: 40, y: 250 } }
  ]
}

// ── editing instances.json from other processes (the MCP server) ───────────

/** The file as loose JSON, so edits keep keys this version doesn't know (the companion app's). */
const LooseFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const LooseInstances = Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
type Loose = Record<string, unknown>

export interface Placement {
  readonly size: Ir.Size
  readonly position?: { readonly x: number; readonly y: number } | undefined
}

/** Where a new instance goes when nobody says: a cascade from the top left. */
export const autoPosition = (count: number): { x: number; y: number } => ({
  x: 40 + (count % 6) * 30 + Math.floor(count / 6) * 200,
  y: 60 + (count % 6) * 30
})

export const instancesPath = (dataDir: string) => join(dataDir, "instances.json")

/**
 * Runs `effect` holding `<dataDir>/instances.json.lock` (see Lock.ts): every
 * writer of instances.json — the MCP server, widgetd, the companion app —
 * takes it for its read-modify-write, so concurrent edits don't lose updates.
 */
export const withInstancesLock = <A, E, R>(dataDir: string, effect: Effect.Effect<A, E, R>) =>
  withLock(instancesPath(dataDir), effect)

/**
 * Read-modify-write of `instances.json` that keeps unknown keys, under the
 * instances lock. `edit` gets the instances as loose objects and returns the
 * new list. A missing file starts empty (no default sun widgets). The result
 * is validated before it's written (atomically), so a bad edit never reaches
 * widgetd or the app.
 */
export const editInstances = <A>(
  files: Files["Service"],
  dataDir: string,
  edit: (instances: ReadonlyArray<Loose>) => { readonly instances: ReadonlyArray<Loose>; readonly result: A }
) =>
  withInstancesLock(
    dataDir,
    Effect.gen(function*() {
      const path = instancesPath(dataDir)
      const text = yield* files.read(path)
      const top: Loose = Option.isSome(text) ? yield* Schema.decodeUnknownEffect(LooseFile)(text.value) : { panelLevel: "desktop" }
      const current = yield* Schema.decodeUnknownEffect(LooseInstances)(top.instances ?? [])
      const { instances, result } = edit(current)
      const next = { ...top, instances }
      yield* Schema.decodeUnknownEffect(InstancesFile)(next)
      yield* files.writeAtomic(path, JSON.stringify(next, null, 2) + "\n")
      return result
    })
  )

/**
 * Shows widget `widget` as instance `id`: adds it (at `position` or the next
 * free spot) or updates its size/position and unhides it.
 */
export const showInstance = (files: Files["Service"], dataDir: string, id: string, widget: string, placement: Placement) =>
  editInstances(files, dataDir, (all) => {
    const existing = all.find((i) => i.id === id)
    const { hidden: _, ...rest } = existing ?? {}
    const updated: Loose = {
      ...rest,
      id,
      widget,
      size: placement.size,
      position: placement.position ?? existing?.position ?? autoPosition(all.length)
    }
    return {
      instances: existing ? all.map((i) => (i === existing ? updated : i)) : [...all, updated],
      result: updated as Instance
    }
  })

/** Sets `hidden` on instance `id`; None when there's no such instance. */
export const hideInstance = (files: Files["Service"], dataDir: string, id: string) =>
  editInstances(files, dataDir, (all) => {
    const existing = all.find((i) => i.id === id)
    return existing
      ? { instances: all.map((i) => (i === existing ? { ...i, hidden: true } : i)), result: Option.some(existing as Instance) }
      : { instances: all, result: Option.none<Instance>() }
  })

/** Removes every instance of `widget`; returns their ids. */
export const removeInstancesOf = (files: Files["Service"], dataDir: string, widget: string) =>
  editInstances(files, dataDir, (all) => ({
    instances: all.filter((i) => i.widget !== widget),
    result: all.filter((i) => i.widget === widget).map((i) => String(i.id))
  }))

/** The instances in the file (none when it's missing). */
export const readInstanceList = (files: Files["Service"], dataDir: string) =>
  files.read(join(dataDir, "instances.json")).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed<ReadonlyArray<Instance>>([]),
      onSome: (t) => Effect.map(Schema.decodeUnknownEffect(InstancesJson)(t), (f) => f.instances)
    }))
  )
