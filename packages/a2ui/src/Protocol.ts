/**
 * A2UI agent → renderer messages, and the surfaces they build.
 *
 * Three wire dialects are read:
 *
 *   1.0 (current) / 0.9   createSurface, updateComponents, updateDataModel, deleteSurface
 *                         components are flat: { id, component: "Text", text, … }
 *   0.8 (deprecated)      surfaceUpdate, dataModelUpdate, beginRendering, deleteSurface
 *                         components are wrapped: { id, component: { Text: { … } } }
 *
 * Messages are decoded one at a time with Effect Schema, so one malformed
 * message is skipped without losing the rest of the stream. Messages that
 * don't change what is drawn (callRendererFunction, agentFunctionResponse)
 * are ignored.
 *
 * Spec: https://github.com/a2ui-project/a2ui/tree/main/specification
 */
import { Option, Predicate, Schema } from "effect"
import * as DataModel from "./DataModel.ts"
import type { Raw } from "./Json.ts"

export type Dialect = "0.8" | "0.9" | "1.0"

/** A component, with v0.8's wrapper removed: `props` holds its own properties. */
export interface Component {
  readonly id: string
  readonly type: string
  readonly props: Readonly<Record<string, unknown>>
}

export interface Surface {
  readonly id: string
  readonly dialect: Dialect
  readonly components: Map<string, Component>
  data: unknown
  /** The root component id: "root", or v0.8's `beginRendering.root`. */
  root: string
}

const decodeAs = <S extends Schema.Top>(schema: S) => Schema.decodeUnknownOption(schema as any) as (u: unknown) => Option.Option<S["Type"]>

const Envelope = decodeAs(Schema.Struct({
  version: Schema.optionalKey(Schema.Unknown),
  createSurface: Schema.optionalKey(Schema.Unknown),
  updateComponents: Schema.optionalKey(Schema.Unknown),
  updateDataModel: Schema.optionalKey(Schema.Unknown),
  deleteSurface: Schema.optionalKey(Schema.Unknown),
  surfaceUpdate: Schema.optionalKey(Schema.Unknown),
  dataModelUpdate: Schema.optionalKey(Schema.Unknown),
  beginRendering: Schema.optionalKey(Schema.Unknown),
  callRendererFunction: Schema.optionalKey(Schema.Unknown),
  agentFunctionResponse: Schema.optionalKey(Schema.Unknown),
  callFunction: Schema.optionalKey(Schema.Unknown)
}))

const SurfaceId = Schema.String
const CreateSurface = decodeAs(Schema.Struct({
  surfaceId: SurfaceId,
  components: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  dataModel: Schema.optionalKey(Schema.Unknown)
}))
const UpdateComponents = decodeAs(Schema.Struct({ surfaceId: SurfaceId, components: Schema.Array(Schema.Unknown) }))
const UpdateDataModel = decodeAs(Schema.Struct({
  surfaceId: SurfaceId,
  path: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Unknown)
}))
const DeleteSurface = decodeAs(Schema.Struct({ surfaceId: SurfaceId }))
const DataModelUpdate = decodeAs(Schema.Struct({
  surfaceId: SurfaceId,
  path: Schema.optionalKey(Schema.String),
  contents: Schema.Array(Schema.Unknown)
}))
const BeginRendering = decodeAs(Schema.Struct({ surfaceId: SurfaceId, root: Schema.String }))

const FlatComponent = decodeAs(Schema.Struct({ id: Schema.String, component: Schema.String }))
const WrappedComponent = decodeAs(Schema.Struct({
  id: Schema.String,
  weight: Schema.optionalKey(Schema.Number),
  component: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))
}))

export interface Stream {
  /** Live surfaces, in creation order. */
  readonly surfaces: Map<string, Surface>
  /** Surfaces removed by deleteSurface. */
  readonly deleted: Set<string>
}

const component = (dialect: Dialect, raw: unknown): Component | undefined => {
  if (dialect === "0.8") {
    const c = WrappedComponent(raw)
    if (Option.isNone(c)) return undefined
    const entries = Object.entries(c.value.component)
    if (entries.length !== 1) return undefined
    const [type, props] = entries[0]!
    return { id: c.value.id, type, props }
  }
  const c = FlatComponent(raw)
  return Option.isNone(c) ? undefined : { id: c.value.id, type: c.value.component, props: raw as Record<string, unknown> }
}

