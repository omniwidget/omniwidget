/**
 * The template engine for declarative widgets: data + HTML dialect template →
 * plain HTML dialect. Tiny, deterministic, no eval.
 *
 *   {{path}}                     a value, HTML-escaped (there is no raw output)
 *   {{path | fmt | fmt:arg}}     pure formatters, applied left to right
 *   data-each="path"             repeat the element once per array item; inside,
 *                                paths look in the item first, then outwards;
 *                                `this` is the item, `@index` its position (0-based)
 *   data-limit="3"               with data-each: at most this many items
 *   data-if="path" / "!path"     keep the element only if the value is truthy / falsy
 *
 * Formatters: time, date, datetime, relative, number[:decimals],
 * percent[:decimals], upper, lower, length, truncate:n, default:text.
 *
 * Safety rules, applied while rendering (agent-written templates, untrusted data):
 *  - interpolated text and attribute values are escaped by the serializer
 *  - `<script>` and `<style>` contents are never interpolated
 *  - `data-run`, `style` and `on*` attributes are never interpolated: an
 *    attribute there that contains `{{` is dropped
 *  - URL attributes (`href`, `data-href`, `src`) only take a whole value from
 *    data (`href="{{url}}"`), never data spliced into a URL, and only http(s)
 *    (or mailto for links); anything else drops the attribute
 *
 * Missing data renders as empty text; a `data-each` over a missing or
 * non-array value repeats zero times. Incomplete `{{…` at the end of a
 * streaming document renders as nothing.
 */
import render from "dom-serializer"
import { type ChildNode, Element, isTag, isText, Text } from "domhandler"
import { parseDocument } from "htmlparser2"
import { Predicate } from "effect"

export interface Options {
  /** Milliseconds since the epoch, for `relative`. Default: `Date.now()`. */
  readonly now?: number | undefined
  /** IANA time zone for `time`, `date` and `datetime`. Default: the system's. */
  readonly timeZone?: string | undefined
  /** BCP 47 locale for numbers and dates. Default `en-US`. */
  readonly locale?: string | undefined
}

export const FORMATTERS = [
  "time",
  "date",
  "datetime",
  "relative",
  "number",
  "percent",
  "upper",
  "lower",
  "length",
  "truncate",
  "default"
] as const
export type Formatter = typeof FORMATTERS[number]

const NO_INTERPOLATION = new Set(["data-run", "style"])
const URL_ATTRS = new Set(["href", "data-href", "src"])
const RAW_TEXT = new Set(["script", "style"])
const EXPR = /\{\{([^{}]*)\}\}/g
const WHOLE = /^\s*\{\{([^{}]*)\}\}\s*$/

interface Scope {
  readonly value: unknown
  readonly index?: number
}

// ── values ──────────────────────────────────────────────────────────────────

const lookupIn = (value: unknown, segments: ReadonlyArray<string>): unknown => {
  let v = value
  for (const s of segments) {
    if (Array.isArray(v) && /^\d+$/.test(s)) v = v[Number(s)]
    else if (Predicate.isObject(v) && !Array.isArray(v) && Object.hasOwn(v, s)) v = (v as Record<string, unknown>)[s]
    else return undefined
  }
  return v
}

/** Resolves `a.b.0.c`, `this`, `this.x` and `@index` against the scope chain (innermost first). */
export const lookup = (path: string, scopes: ReadonlyArray<Scope>): unknown => {
  const p = path.trim()
  if (p === "") return undefined
  const inner = scopes[scopes.length - 1]
  if (p === "@index") return inner?.index
  if (p === "this" || p === ".") return inner?.value
  const segments = p.split(".")
  if (segments[0] === "this") return lookupIn(inner?.value, segments.slice(1))
  for (let i = scopes.length - 1; i >= 0; i--) {
    const v = scopes[i]!.value
    if (Predicate.isObject(v) && !Array.isArray(v) && Object.hasOwn(v, segments[0]!)) return lookupIn(v, segments)
  }
  return undefined
}

