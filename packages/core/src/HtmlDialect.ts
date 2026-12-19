/**
 * Semantic HTML → IR: the bridge from HTML markup to native widgets.
 *
 * Agents write ordinary semantic HTML (they're good at it, and it streams);
 * we read its meaning, not its pixels:
 *
 *   <h1>–<h3>                    → Text title/headline
 *   <p> <span> / <strong> <b> / <small> / <code> → Text body / headline / caption / mono
 *     (data-style="display|title|headline|body|caption|mono" overrides)
 *   <meter> <progress>            → Gauge
 *   <dl><dt>label<dd>value        → Stat (one per dt/dd pair)
 *   <ul>/<ol><li>                 → List (<small> inside li = subtitle)
 *   <img>                         → Image
 *   <mark>                        → Badge
 *   <button data-prompt|data-run|data-href>, <a href> → Button
 *   any element with data-chart="line|bar|area" data-points="1,2,3" → Chart
 *     (<ow-series name points> children add series; data-labels, data-axis,
 *     data-threshold, data-min, data-max)
 *   <div>/<section>/<header>…     → Stack (data-direction="horizontal" for rows,
 *     data-align="start|center|end|baseline", data-justify="start|between|end", data-gap)
 *   <ow-range marker="0.4">       → Range: children <ow-span from to emphasis="low|high">
 *     and <ow-label at>text</ow-label>, positions as fractions 0–1
 *   <svg> in the safe subset (Svg.ts)   → Vector (paths, shapes, text, gradients)
 *   anything else (other svg, canvas, script, custom elements) → Html (raw subtree)
 *
 * `data-tone` sets the tone on any node that has one. The root may be
 * <ow-widget title size refresh relevance background foreground>…</ow-widget>; otherwise the whole document is
 * the root. Partial (streaming) input parses too: htmlparser2 closes open tags,
 * so each chunk yields a valid, growing tree.
 */
import { Effect, Schema } from "effect"
import render from "dom-serializer"
import { type ChildNode, type Element, isTag, isText } from "domhandler"
import { parseDocument } from "htmlparser2"
import { AdapterError, type InputAdapter } from "./Adapters.ts"
import { pageCount } from "./State.ts"
import * as Svg from "./Svg.ts"
import { type Action, type Condition, type Node, type Paging, MAX_STATE_VALUES, type StateVar, Tone, Widget } from "./Ir.ts"

const STACKS = new Set(["div", "section", "header", "footer", "main", "article", "aside", "nav", "body", "ow-widget"])
const decodeTone = Schema.decodeUnknownOption(Tone)
const TEXT_STYLES = new Set(["display", "title", "headline", "body", "caption", "mono"] as const)
type TextStyle = "display" | "title" | "headline" | "body" | "caption" | "mono"

const textNode = (el: Element, style: TextStyle): Node => {
  const override = el.attribs["data-style"] as TextStyle | undefined
  return {
    _tag: "Text",
    text: clean(text(el)),
    style: override !== undefined && TEXT_STYLES.has(override) ? override : style,
    ...tone(el)
  }
}
const frac = (v: string | undefined) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0
}
const oneOf = <A extends string>(v: string | undefined, all: ReadonlyArray<A>): A | undefined =>
  all.find((a) => a === v)

const tone = (el: Element) => {
  const t = decodeTone(el.attribs["data-tone"])
  return t._tag === "Some" ? { tone: t.value } : {}
}
const text = (node: ChildNode): string =>
  isText(node) ? node.data : isTag(node) ? node.children.map(text).join("") : ""
