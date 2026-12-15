/**
 * Dynamic values, resolved at decode time against the surface data model.
 *
 *   1.0    "x" | 1 | true | { "@path": "/a" } | { "@call": "formatString", "args": { … } }
 *   0.9    the same, with `path` and `call`
 *   0.8    { "literalString": "x" } | { "path": "/a" } | both (the literal is the default)
 *
 * Relative paths (no leading `/`) resolve against the current template item.
 * Functions of the basic catalog that produce display values are evaluated:
 * formatString (with `${…}` paths and nested calls), formatNumber,
 * formatCurrency, formatDate, pluralize, @index, and, or, not. Numbers and
 * dates are formatted with `Intl` in a fixed locale and time zone (options),
 * so a decode gives the same widget everywhere.
 */
import { DateTime, Option, Predicate } from "effect"
import * as DataModel from "./DataModel.ts"
import type { Dialect } from "./Protocol.ts"

export interface Env {
  readonly data: unknown
  readonly dialect: Dialect
  readonly locale: string
  readonly timeZone: string
  readonly warn: (message: string) => void
}

export interface Scope {
  /** The template item this scope is in (the root for none). */
  readonly base: DataModel.Pointer
  /** Index of the innermost template item, for `@index`. */
  readonly index: number | undefined
}

export const ROOT: Scope = { base: [], index: undefined }

export const lookup = (env: Env, scope: Scope, path: string): unknown =>
  DataModel.get(env.data, DataModel.resolvePath(scope.base, path))

const LITERALS = ["literalString", "literalNumber", "literalBoolean", "literalArray"] as const

/** A binding's path, if `v` is a data binding in this dialect. */
export const bindingPath = (env: Env, v: unknown): string | undefined => {
  if (!Predicate.isObject(v)) return undefined
  const p = env.dialect === "1.0" ? v["@path"] : v.path
  if (!Predicate.isString(p)) return undefined
  if (env.dialect === "0.9" && Object.keys(v).length !== 1) return undefined
  return p
}

export const resolve = (env: Env, scope: Scope, v: unknown): unknown => {
  if (!Predicate.isObject(v)) return v
  if (env.dialect === "0.8") {
    const fromPath = Predicate.isString(v.path) ? lookup(env, scope, v.path) : undefined
    if (fromPath !== undefined) return fromPath
    for (const k of LITERALS) if (k in v) return v[k]
    return Predicate.isString(v.path) ? undefined : v
  }
  const path = bindingPath(env, v)
  if (path !== undefined) return lookup(env, scope, path)
  const call = env.dialect === "1.0" ? v["@call"] : v.call
  if (Predicate.isString(call)) return callFunction(env, scope, call, jsonArgs(env, scope, Predicate.isObject(v.args) ? v.args : {}))
  return v
}

/** A2UI's type conversion: null/undefined → "", objects and arrays → JSON. */
export const toText = (v: unknown): string =>
  v === undefined || v === null
    ? ""
    : Predicate.isString(v)
    ? v
    : Predicate.isNumber(v) || Predicate.isBoolean(v)
    ? String(v)
    : JSON.stringify(v)

export const text = (env: Env, scope: Scope, v: unknown): string => toText(resolve(env, scope, v))