/** Follows a `select` path (`items`, `data.0.current`) into a value. Empty selects everything. */
export const select = (value: unknown, path: string | undefined): unknown =>
  path === undefined || path.trim() === "" ? value : lookupIn(value, path.trim().split("."))

export const truthy = (v: unknown): boolean =>
  Array.isArray(v) ? v.length > 0 : Predicate.isObject(v) ? Object.keys(v).length > 0 : v !== undefined && v !== null && v !== false && v !== 0 && v !== ""

export const toText = (v: unknown): string => {
  if (v === undefined || v === null) return ""
  if (typeof v === "string") return v
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : ""
  if (typeof v === "boolean") return v ? "true" : "false"
  if (Array.isArray(v)) return v.filter((x) => !Predicate.isObject(x)).map(toText).join(", ")
  return ""
}

// ── formatters ──────────────────────────────────────────────────────────────

/** ISO strings, epoch milliseconds, or epoch seconds (numbers below 10^11). */
export const toMillis = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return Math.abs(v) < 1e11 ? v * 1000 : v
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v)
    if (Number.isFinite(n)) return toMillis(n)
    const t = Date.parse(v)
    return Number.isFinite(t) ? t : undefined
  }
  return undefined
}

const toNumber = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

const decimals = (arg: string | undefined, fallback: number) => {
  const n = Number(arg)
  return arg !== undefined && Number.isInteger(n) && n >= 0 && n <= 6 ? n : fallback
}

const dateFormat = (options: Options, parts: Intl.DateTimeFormatOptions) => (v: unknown) => {
  const ms = toMillis(v)
  if (ms === undefined) return ""
  try {
    return new Intl.DateTimeFormat(options.locale ?? "en-US", {
      ...parts,
      ...(options.timeZone ? { timeZone: options.timeZone } : {})
    }).format(ms).replace(/[\u202f\u00a0]/g, " ")
  } catch {
    return ""
  }
}

const relative = (options: Options) => (v: unknown) => {
  const ms = toMillis(v)
  if (ms === undefined) return ""
  const diff = (ms - (options.now ?? Date.now())) / 1000
  const abs = Math.abs(diff)
  const rtf = new Intl.RelativeTimeFormat(options.locale ?? "en-US", { numeric: "auto", style: "short" })
  if (abs < 45) return rtf.format(0, "second")
  if (abs < 45 * 60) return rtf.format(Math.round(diff / 60), "minute")
  if (abs < 22 * 3600) return rtf.format(Math.round(diff / 3600), "hour")
  if (abs < 26 * 86400) return rtf.format(Math.round(diff / 86400), "day")
  if (abs < 320 * 86400) return rtf.format(Math.round(diff / (30 * 86400)), "month")
  return rtf.format(Math.round(diff / (365 * 86400)), "year")
}

/** Applies one formatter. Unknown formatters pass the value through. */
export const format = (name: string, arg: string | undefined, v: unknown, options: Options = {}): unknown => {
  switch (name as Formatter) {
    case "time":
      return dateFormat(options, { hour: "numeric", minute: "2-digit" })(v)
    case "date":
      return dateFormat(options, { month: "short", day: "numeric" })(v)
    case "datetime":
      return dateFormat(options, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })(v)
    case "relative":
      return relative(options)(v)
    case "number": {
      const n = toNumber(v)
      const d = decimals(arg, 2)
      return n === undefined
        ? ""
        : new Intl.NumberFormat(options.locale ?? "en-US", { maximumFractionDigits: d, minimumFractionDigits: arg === undefined ? 0 : d }).format(n)
    }
    case "percent": {
      const n = toNumber(v)
      const d = decimals(arg, 0)
      return n === undefined
        ? ""
        : new Intl.NumberFormat(options.locale ?? "en-US", { style: "percent", maximumFractionDigits: d, minimumFractionDigits: d }).format(n)
    }
    case "upper":
      return toText(v).toUpperCase()
    case "lower":
      return toText(v).toLowerCase()
    case "length":
      return Array.isArray(v) ? v.length : typeof v === "string" ? v.length : Predicate.isObject(v) ? Object.keys(v).length : 0
    case "truncate": {
      const max = Number(arg)
      const n = Number.isInteger(max) && max > 0 ? max : 40
      const s = toText(v)
      return s.length > n ? `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…` : s
    }
    case "default":
      return truthy(v) || v === 0 ? v : arg ?? ""
    default:
      return v
  }
}