const clean = (s: string) => s.replace(/\s+/g, " ").trim()
const fraction = (value: string | undefined, min = 0, max = 1) => {
  const v = Number(value)
  if (!Number.isFinite(v) || max <= min) return 0
  return Math.min(1, Math.max(0, (v - min) / (max - min)))
}
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/
/** A literal in `data-set` / `data-show-if`: 'quoted' or "quoted" string, number, true/false, or a bare word. */
const literal = (raw: string): string | number | boolean => {
  const t = raw.trim()
  const quoted = /^(['"])(.*)\1$/.exec(t)
  if (quoted) return quoted[2]!
  if (t === "true" || t === "false") return t === "true"
  const n = Number(t)
  return t !== "" && Number.isFinite(n) ? n : t
}

/**
 * `data-set`: `page+1` / `page-1` (inc / dec), `!open` (toggle), `tab=week`
 * or `tab='week'` (set).
 */
export const parseSet = (raw: string): Extract<Action, { _tag: "SetState" }> | undefined => {
  const t = raw.trim()
  const toggle = /^!\s*([A-Za-z_]\w*)$/.exec(t)
  if (toggle && NAME.test(toggle[1]!)) return { _tag: "SetState", name: toggle[1]!, op: "toggle" }
  const step = /^([A-Za-z_]\w*)\s*(\+\+|--|\+\s*1|-\s*1)$/.exec(t)
  if (step && NAME.test(step[1]!)) return { _tag: "SetState", name: step[1]!, op: step[2]!.startsWith("+") ? "inc" : "dec" }
  const set = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(t)
  if (set && NAME.test(set[1]!)) return { _tag: "SetState", name: set[1]!, op: "set", value: literal(set[2]!) }
  return undefined
}

/** `data-show-if`: `tab == 'week'`, `page == 2`, `open` (== true), `!open` (== false). */
export const parseCondition = (raw: string): Condition | undefined => {
  const t = raw.trim()
  const eq = /^([A-Za-z_]\w*)\s*={2,3}\s*(.+)$/.exec(t)
  if (eq && NAME.test(eq[1]!)) return { name: eq[1]!, equals: literal(eq[2]!) }
  const bare = /^(!?)\s*([A-Za-z_]\w*)$/.exec(t)
  if (bare && NAME.test(bare[2]!)) return { name: bare[2]!, equals: bare[1] !== "!" }
  return undefined
}

const hasControlChars = (s: string) => /[\u0000-\u001f]/.test(s)

const validateUrl = (raw: string, protocols: ReadonlySet<string>): string | undefined => {
  const u = raw.trim()
  if (!u || hasControlChars(u)) return undefined
  try {
    const parsed = new URL(u)
    if (!protocols.has(parsed.protocol)) return undefined
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.host) return undefined
    return u
  } catch {
    return undefined
  }
}

export const safeActionUrl = (raw: string): string | undefined =>
  validateUrl(raw, new Set(["http:", "https:", "mailto:"]))

export const safeImageUrl = (raw: string): string | undefined =>
  validateUrl(raw, new Set(["http:", "https:"]))

const action = (el: Element): Action | undefined => {
  const a = el.attribs
  if (a["data-set"]) {
    const set = parseSet(a["data-set"])
    if (set) return set
  }
  if (a["data-prompt"]) return { _tag: "Prompt", text: a["data-prompt"] }
  if (a["data-run"]) return { _tag: "Run", command: a["data-run"] }
  const rawUrl = a["data-href"] ?? a.href
  const url = rawUrl !== undefined ? safeActionUrl(rawUrl) : undefined
  return url ? { _tag: "OpenUrl", url } : undefined
}

const points = (raw: string | undefined): Array<number | null> =>
  (raw ?? "").split(",").filter((p, i, all) => p.trim() !== "" || i < all.length - 1).map((p) => {
    const n = p.trim() === "" ? NaN : Number(p)
    return Number.isFinite(n) ? n : null
  })
const finite = (raw: string | undefined): number | undefined => {
  const n = Number(raw)
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) ? n : undefined
}

/**
 * `data-chart="line|bar|area"`: the primary series from `data-points`
 * (`data-name`, `data-tone`), more from `<ow-series name points data-tone>`
 * children (the first one is the primary series when there's no
 * `data-points`), `data-labels`, `data-axis`, `data-threshold`
 * (+ `-label`, `-tone`), `data-min`, `data-max`.
 */