const dialectOf = (version: unknown, warn: (m: string) => void): Dialect => {
  if (version === undefined) return "1.0"
  const v = String(version).replace(/^v/, "")
  if (v === "1.0" || v === "1" || v === "0.10") return "1.0"
  if (v === "0.9" || v === "0.9.1") return "0.9"
  if (v === "0.8") return "0.8"
  warn(`Unknown A2UI version ${JSON.stringify(version)}, read as 1.0`)
  return "1.0"
}

/**
 * Applies the messages in order. `warn` gets one line per message or
 * component that was skipped. A message still being streamed (incomplete) never creates a
 * surface implicitly, because its surfaceId may be cut off.
 */
export const apply = (raws: ReadonlyArray<Raw>, warn: (m: string) => void): Stream => {
  const surfaces = new Map<string, Surface>()
  const deleted = new Set<string>()
  const create = (id: string, dialect: Dialect): Surface => {
    deleted.delete(id)
    const s: Surface = { id, dialect, components: new Map(), data: {}, root: "root" }
    surfaces.set(id, s)
    return s
  }
  const target = (id: string, dialect: Dialect, complete: boolean): Surface | undefined =>
    surfaces.get(id) ?? (complete ? create(id, dialect) : undefined)
  const addComponents = (s: Surface, list: ReadonlyArray<unknown>) => {
    for (const raw of list) {
      const c = component(s.dialect, raw)
      if (c === undefined) warn(`Skipped a malformed component in surface "${s.id}"`)
      else s.components.set(c.id, c)
    }
  }

  raws.forEach(({ complete, value }, n) => {
    const say = (m: string) => warn(`Message ${n + 1}: ${m}`)
    const env = Envelope(value)
    if (Option.isNone(env) || !Predicate.isObject(value)) return say("not an object")
    const e = env.value
    if (e.createSurface !== undefined) {
      const m = CreateSurface(e.createSurface)
      if (Option.isNone(m)) return say("malformed createSurface")
      const s = create(m.value.surfaceId, dialectOf(e.version, say))
      if (m.value.dataModel !== undefined) s.data = m.value.dataModel
      if (m.value.components) addComponents(s, m.value.components)
      return
    }
    if (e.updateComponents !== undefined) {
      const m = UpdateComponents(e.updateComponents)
      if (Option.isNone(m)) return say("malformed updateComponents")
      const s = target(m.value.surfaceId, dialectOf(e.version, say), complete)
      if (s) addComponents(s, m.value.components)
      return
    }
    if (e.updateDataModel !== undefined) {
      const m = UpdateDataModel(e.updateDataModel)
      if (Option.isNone(m)) return say("malformed updateDataModel")
      const s = target(m.value.surfaceId, dialectOf(e.version, say), complete)
      if (s) s.data = DataModel.set(s.data, DataModel.parse(m.value.path ?? "/"), m.value.value)
      return
    }
    if (e.surfaceUpdate !== undefined) {
      const m = UpdateComponents(e.surfaceUpdate)
      if (Option.isNone(m)) return say("malformed surfaceUpdate")
      const s = target(m.value.surfaceId, "0.8", complete)
      if (s) addComponents(s, m.value.components)
      return
    }
    if (e.dataModelUpdate !== undefined) {
      const m = DataModelUpdate(e.dataModelUpdate)
      if (Option.isNone(m)) return say("malformed dataModelUpdate")
      const s = target(m.value.surfaceId, "0.8", complete)
      if (s) s.data = DataModel.set(s.data, DataModel.parse(m.value.path ?? "/"), DataModel.fromContents(m.value.contents))
      return
    }
    if (e.beginRendering !== undefined) {
      const m = BeginRendering(e.beginRendering)
      if (Option.isNone(m)) return say("malformed beginRendering")
      const s = target(m.value.surfaceId, "0.8", complete)
      if (s) s.root = m.value.root
      return
    }
    if (e.deleteSurface !== undefined) {
      const m = DeleteSurface(e.deleteSurface)
      if (Option.isNone(m)) return say("malformed deleteSurface")
      if (complete && surfaces.delete(m.value.surfaceId)) deleted.add(m.value.surfaceId)
      return
    }
    if (e.callRendererFunction !== undefined || e.agentFunctionResponse !== undefined || e.callFunction !== undefined) return
    say("not an A2UI message")
  })
  return { surfaces, deleted }
}
