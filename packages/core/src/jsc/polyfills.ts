/**
 * The web APIs the declarative engine needs that a bare JavaScriptCore context
 * (JSContext on iOS) doesn't have. Each is installed only when missing, so the
 * same bundle also runs in Bun or a browser.
 *
 * The host provides the parts that need the OS, before the bundle runs:
 *
 *   __owNative.fetch(url, method, headersJson, timeoutMs, done)
 *       done(error: string | null, status, headersJson, bodyText, finalUrl)
 *   setTimeout(fn, ms) / clearTimeout(id)
 *   __owNative.log(message)                       (optional)
 *
 * Everything here is small and only as complete as Effect's HttpClient,
 * Schema, htmlparser2 and the template engine need: absolute http(s) URLs,
 * UTF-8 text bodies, GET requests.
 */

interface NativeBridge {
  readonly fetch: (
    url: string,
    method: string,
    headersJson: string,
    timeoutMs: number,
    done: (error: string | null, status: number, headersJson: string, body: string, finalUrl: string) => void
  ) => void
  readonly log?: (message: string) => void
}

const g = globalThis as any
const native = (): NativeBridge | undefined => g.__owNative

const define = (name: string, value: unknown) => {
  if (typeof g[name] === "undefined") {
    Object.defineProperty(g, name, { value, writable: true, configurable: true, enumerable: false })
  }
}

// ── console, timers, performance ─────────────────────────────────────────────

if (typeof g.console === "undefined") {
  const log = (...args: Array<unknown>) =>
    native()?.log?.(args.map((a) => (typeof a === "string" ? a : safeString(a))).join(" "))
  define("console", { log, info: log, warn: log, error: log, debug: log, trace: log, group: log, groupEnd: () => {} })
}

function safeString(v: unknown): string {
  try {
    return v instanceof Error ? `${v.name}: ${v.message}` : JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

define("queueMicrotask", (f: () => void) => {
  Promise.resolve().then(f)
})
if (typeof g.setTimeout === "function") {
  define("setImmediate", (f: () => void) => g.setTimeout(f, 0))
  define("clearImmediate", (id: unknown) => g.clearTimeout(id))
}
const timeOrigin = Date.now()
define("performance", { timeOrigin, now: () => Date.now() - timeOrigin })

// ── text encoding (UTF-8 only) ───────────────────────────────────────────────

class TextEncoderPolyfill {
  readonly encoding = "utf-8"
  encode(input = ""): Uint8Array {
    const s = unescape(encodeURIComponent(input))
    const out = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
    return out
  }
}

class TextDecoderPolyfill {
  readonly encoding = "utf-8"
  decode(input?: ArrayBuffer | ArrayBufferView): string {
    if (input === undefined) return ""
    const bytes = input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    let s = ""
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)))
    }
    try {
      return decodeURIComponent(escape(s))
    } catch {
      return s
    }
  }
}

define("TextEncoder", TextEncoderPolyfill)
define("TextDecoder", TextDecoderPolyfill)

// ── events and abort signals ─────────────────────────────────────────────────

class EventPolyfill {
  readonly type: string
  constructor(type: string) {
    this.type = type
  }
}

type Listener = (event: EventPolyfill) => void

class EventTargetPolyfill {
  #listeners = new Map<string, Array<{ fn: Listener; once: boolean }>>()
  addEventListener(type: string, fn: Listener, options?: { once?: boolean }) {
    const list = this.#listeners.get(type) ?? []
    list.push({ fn, once: options?.once === true })
    this.#listeners.set(type, list)
  }
  removeEventListener(type: string, fn: Listener) {
    this.#listeners.set(type, (this.#listeners.get(type) ?? []).filter((l) => l.fn !== fn))
  }
  dispatchEvent(event: EventPolyfill) {
    const list = this.#listeners.get(event.type) ?? []
    this.#listeners.set(event.type, list.filter((l) => !l.once))
    for (const l of list) l.fn.call(this, event)
    const handler = (this as any)[`on${event.type}`]
    if (typeof handler === "function") handler.call(this, event)
    return true
  }
}