const chart = (el: Element, kind: "line" | "bar" | "area"): Node => {
  const a = el.attribs
  const series = el.children.filter(isTag).filter((c) => c.name === "ow-series").map((c) => ({
    ...withKey("name", c.attribs.name?.trim() || undefined),
    points: points(c.attribs.points),
    ...tone(c)
  }))
  const primary = a["data-points"] !== undefined
    ? { ...withKey("name", a["data-name"]?.trim() || undefined), points: points(a["data-points"]), ...tone(el) }
    : series.shift() ?? { points: [] }
  const ownText = clean(el.children.filter((c) => !(isTag(c) && c.name === "ow-series")).map(text).join(""))
  const label = a["aria-label"] ?? ownText
  const labels = a["data-labels"]?.split(",").map((l) => l.trim())
  const axis = a["data-axis"]
  const threshold = finite(a["data-threshold"])
  const thresholdTone = decodeTone(a["data-threshold-tone"])
  return {
    _tag: "Chart",
    kind,
    ...(label ? { label } : {}),
    ...primary,
    ...(series.length ? { series: series.slice(0, 7) } : {}),
    ...(labels?.some((l) => l !== "") ? { xLabels: labels } : {}),
    ...(axis !== undefined && axis !== "false" ? { yAxis: true } : {}),
    ...(threshold !== undefined
      ? {
        threshold: {
          value: threshold,
          ...withKey("label", a["data-threshold-label"]?.trim() || undefined),
          ...(thresholdTone._tag === "Some" ? { tone: thresholdTone.value } : {})
        }
      }
      : {}),
    ...withKey("min", finite(a["data-min"])),
    ...withKey("max", finite(a["data-max"]))
  }
}

/** An element's nodes; `data-show-if` wraps them in a conditional stack. */
const toNodes = (node: ChildNode): ReadonlyArray<Node> => {
  const nodes = nodesOf(node)
  const cond = isTag(node) && node.attribs["data-show-if"] !== undefined ? parseCondition(node.attribs["data-show-if"]) : undefined
  if (cond === undefined) return nodes
  const only = nodes[0]
  if (nodes.length === 1 && only?._tag === "Stack" && only.when === undefined) return [{ ...only, when: cond }]
  return [{ _tag: "Stack", direction: "vertical", when: cond, children: nodes }]
}