const toNumber = (v: unknown): number | undefined => {
  const n = Predicate.isNumber(v) ? v : Predicate.isString(v) && v.trim() !== "" ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

const toBoolean = (v: unknown): boolean =>
  Predicate.isObject(v) && "valid" in v ? v.valid === true : Predicate.isString(v) ? v !== "" && v !== "false" : Boolean(v)

// ---------------------------------------------------------------------------
// Functions

const fractionDigits = (decimals: number | undefined) =>
  decimals === undefined ? {} : { minimumFractionDigits: decimals, maximumFractionDigits: decimals }

/** Function arguments: dynamic values from JSON, or values already evaluated inside `${…}`. */
interface Args {
  readonly get: (key: string) => unknown
  readonly has: (key: string) => boolean
  /** Evaluates one element of a list argument. */
  readonly item: (value: unknown) => unknown
}

const jsonArgs = (env: Env, scope: Scope, args: Readonly<Record<string, unknown>>): Args => ({
  get: (k) => resolve(env, scope, args[k]),
  has: (k) => args[k] !== undefined,
  item: (x) => resolve(env, scope, x)
})

const valueArgs = (values: Readonly<Record<string, unknown>>): Args => ({
  get: (k) => values[k],
  has: (k) => values[k] !== undefined,
  item: (x) => x
})

const callFunction = (env: Env, scope: Scope, name: string, args: Args): unknown => {
  const arg = args.get
  const grouping = () => (args.has("grouping") ? toBoolean(arg("grouping")) : true)
  const decimals = () => {
    const d = toNumber(arg("decimals"))
    return d === undefined ? undefined : Math.max(0, Math.min(20, Math.round(d)))
  }
  switch (name) {
    case "formatString":
      return interpolate(env, scope, toText(arg("value")))
    case "formatNumber": {
      const n = toNumber(arg("value"))
      if (n === undefined) return ""
      return new Intl.NumberFormat(env.locale, { useGrouping: grouping(), ...fractionDigits(decimals()) }).format(n)
    }
    case "formatCurrency": {
      const n = toNumber(arg("value"))
      if (n === undefined) return ""
      const currency = toText(arg("currency")) || "USD"
      try {
        return new Intl.NumberFormat(env.locale, { style: "currency", currency, useGrouping: grouping(), ...fractionDigits(decimals()) }).format(n)
      } catch {
        env.warn(`formatCurrency: unknown currency ${JSON.stringify(currency)}`)
        return `${new Intl.NumberFormat(env.locale).format(n)} ${currency}`
      }
    }
    case "formatDate":
      return formatDate(env, arg("value"), toText(arg("format")))
    case "pluralize": {
      const n = toNumber(arg("value")) ?? 0
      const category = n === 0 && args.has("zero") ? "zero" : new Intl.PluralRules(env.locale).select(n)
      return toText(args.has(category) ? arg(category) : arg("other"))
    }
    case "@index": {
      if (scope.index === undefined) {
        env.warn("@index used outside a list template")
        return undefined
      }
      return scope.index + (toNumber(arg("offset")) ?? 0)
    }
    case "and":
    case "or": {
      const list = arg("values")
      const values = Array.isArray(list) ? list.map((x) => toBoolean(args.item(x))) : []
      return name === "and" ? values.every(Boolean) : values.some(Boolean)
    }
    case "not":
      return !toBoolean(arg("value"))
    default:
      env.warn(`Function ${name} is not supported; its value is left empty`)
      return undefined
  }
}

// ---------------------------------------------------------------------------
// formatDate: Unicode TR35 patterns (the tokens the basic catalog documents)

const datePart = (env: Env, ms: number, options: Intl.DateTimeFormatOptions, type: Intl.DateTimeFormatPartTypes) =>
  new Intl.DateTimeFormat(env.locale, { timeZone: env.timeZone, ...options }).formatToParts(ms).find((p) => p.type === type)?.value ?? ""

const pad = (n: string, width: number) => n.padStart(width, "0")

export const formatDate = (env: Env, value: unknown, pattern: string): string => {
  const parsed = Predicate.isString(value) || Predicate.isNumber(value) ? DateTime.make(value) : Option.none()
  if (Option.isNone(parsed)) return toText(value)
  const ms = DateTime.toEpochMillis(parsed.value)
  const num = (o: Intl.DateTimeFormatOptions, t: Intl.DateTimeFormatPartTypes) => String(Number(datePart(env, ms, o, t)))
  return pattern.replace(/'([^']*)'|y+|Y+|M+|L+|d+|E+|H+|h+|m+|s+|a+/g, (token, quoted: string | undefined) => {
    if (quoted !== undefined) return quoted === "" ? "'" : quoted
    const n = token.length
    switch (token[0]) {
      case "y":
      case "Y": {
        const year = num({ year: "numeric" }, "year")
        return n === 2 ? pad(year, 2).slice(-2) : pad(year, n)
      }
      case "M":
      case "L":
        return n >= 4
          ? datePart(env, ms, { month: "long" }, "month")
          : n === 3
          ? datePart(env, ms, { month: "short" }, "month")
          : pad(num({ month: "numeric" }, "month"), n)
      case "d":
        return pad(num({ day: "numeric" }, "day"), n)
      case "E":
        return datePart(env, ms, { weekday: n >= 4 ? "long" : "short" }, "weekday")
      case "H":
        return pad(num({ hour: "numeric", hourCycle: "h23" }, "hour"), n)
      case "h":
        return pad(num({ hour: "numeric", hourCycle: "h12" }, "hour"), n)
      case "m":
        return pad(num({ minute: "numeric" }, "minute"), n)
      case "s":
        return pad(num({ second: "numeric" }, "second"), n)
      default:
        return datePart(env, ms, { hour: "numeric", hourCycle: "h12" }, "dayPeriod")
    }
  })
}