const abortError = (message = "The operation was aborted.") => {
  const e = new Error(message)
  e.name = "AbortError"
  return e
}

class AbortSignalPolyfill extends EventTargetPolyfill {
  aborted = false
  reason: unknown = undefined
  onabort: Listener | null = null
  throwIfAborted() {
    if (this.aborted) throw this.reason
  }
  _abort(reason: unknown) {
    if (this.aborted) return
    this.aborted = true
    this.reason = reason ?? abortError()
    this.dispatchEvent(new EventPolyfill("abort"))
  }
  static abort(reason?: unknown) {
    const s = new AbortSignalPolyfill()
    s._abort(reason)
    return s
  }
  static timeout(ms: number) {
    const s = new AbortSignalPolyfill()
    g.setTimeout(() => s._abort(abortError("The operation timed out.")), ms)
    return s
  }
  static any(signals: Iterable<AbortSignalPolyfill>) {
    const s = new AbortSignalPolyfill()
    for (const other of signals) {
      if (other.aborted) {
        s._abort(other.reason)
        break
      }
      other.addEventListener("abort", () => s._abort(other.reason), { once: true })
    }
    return s
  }
}

class AbortControllerPolyfill {
  readonly signal = new AbortSignalPolyfill()
  abort(reason?: unknown) {
    this.signal._abort(reason)
  }
}

define("Event", EventPolyfill)
define("EventTarget", EventTargetPolyfill)
define("AbortSignal", AbortSignalPolyfill)
define("AbortController", AbortControllerPolyfill)

// ── URL (absolute and relative-to-absolute http-ish URLs) ────────────────────

class URLSearchParamsPolyfill {
  #pairs: Array<[string, string]> = []
  #onChange: (() => void) | undefined
  constructor(init?: string | Record<string, string> | Iterable<[string, string]>, onChange?: () => void) {
    this.#onChange = onChange
    if (typeof init === "string") {
      for (const part of init.replace(/^\?/, "").split("&")) {
        if (part === "") continue
        const i = part.indexOf("=")
        const dec = (s: string) => decodeURIComponent(s.replace(/\+/g, " "))
        this.#pairs.push(i < 0 ? [dec(part), ""] : [dec(part.slice(0, i)), dec(part.slice(i + 1))])
      }
    } else if (init && Symbol.iterator in Object(init)) {
      for (const [k, v] of init as Iterable<[string, string]>) this.#pairs.push([String(k), String(v)])
    } else if (init) {
      for (const [k, v] of Object.entries(init)) this.#pairs.push([k, String(v)])
    }
  }
  get size() {
    return this.#pairs.length
  }
  append(k: string, v: string) {
    this.#pairs.push([String(k), String(v)])
    this.#onChange?.()
  }
  set(k: string, v: string) {
    this.delete(k)
    this.append(k, v)
  }
  delete(k: string) {
    this.#pairs = this.#pairs.filter(([key]) => key !== k)
    this.#onChange?.()
  }
  get(k: string) {
    return this.#pairs.find(([key]) => key === k)?.[1] ?? null
  }
  getAll(k: string) {
    return this.#pairs.filter(([key]) => key === k).map(([, v]) => v)
  }
  has(k: string) {
    return this.#pairs.some(([key]) => key === k)
  }
  forEach(fn: (v: string, k: string, self: URLSearchParamsPolyfill) => void) {
    for (const [k, v] of this.#pairs) fn(v, k, this)
  }
  entries() {
    return this.#pairs[Symbol.iterator]()
  }
  keys() {
    return this.#pairs.map(([k]) => k)[Symbol.iterator]()
  }
  values() {
    return this.#pairs.map(([, v]) => v)[Symbol.iterator]()
  }
  [Symbol.iterator]() {
    return this.entries()
  }
  toString() {
    const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "+")
    return this.#pairs.map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&")
  }
}