// ── expressions ─────────────────────────────────────────────────────────────

export interface Expression {
  readonly path: string
  readonly formatters: ReadonlyArray<{ readonly name: string; readonly arg?: string }>
}

const unquote = (s: string) => {
  const t = s.trim()
  return t.length >= 2 && (t[0] === "\"" || t[0] === "'") && t.at(-1) === t[0] ? t.slice(1, -1) : t
}

/** `path | fmt | fmt:arg` → its parts. Quoted args may contain `|` and `:`. */
export const parseExpression = (source: string): Expression => {
  const parts: Array<string> = []
  let current = ""
  let quote: string | undefined
  for (const ch of source) {
    if (quote) {
      if (ch === quote) quote = undefined
      current += ch
    } else if (ch === "\"" || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === "|") {
      parts.push(current)
      current = ""
    } else current += ch
  }
  parts.push(current)
  const [path = "", ...rest] = parts
  return {
    path: path.trim(),
    formatters: rest.map((f) => {
      const i = f.indexOf(":")
      return i < 0 ? { name: f.trim() } : { name: f.slice(0, i).trim(), arg: unquote(f.slice(i + 1)) }
    })
  }
}

export const evaluate = (source: string, scopes: ReadonlyArray<Scope>, options: Options = {}): unknown => {
  const expr = parseExpression(source)
  return expr.formatters.reduce((v, f) => format(f.name, f.arg, v, options), lookup(expr.path, scopes))
}

/** Interpolates every `{{…}}` in a string; an unterminated `{{` at the end renders as nothing. */
export const interpolate = (text: string, scopes: ReadonlyArray<Scope>, options: Options = {}): string =>
  text.replace(EXPR, (_, src: string) => toText(evaluate(src, scopes, options))).replace(/\{\{[^}]*\}?$/, "")

const safeUrl = (url: string, attr: string) =>
  attr === "src" ? /^https?:\/\//i.test(url) : /^(https?:\/\/|mailto:)/i.test(url)

/** The rendered value of one attribute, or `undefined` to drop it. */
const renderAttr = (name: string, value: string, scopes: ReadonlyArray<Scope>, options: Options): string | undefined => {
  if (!value.includes("{{")) return value
  if (NO_INTERPOLATION.has(name) || name.startsWith("on")) return undefined
  if (URL_ATTRS.has(name)) {
    const whole = WHOLE.exec(value)
    if (!whole) return undefined
    const url = toText(evaluate(whole[1]!, scopes, options)).trim()
    return url !== "" && safeUrl(url, name) ? url : undefined
  }
  return interpolate(value, scopes, options)
}

// ── rendering ───────────────────────────────────────────────────────────────

const renderNodes = (nodes: ReadonlyArray<ChildNode>, scopes: ReadonlyArray<Scope>, options: Options): Array<ChildNode> =>
  nodes.flatMap((node) => renderNode(node, scopes, options))

const renderElement = (el: Element, scopes: ReadonlyArray<Scope>, options: Options): Element => {
  const attribs: Record<string, string> = {}
  for (const [name, value] of Object.entries(el.attribs)) {
    if (name === "data-each" || name === "data-if" || name === "data-limit") continue
    const v = renderAttr(name, value, scopes, options)
    if (v !== undefined) attribs[name] = v
  }
  const children = RAW_TEXT.has(el.name) ? el.children.map((c) => c.cloneNode(true)) : renderNodes(el.children, scopes, options)
  return new Element(el.name, attribs, children, el.type)
}

