/**
 * Widget-local state: the shared semantics every renderer implements.
 *
 * A widget declares a few variables (`Widget.state`), each with a small
 * finite domain: an integer range, a list of strings, or a boolean. Three IR
 * features read them:
 *
 *   Stack.when   { name, equals }  the stack is drawn only while name == equals
 *   List.page    { name, size }    only items [v × size, (v + 1) × size) are drawn
 *   SetState     { name, op, value? } an action: set / inc / dec / toggle
 *
 * Because every domain is finite, a surface can implement state in one of two
 * ways, and both give the same picture:
 *
 *  - **re-render**: keep the values, and on an action compute new ones with
 *    `apply` and draw `resolve(widget, values)` (SwiftUI, Raycast, WidgetKit).
 *  - **pre-render**: draw every branch once and switch between them with
 *    `domain` (web radio inputs, Adaptive Cards `Action.ToggleVisibility`).
 *
 * Surfaces without state (static snapshots) draw `resolve(widget)`: the
 * defaults, with state buttons removed.
 */
import { type Condition, type Node, type SetState, type StateValue, type StateVar, Widget } from "./Ir.ts"

export type Value = StateValue
export type Values = Readonly<Record<string, Value>>

/** Every value a variable can take, in order. */
export const domain = (v: StateVar): ReadonlyArray<Value> => {
  switch (v.type) {
    case "number":
      return Array.from({ length: v.max - v.min + 1 }, (_, i) => v.min + i)
    case "string":
      return v.options
    case "boolean":
      return [false, true]
  }
}

const find = (vars: ReadonlyArray<StateVar> | undefined, name: string) => vars?.find((v) => v.name === name)

/** Whether `value` is in the variable's domain. */
export const valid = (v: StateVar, value: unknown): value is Value =>
  v.type === "number"
    ? typeof value === "number" && Number.isInteger(value) && value >= v.min && value <= v.max
    : v.type === "string"
    ? typeof value === "string" && v.options.includes(value)
    : typeof value === "boolean"

/** The variables' defaults. */
export const defaults = (vars: ReadonlyArray<StateVar> | undefined): Values =>
  Object.fromEntries((vars ?? []).map((v) => [v.name, v.default]))

/**
 * Values for every declared variable: `values` where valid, otherwise the
 * default. Numbers out of bounds are clamped, so a page past the end of a
 * list that got shorter on refresh lands on the last page.
 */
export const normalize = (vars: ReadonlyArray<StateVar> | undefined, values: Values = {}): Values =>
  Object.fromEntries((vars ?? []).map((v) => {
    const x = values[v.name]
    if (v.type === "number" && typeof x === "number" && Number.isFinite(x)) {
      return [v.name, Math.min(v.max, Math.max(v.min, Math.round(x)))]
    }
    return [v.name, valid(v, x) ? x : v.default]
  }))

/** The value `action` gives its variable, or `undefined` if the variable or the value isn't valid. */
export const next = (vars: ReadonlyArray<StateVar> | undefined, current: Value | undefined, action: SetState): Value | undefined => {
  const v = find(vars, action.name)
  if (v === undefined) return undefined
  const cur = valid(v, current) ? current : v.default
  switch (action.op) {
    case "set":
      return valid(v, action.value) ? action.value : undefined
    case "inc":
    case "dec": {
      if (v.type === "number") {
        const n = (cur as number) + (action.op === "inc" ? 1 : -1)
        return Math.min(v.max, Math.max(v.min, n))
      }
      if (v.type === "string") {
        const i = v.options.indexOf(cur as string) + (action.op === "inc" ? 1 : -1)
        return v.options[Math.min(v.options.length - 1, Math.max(0, i))]
      }
      return action.op === "inc"
    }
    case "toggle":
      return v.type === "boolean" ? !cur : undefined
  }
}

/** New values after `action`. Unknown variables and invalid values leave the values unchanged. */
export const apply = (vars: ReadonlyArray<StateVar> | undefined, values: Values, action: SetState): Values => {
  const normal = normalize(vars, values)
  const value = next(vars, normal[action.name], action)
  return value === undefined ? normal : { ...normal, [action.name]: value }
}