const nodesOf = (node: ChildNode): ReadonlyArray<Node> => {
  if (isText(node)) {
    const t = clean(node.data)
    return t ? [{ _tag: "Text", text: t }] : []
  }
  if (!isTag(node)) return []
  const el = node
  const name = el.name.toLowerCase()

  const chartKind = oneOf(el.attribs["data-chart"], ["line", "bar", "area"] as const)
  if (chartKind !== undefined) return [chart(el, chartKind)]

  switch (name) {
    case "ow-data":
    case "ow-state":
      // Data specs for declarative widgets (Declarative.ts) and state declarations; never drawn.
      return []
    case "h1":
    case "h2":
      return [textNode(el, "title")]
    case "h3":
    case "h4":
    case "strong":
    case "b":
      return [textNode(el, "headline")]
    case "p":
    case "span":
      return [textNode(el, "body")]
    case "small":
      return [textNode(el, "caption")]
    case "code":
      return [textNode(el, "mono")]
    case "ow-range": {
      const kids = el.children.filter(isTag)
      const labels = kids.filter((k) => k.name === "ow-label").map((k) => ({ at: frac(k.attribs.at), text: clean(text(k)) }))
      return [{
        _tag: "Range",
        spans: kids.filter((k) => k.name === "ow-span").map((k) => ({
          from: frac(k.attribs.from),
          to: frac(k.attribs.to),
          emphasis: k.attribs.emphasis === "low" ? "low" : "high"
        })),
        ...(el.attribs.marker !== undefined ? { marker: frac(el.attribs.marker) } : {}),
        ...(labels.length ? { labels } : {})
      }]
    }
    case "svg": {
      // Native vector graphics when everything in it is in the subset; else web content.
      const converted = Svg.fromElement(el)
      return converted._tag === "Vector" ? [converted.vector] : [{ _tag: "Html", html: render(el) }]
    }
    case "mark":
      return [{ _tag: "Badge", label: clean(text(el)), ...tone(el) }]
    case "img": {
      const src = el.attribs.src !== undefined ? safeImageUrl(el.attribs.src) : undefined
      return src ? [{ _tag: "Image", src, ...(el.attribs.alt ? { alt: el.attribs.alt } : {}) }] : []
    }
    case "meter":
    case "progress": {
      const label = el.attribs["aria-label"] ?? el.attribs.title
      const value = name === "meter"
        ? fraction(el.attribs.value, Number(el.attribs.min ?? 0), Number(el.attribs.max ?? 1))
        : fraction(el.attribs.value, 0, Number(el.attribs.max ?? 1))
      return [{
        _tag: "Gauge",
        value,
        variant: el.attribs["data-variant"] === "ring" ? "ring" : "bar",
        ...(label ? { label } : {}),
        ...tone(el)
      }]
    }
    case "dl": {
      const out: Array<Node> = []
      let label: string | undefined
      for (const child of el.children) {
        if (!isTag(child)) continue
        if (child.name === "dt") label = clean(text(child))
        else if (child.name === "dd" && label !== undefined) {
          const delta = child.attribs["data-delta"]
          out.push({ _tag: "Stat", label, value: clean(text(child)), ...(delta ? { delta } : {}), ...tone(child) })
          label = undefined
        }
      }
      return out
    }
    case "ul":
    case "ol": {
      const pageName = el.attribs["data-page"]
      const pageSize = Number(el.attribs["data-page-size"])
      const page: Paging | undefined = pageName !== undefined && NAME.test(pageName.trim())
        ? { name: pageName.trim(), size: Number.isInteger(pageSize) && pageSize >= 1 ? pageSize : 4 }
        : undefined
      return [{
        _tag: "List",
        ...(page ? { page } : {}),
        items: el.children.filter(isTag).filter((li) => li.name === "li").map((li) => {
          const sub = li.children.find((c): c is Element => isTag(c) && c.name === "small")
          const title = clean(li.children.filter((c) => c !== sub).map(text).join(""))
          const act = action(li)
          return {
            title,
            ...(sub ? { subtitle: clean(text(sub)) } : {}),
            ...(li.attribs["data-accessory"] ? { accessory: li.attribs["data-accessory"] } : {}),
            ...(li.attribs["data-icon"] ? { icon: li.attribs["data-icon"] } : {}),
            ...(act ? { action: act } : {})
          }
        })
      }]
    }
    case "button":
    case "a": {
      const act = action(el)
      return act ? [{ _tag: "Button", label: clean(text(el)), action: act }] : []
    }
    default:
      if (STACKS.has(name)) {
        const gap = Number(el.attribs["data-gap"])
        return [{
          _tag: "Stack",
          direction: el.attribs["data-direction"] === "horizontal" ? "horizontal" : "vertical",
          ...(Number.isFinite(gap) && el.attribs["data-gap"] !== undefined ? { gap } : {}),
          ...withKey("align", oneOf(el.attribs["data-align"], ["start", "center", "end", "baseline"] as const)),
          ...withKey("justify", oneOf(el.attribs["data-justify"], ["start", "between", "end"] as const)),
          children: el.children.flatMap(toNodes)
        }]
      }
      return [{ _tag: "Html", html: render(el) }]
  }
}

const withKey = <K extends string, V>(key: K, value: V | undefined) =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }

/** Collapses a single-child stack so `<div><p>hi</p></div>` stays a Text (unless the stack is conditional). */
const simplify = (node: Node): Node =>
  node._tag === "Stack"
    ? node.children.length === 1 && node.children[0] !== undefined && node.when === undefined
      ? simplify(node.children[0])
      : { ...node, children: node.children.map(simplify) }
    : node

/**
 * `<ow-widget relevance>`: a number, clamped to 0–1 (templates fill it from
 * data, which may overshoot). Empty or not a number: absent.
 */
export const parseRelevance = (value: string | undefined): number | undefined => {
  const n = value === undefined || value.trim() === "" ? Number.NaN : Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined
}