const renderNode = (node: ChildNode, scopes: ReadonlyArray<Scope>, options: Options): ReadonlyArray<ChildNode> => {
  if (isText(node)) {
    const text = interpolate(node.data, scopes, options)
    return text === "" ? [] : [new Text(text)]
  }
  if (!isTag(node)) return []
  const el = node
  if (el.name === "ow-data") return []
  const cond = el.attribs["data-if"]
  if (cond !== undefined) {
    const negate = cond.trim().startsWith("!")
    const ok = truthy(lookup(cond.trim().replace(/^!/, ""), scopes))
    if (ok === negate) return []
  }
  const each = el.attribs["data-each"]
  if (each !== undefined) {
    const items = lookup(each, scopes)
    if (!Array.isArray(items)) return []
    const limit = Number(el.attribs["data-limit"])
    const shown = Number.isInteger(limit) && limit >= 0 ? items.slice(0, limit) : items
    return shown.map((value, index) => renderElement(el, [...scopes, { value, index }], options))
  }
  return [renderElement(el, scopes, options)]
}

const parse = (html: string) =>
  parseDocument(html, { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true })

/** Applies `data` to a template and returns plain HTML dialect, with `<ow-data>` removed. */
export const renderTemplate = (html: string, data: unknown, options: Options = {}): string =>
  render(renderNodes(parse(html).children, [{ value: data }], options), { encodeEntities: "utf8" })

/** Whether a document uses any template syntax (`{{`, `data-each`, `data-if`, `<ow-data>`). */
export const isTemplate = (html: string): boolean => /\{\{|data-each=|data-if=|<ow-data[\s>]/i.test(html)

/** Problems an author probably wants to fix: unknown formatters, unsafe interpolation. */
export const check = (html: string, names: ReadonlyArray<string> = []): ReadonlyArray<string> => {
  const warnings = new Set<string>()
  const known = new Set<string>(FORMATTERS)
  const roots = new Set([...names, "this", "@index", "$now", "$status"])
  const checkExpr = (src: string, scoped: boolean) => {
    const expr = parseExpression(src)
    for (const f of expr.formatters) {
      if (!known.has(f.name)) warnings.add(`Unknown formatter "${f.name}" in {{${src.trim()}}}; known: ${FORMATTERS.join(", ")}.`)
    }
    const root = expr.path.split(".")[0] ?? ""
    if (!scoped && root !== "" && !roots.has(root)) {
      warnings.add(`{{${src.trim()}}} refers to "${root}", which no <ow-data name="…"> defines.`)
    }
  }
  const visit = (node: ChildNode, scoped: boolean): void => {
    if (isText(node)) {
      for (const m of node.data.matchAll(EXPR)) checkExpr(m[1]!, scoped)
      return
    }
    if (!isTag(node) || node.name === "ow-data") return
    const each = node.attribs["data-each"]
    if (each !== undefined && !scoped) {
      const root = each.trim().split(".")[0] ?? ""
      if (!roots.has(root)) warnings.add(`data-each="${each}" refers to "${root}", which no <ow-data name="…"> defines.`)
    }
    const inner = scoped || each !== undefined
    for (const [name, value] of Object.entries(node.attribs)) {
      if (!value.includes("{{")) continue
      if (NO_INTERPOLATION.has(name) || name.startsWith("on")) {
        warnings.add(`${name}="${value}" can't use {{…}}: data never reaches commands, styles or handlers. The attribute is dropped.`)
      } else if (URL_ATTRS.has(name) && !WHOLE.test(value)) {
        warnings.add(`${name}="${value}" splices data into a URL; URL attributes only take a whole value ({{url}}) that is an http(s) URL. The attribute is dropped.`)
      }
      for (const m of value.matchAll(EXPR)) checkExpr(m[1]!, inner)
    }
    if (!RAW_TEXT.has(node.name)) node.children.forEach((c) => visit(c, inner))
  }
  parse(html).children.forEach((c) => visit(c, false))
  return [...warnings]
}