/** Whether `action` would change nothing (at a bound, already set, unknown variable): draw it disabled. */
export const isNoop = (vars: ReadonlyArray<StateVar> | undefined, values: Values, action: SetState): boolean => {
  const normal = normalize(vars, values)
  const value = next(vars, normal[action.name], action)
  return value === undefined || value === normal[action.name]
}

/** Whether a condition holds. Conditions on undeclared variables never hold. */
export const holds = (vars: ReadonlyArray<StateVar> | undefined, values: Values, c: Condition): boolean =>
  find(vars, c.name) !== undefined && normalize(vars, values)[c.name] === c.equals

/** Items of a paged list on page `page`. */
export const pageSlice = <A>(items: ReadonlyArray<A>, page: number, size: number): ReadonlyArray<A> =>
  items.slice(page * size, (page + 1) * size)

/** Number of pages a list of `count` items has at `size` per page (at least 1). */
export const pageCount = (count: number, size: number) => Math.max(1, Math.ceil(count / size))

export interface ResolveOptions {
  /**
   * What to do with `SetState` buttons and list-item actions: "keep" them
   * (for surfaces that re-render on actions), or "drop" them (static
   * surfaces). Default "drop".
   */
  readonly actions?: "keep" | "drop"
}

/**
 * The widget as it looks with `values` (default: the defaults): `when`
 * stacks that don't hold are removed, paged lists are sliced, and the `state`
 * declaration and every `when`/`page` field are gone. The result has no state
 * left, so any renderer can draw it.
 */
export const resolve = (widget: Widget, values: Values = {}, options: ResolveOptions = {}): Widget => {
  if (!usesState(widget)) return widget
  const vars = widget.state
  const normal = normalize(vars, values)
  const keep = options.actions === "keep"
  const walk = (n: Node): Node | undefined => {
    switch (n._tag) {
      case "Stack": {
        if (n.when !== undefined && !holds(vars, normal, n.when)) return undefined
        const { when: _, ...rest } = n
        return { ...rest, children: n.children.flatMap((c) => walk(c) ?? []) }
      }
      case "List": {
        const page = n.page
        const items = page === undefined
          ? n.items
          : pageSlice(n.items, typeof normal[page.name] === "number" ? normal[page.name] as number : 0, page.size)
        return {
          _tag: "List",
          items: items.map((i) => {
            if (i.action?._tag !== "SetState" || keep) return i
            const { action: _, ...rest } = i
            return rest
          })
        }
      }
      case "Button":
        return n.action._tag === "SetState" && !keep ? undefined : n
      case "Raster": {
        const of = walk(n.of)
        return of === undefined ? undefined : { _tag: "Raster", of }
      }
      default:
        return n
    }
  }
  const root = walk(widget.root) ?? { _tag: "Stack", direction: "vertical", children: [] }
  const { state: _, ...rest } = widget
  return new Widget({ ...rest, root })
}

/** Whether the widget declares state or any node reads it. */
export const usesState = (widget: Widget): boolean => (widget.state?.length ?? 0) > 0 || nodeUsesState(widget.root)

const nodeUsesState = (n: Node): boolean => {
  switch (n._tag) {
    case "Stack":
      return n.when !== undefined || n.children.some(nodeUsesState)
    case "List":
      return n.page !== undefined || n.items.some((i) => i.action?._tag === "SetState")
    case "Button":
      return n.action._tag === "SetState"
    case "Raster":
      return nodeUsesState(n.of)
    default:
      return false
  }
}

/** Every condition and paging variable used under `node`, for renderers that pre-render branches. */
export const conditions = (node: Node): ReadonlyArray<Condition> => {
  switch (node._tag) {
    case "Stack":
      return [...(node.when ? [node.when] : []), ...node.children.flatMap(conditions)]
    case "Raster":
      return conditions(node.of)
    default:
      return []
  }
}