const URL_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(?:\/\/(?:([^:@/?#]*)(?::([^@/?#]*))?@)?(\[[^\]]+\]|[^:/?#]*)(?::(\d*))?)?([^?#]*)(\?[^#]*)?(#.*)?$/
const DEFAULT_PORTS: Record<string, string> = { "http:": "80", "https:": "443" }

class URLPolyfill {
  protocol = ""
  username = ""
  password = ""
  hostname = ""
  port = ""
  pathname = ""
  #search = ""
  hash = ""
  #params: URLSearchParamsPolyfill
  constructor(input: string | URLPolyfill, base?: string | URLPolyfill) {
    const s = String(input).trim()
    let m = URL_RE.exec(s)
    if (!m) {
      if (base === undefined) throw new TypeError(`Invalid URL: ${s}`)
      const b = new URLPolyfill(base)
      const abs = s.startsWith("//")
        ? `${b.protocol}${s}`
        : s.startsWith("/")
        ? `${b.origin}${s}`
        : s.startsWith("?")
        ? `${b.origin}${b.pathname}${s}`
        : s.startsWith("#")
        ? `${b.origin}${b.pathname}${b.search}${s}`
        : `${b.origin}${b.pathname.replace(/[^/]*$/, "")}${s}`
      m = URL_RE.exec(abs)
      if (!m) throw new TypeError(`Invalid URL: ${s}`)
    }
    this.protocol = m[1]!.toLowerCase()
    this.username = m[2] ?? ""
    this.password = m[3] ?? ""
    this.hostname = (m[4] ?? "").toLowerCase()
    this.port = m[5] && m[5] !== DEFAULT_PORTS[this.protocol] ? m[5] : ""
    this.pathname = m[6] || (this.hostname ? "/" : "")
    this.#search = m[7] && m[7] !== "?" ? m[7] : ""
    this.hash = m[8] && m[8] !== "#" ? m[8] : ""
    this.#params = new URLSearchParamsPolyfill(this.#search, () => {
      const q = this.#params.toString()
      this.#search = q ? `?${q}` : ""
    })
  }
  get search() {
    return this.#search
  }
  set search(v: string) {
    this.#search = v === "" || v === "?" ? "" : v.startsWith("?") ? v : `?${v}`
    this.#params = new URLSearchParamsPolyfill(this.#search, () => {
      const q = this.#params.toString()
      this.#search = q ? `?${q}` : ""
    })
  }
  get searchParams() {
    return this.#params
  }
  get host() {
    return this.port ? `${this.hostname}:${this.port}` : this.hostname
  }
  get origin() {
    return this.hostname ? `${this.protocol}//${this.host}` : "null"
  }
  get href() {
    const auth = this.username ? `${this.username}${this.password ? `:${this.password}` : ""}@` : ""
    const hash = this.hash && !this.hash.startsWith("#") ? `#${this.hash}` : this.hash
    return `${this.protocol}${this.hostname ? `//${auth}${this.host}` : ""}${this.pathname}${this.#search}${hash}`
  }
  toString() {
    return this.href
  }
  toJSON() {
    return this.href
  }
  static canParse(input: string, base?: string) {
    try {
      new URLPolyfill(input, base)
      return true
    } catch {
      return false
    }
  }
}

define("URLSearchParams", URLSearchParamsPolyfill)
define("URL", URLPolyfill)

// ── fetch (GET, text bodies) through the native bridge ───────────────────────