// ---------------------------------------------------------------------------
// formatString: `${/path}`, `${rel/path}`, `${fn(key: value, …)}`, nesting, `\${`

class Cursor {
  i = 0
  constructor(readonly s: string) {}
  peek(k = 0) {
    return this.s[this.i + k]
  }
  ws() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++
  }
  eat(c: string) {
    this.ws()
    if (this.s.startsWith(c, this.i)) {
      this.i += c.length
      return true
    }
    return false
  }
}

const TOKEN = /[^\s(){},:'"$]/

/** Parses and evaluates the expression after `${`, up to and including its `}`. */
const expression = (env: Env, scope: Scope, c: Cursor): unknown => {
  c.ws()
  let value: unknown
  if (c.peek() === "$" && c.peek(1) === "{") {
    c.i += 2
    value = expression(env, scope, c)
  } else {
    const start = c.i
    while (c.i < c.s.length && TOKEN.test(c.s[c.i]!)) c.i++
    const token = c.s.slice(start, c.i)
    if (c.eat("(")) {
      const args: Record<string, unknown> = {}
      while (!c.eat(")")) {
        if (c.i >= c.s.length) throw new Error("unclosed call")
        c.ws()
        const keyStart = c.i
        while (c.i < c.s.length && TOKEN.test(c.s[c.i]!)) c.i++
        const key = c.s.slice(keyStart, c.i)
        if (!c.eat(":")) throw new Error("expected ':'")
        args[key] = argument(env, scope, c)
        c.eat(",")
      }
      value = callFunction(env, scope, token, valueArgs(args))
    } else {
      if (token === "") throw new Error("empty expression")
      value = lookup(env, scope, token)
    }
  }
  if (!c.eat("}")) throw new Error("expected '}'")
  return value
}

const argument = (env: Env, scope: Scope, c: Cursor): unknown => {
  c.ws()
  const q = c.peek()
  if (q === "'" || q === "\"") {
    let out = ""
    c.i++
    while (c.i < c.s.length && c.peek() !== q) {
      if (c.peek() === "\\" && c.i + 1 < c.s.length) c.i++
      out += c.s[c.i++]
    }
    c.i++
    return out
  }
  if (q === "$" && c.peek(1) === "{") {
    c.i += 2
    return expression(env, scope, c)
  }
  const start = c.i
  while (c.i < c.s.length && TOKEN.test(c.s[c.i]!)) c.i++
  const raw = c.s.slice(start, c.i)
  if (raw === "true" || raw === "false") return raw === "true"
  if (raw === "null") return null
  const n = Number(raw)
  if (raw !== "" && Number.isFinite(n)) return n
  return lookup(env, scope, raw)
}

export const interpolate = (env: Env, scope: Scope, template: string): string => {
  let out = ""
  let i = 0
  while (i < template.length) {
    if (template.startsWith("\\${", i)) {
      out += "${"
      i += 3
      continue
    }
    if (template.startsWith("${", i)) {
      const c = new Cursor(template)
      c.i = i + 2
      try {
        out += toText(expression(env, scope, c))
        i = c.i
        continue
      } catch {
        env.warn(`formatString: could not read the expression at ${JSON.stringify(template.slice(i, i + 40))}`)
      }
    }
    out += template[i]
    i++
  }
  return out
}
