/**
 * The surface data model: JSON Pointer (RFC 6901) reads and upserts, and the
 * v0.8 `contents` adjacency list → plain JSON.
 */
import { Predicate } from "effect"

export type Pointer = ReadonlyArray<string>

/** `/a/b~1c` → ["a", "b/c"]. A leading slash is optional (v0.8 writes `user`); `/` and "" are the root. */
export const parse = (path: string): Pointer =>
  path
    .split("/")
    .filter((s, i) => !(i === 0 && s === ""))
    .filter((s, i, all) => !(s === "" && i === all.length - 1))
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))

/** A path read in a scope: absolute paths start at the root, others at `base` (a template item). */
export const resolvePath = (base: Pointer, path: string): Pointer => {
  if (path.startsWith("/")) return parse(path)
  if (path === "" || path === ".") return base
  return [...base, ...parse(path)]
}

export const get = (data: unknown, pointer: Pointer): unknown => {
  let at = data
  for (const key of pointer) {
    if (Array.isArray(at)) {
      if (!/^\d+$/.test(key)) return undefined
      at = at[Number(key)]
    } else if (Predicate.isObject(at)) {
      at = Object.hasOwn(at, key) ? at[key] : undefined
    } else return undefined
  }
  return at
}

/**
 * The model with `value` at `pointer` (copied along the path, so inputs are
 * never mutated). Missing parents are created as objects; `-` appends to an
 * array. `undefined` (or `null`) deletes the key.
 */
export const set = (data: unknown, pointer: Pointer, value: unknown): unknown => {
  if (pointer.length === 0) return value === null || value === undefined ? {} : value
  const [key, ...rest] = pointer as [string, ...Array<string>]
  if (Array.isArray(data) && (/^\d+$/.test(key) || key === "-")) {
    const i = key === "-" ? data.length : Number(key)
    const copy = [...data]
    const next = set(copy[i], rest, value)
    if (rest.length === 0 && (value === null || value === undefined)) copy.splice(i, 1)
    else copy[i] = next
    return copy
  }
  const obj: Record<string, unknown> = Predicate.isObject(data) ? { ...data } : {}
  if (rest.length === 0 && (value === null || value === undefined)) {
    delete obj[key]
    return obj
  }
  obj[key] = set(obj[key], rest, value)
  return obj
}

/** v0.8 `dataModelUpdate.contents`: `[{ key, valueString | valueNumber | valueBoolean | valueMap }]` → an object. */
export const fromContents = (contents: ReadonlyArray<unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const entry of contents) {
    if (!Predicate.isObject(entry) || !Predicate.isString(entry.key)) continue
    if ("valueString" in entry) out[entry.key] = entry.valueString
    else if ("valueNumber" in entry) out[entry.key] = entry.valueNumber
    else if ("valueBoolean" in entry) out[entry.key] = entry.valueBoolean
    else if (Array.isArray(entry.valueMap)) out[entry.key] = fromContents(entry.valueMap)
  }
  return out
}