export const parse = (html: string, fallbackId = "widget"): Widget => {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true })
  const root = doc.children.find((c): c is Element => isTag(c) && c.name === "ow-widget")
  const nodes = (root ? root.children : doc.children).flatMap(toNodes)
  const state = stateOf(doc.children, nodes)
  const a = root?.attribs ?? {}
  const size = a.size === "small" || a.size === "large" || a.size === "wide" ? a.size : "medium"
  const refresh = Number(a.refresh)
  const relevance = parseRelevance(a.relevance)
  return new Widget({
    id: a.id || fallbackId,
    title: a.title ?? "",
    size,
    ...(Number.isFinite(refresh) && refresh > 0 ? { refresh } : {}),
    ...(relevance !== undefined ? { relevance } : {}),
    ...(a.background || a.foreground
      ? { appearance: { ...withKey("background", a.background || undefined), ...withKey("foreground", a.foreground || undefined) } }
      : {}),
    ...(state.length ? { state } : {}),
    root: simplify({ _tag: "Stack", direction: "vertical", children: nodes })
  })
}

const findAll = (nodes: ReadonlyArray<ChildNode>, name: string): Array<Element> =>
  nodes.flatMap((n) => (isTag(n) ? [...(n.name === name ? [n] : []), ...findAll(n.children, name)] : []))

const pagedLists = (n: Node): ReadonlyArray<{ readonly count: number; readonly page: Paging }> =>
  n._tag === "List" && n.page
    ? [{ count: n.items.length, page: n.page }]
    : n._tag === "Stack"
    ? n.children.flatMap(pagedLists)
    : n._tag === "Raster"
    ? pagedLists(n.of)
    : []

/**
 * `<ow-state>` declarations, anywhere in the document. The type comes from
 * `type`, or else `options` (string), a `true`/`false` value (boolean), or a
 * number. A number variable without `max` that pages a list gets the list's
 * last page as its max; without either, it's fixed at its value. Invalid or
 * duplicate declarations are skipped.
 */
const stateOf = (doc: ReadonlyArray<ChildNode>, nodes: ReadonlyArray<Node>): Array<StateVar> => {
  const out: Array<StateVar> = []
  const lists = nodes.flatMap(pagedLists)
  for (const el of findAll(doc, "ow-state")) {
    const a = el.attribs
    const name = (a.name ?? "").trim()
    if (!NAME.test(name) || out.some((v) => v.name === name)) continue
    const options = a.options?.split(",").map((o) => o.trim()).filter(Boolean)
    const raw = (a.value ?? a.default ?? "").trim()
    const type = a.type ?? (options?.length ? "string" : raw === "true" || raw === "false" ? "boolean" : "number")
    if (type === "string" && options?.length) {
      const unique = [...new Set(options)].slice(0, MAX_STATE_VALUES)
      const value = String(literal(raw))
      out.push({ name, type: "string", options: unique, default: unique.includes(value) ? value : unique[0]! })
    } else if (type === "boolean") {
      out.push({ name, type: "boolean", default: raw === "true" })
    } else if (type === "number") {
      const int = (v: string | undefined) => {
        const n = Number(v)
        return v !== undefined && v.trim() !== "" && Number.isFinite(n) ? Math.round(n) : undefined
      }
      const min = int(a.min) ?? 0
      const paged = lists.filter((l) => l.page.name === name)
      const derived = paged.length ? min + Math.max(...paged.map((l) => pageCount(l.count, l.page.size))) - 1 : undefined
      const value = int(raw) ?? min
      const max = Math.min(min + MAX_STATE_VALUES - 1, Math.max(min, int(a.max) ?? derived ?? value))
      out.push({ name, type: "number", min, max, default: Math.min(max, Math.max(min, value)) })
    }
  }
  return out
}

export const HtmlDialectInput: InputAdapter = {
  name: "html",
  decode: (source) =>
    typeof source === "string"
      ? Effect.try({
        try: () => parse(source),
        catch: (cause) => new AdapterError({ adapter: "html", message: "Could not read the HTML", cause })
      })
      : Effect.fail(new AdapterError({ adapter: "html", message: "Expected an HTML string" }))
}