class HeadersPolyfill {
  #map = new Map<string, string>()
  constructor(init?: Record<string, string> | Iterable<[string, string]> | HeadersPolyfill) {
    if (!init) return
    if (Symbol.iterator in Object(init)) {
      for (const [k, v] of init as Iterable<[string, string]>) this.append(k, v)
    } else {
      for (const [k, v] of Object.entries(init)) if (v !== undefined) this.append(k, String(v))
    }
  }
  append(k: string, v: string) {
    const key = k.toLowerCase()
    const prev = this.#map.get(key)
    this.#map.set(key, prev === undefined ? v : `${prev}, ${v}`)
  }
  set(k: string, v: string) {
    this.#map.set(k.toLowerCase(), v)
  }
  get(k: string) {
    return this.#map.get(k.toLowerCase()) ?? null
  }
  has(k: string) {
    return this.#map.has(k.toLowerCase())
  }
  delete(k: string) {
    this.#map.delete(k.toLowerCase())
  }
  getSetCookie() {
    const v = this.#map.get("set-cookie")
    return v === undefined ? [] : [v]
  }
  forEach(fn: (v: string, k: string, self: HeadersPolyfill) => void) {
    for (const [k, v] of this.#map) fn(v, k, this)
  }
  entries() {
    return this.#map.entries()
  }
  keys() {
    return this.#map.keys()
  }
  values() {
    return this.#map.values()
  }
  [Symbol.iterator]() {
    return this.#map.entries()
  }
}

class ResponsePolyfill {
  readonly status: number
  readonly statusText: string
  readonly headers: HeadersPolyfill
  readonly url: string
  readonly body = null
  readonly redirected = false
  readonly type = "basic"
  bodyUsed = false
  #text: string
  constructor(body?: string | null, init?: { status?: number; statusText?: string; headers?: any; url?: string }) {
    this.#text = body ?? ""
    this.status = init?.status ?? 200
    this.statusText = init?.statusText ?? ""
    this.headers = new HeadersPolyfill(init?.headers)
    this.url = init?.url ?? ""
  }
  get ok() {
    return this.status >= 200 && this.status < 300
  }
  async text() {
    this.bodyUsed = true
    return this.#text
  }
  async json() {
    return JSON.parse(await this.text())
  }
  async arrayBuffer() {
    const bytes = new g.TextEncoder().encode(await this.text()) as Uint8Array
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  }
  async formData(): Promise<never> {
    throw new TypeError("formData() is not supported in this runtime")
  }
  clone() {
    return new ResponsePolyfill(this.#text, { status: this.status, statusText: this.statusText, headers: this.headers, url: this.url })
  }
}

const DEFAULT_TIMEOUT_MS = 30_000

const fetchPolyfill = (input: string | URLPolyfill | { url: string }, init?: any): Promise<ResponsePolyfill> =>
  new Promise((resolve, reject) => {
    const bridge = native()
    if (!bridge) return reject(new TypeError("fetch: no native bridge (__owNative.fetch)"))
    const url = typeof input === "string" ? input : "href" in input ? input.href : input.url
    const method = String(init?.method ?? "GET").toUpperCase()
    if (method !== "GET" && method !== "HEAD") return reject(new TypeError(`fetch: only GET is supported, not ${method}`))
    const headers: Record<string, string> = {}
    const h = init?.headers
    if (h) {
      const entries: Iterable<[string, string]> = typeof h.entries === "function" && !(Symbol.iterator in Object(h)) ? h.entries() : Symbol.iterator in Object(h) ? h : Object.entries(h)
      for (const [k, v] of entries) if (v !== undefined) headers[k] = String(v)
    }
    const signal: AbortSignalPolyfill | undefined = init?.signal
    if (signal?.aborted) return reject(signal.reason ?? abortError())
    let settled = false
    signal?.addEventListener("abort", () => {
      if (settled) return
      settled = true
      reject(signal.reason ?? abortError())
    }, { once: true })
    bridge.fetch(url, method, JSON.stringify(headers), DEFAULT_TIMEOUT_MS, (error, status, headersJson, body, finalUrl) => {
      if (settled) return
      settled = true
      if (error !== null && error !== undefined) return reject(new TypeError(`fetch failed: ${error}`))
      let responseHeaders: Record<string, string> = {}
      try {
        responseHeaders = JSON.parse(headersJson || "{}")
      } catch {
        // keep none
      }
      resolve(new ResponsePolyfill(body, { status, headers: responseHeaders, url: finalUrl || url }))
    })
  })

define("Headers", HeadersPolyfill)
define("Response", ResponsePolyfill)
define("fetch", fetchPolyfill)

export {}
