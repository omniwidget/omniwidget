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
 *   any element with data-chart="line|bar" data-points="1,2,3" → Chart
 *   <div>/<section>/<header>…     → Stack (data-direction="horizontal" for rows,
 *     data-align="start|center|end|baseline", data-justify="start|between|end", data-gap)
 *   <ow-range marker="0.4">       → Range: children <ow-span from to emphasis="low|high">
 *     and <ow-label at>text</ow-label>, positions as fractions 0–1
 *   anything else (svg, canvas, script, custom elements) → Html (raw subtree)
 *
 * `data-tone` sets the tone on any node that has one. The root may be
 * <ow-widget title size refresh background foreground>…</ow-widget>; otherwise the whole document is
 * the root. Partial (streaming) input parses too: htmlparser2 closes open tags,
 * so each chunk yields a valid, growing tree.
 */
import { Effect, Schema } from "effect"
import render from "dom-serializer"
import { type ChildNode, type Element, isTag, isText } from "domhandler"
import { parseDocument } from "htmlparser2"
import { AdapterError, type InputAdapter } from "./Adapters.ts"
import { type Action, type Node, Tone, Widget } from "./Ir.ts"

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
const action = (el: Element): Action | undefined => {
  const a = el.attribs
  if (a["data-prompt"]) return { _tag: "Prompt", text: a["data-prompt"] }
  if (a["data-run"]) return { _tag: "Run", command: a["data-run"] }
  const url = a["data-href"] ?? a.href
  return url ? { _tag: "OpenUrl", url } : undefined
}

const toNodes = (node: ChildNode): ReadonlyArray<Node> => {
  if (isText(node)) {
    const t = clean(node.data)
    return t ? [{ _tag: "Text", text: t }] : []
  }
  if (!isTag(node)) return []
  const el = node
  const name = el.name.toLowerCase()

  if (el.attribs["data-chart"] === "line" || el.attribs["data-chart"] === "bar") {
    const points = (el.attribs["data-points"] ?? "").split(",").filter((p) => p.trim() !== "").map((p) => {
      const n = Number(p)
      return Number.isFinite(n) ? n : null
    })
    const label = el.attribs["aria-label"] ?? clean(text(el))
    return [{ _tag: "Chart", kind: el.attribs["data-chart"], points, ...(label ? { label } : {}) }]
  }

  switch (name) {
    case "ow-data":
      // Data specs for declarative widgets (Declarative.ts); never drawn.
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
    case "mark":
      return [{ _tag: "Badge", label: clean(text(el)), ...tone(el) }]
    case "img":
      return el.attribs.src ? [{ _tag: "Image", src: el.attribs.src, ...(el.attribs.alt ? { alt: el.attribs.alt } : {}) }] : []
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
    case "ol":
      return [{
        _tag: "List",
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

/** Collapses a single-child stack so `<div><p>hi</p></div>` stays a Text. */
const simplify = (node: Node): Node =>
  node._tag === "Stack"
    ? node.children.length === 1 && node.children[0] !== undefined
      ? simplify(node.children[0])
      : { ...node, children: node.children.map(simplify) }
    : node

export const parse = (html: string, fallbackId = "widget"): Widget => {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true })
  const root = doc.children.find((c): c is Element => isTag(c) && c.name === "ow-widget")
  const nodes = (root ? root.children : doc.children).flatMap(toNodes)
  const a = root?.attribs ?? {}
  const size = a.size === "small" || a.size === "large" || a.size === "wide" ? a.size : "medium"
  const refresh = Number(a.refresh)
  return new Widget({
    id: a.id || fallbackId,
    title: a.title ?? "",
    size,
    ...(Number.isFinite(refresh) && refresh > 0 ? { refresh } : {}),
    ...(a.background || a.foreground
      ? { appearance: { ...withKey("background", a.background || undefined), ...withKey("foreground", a.foreground || undefined) } }
      : {}),
    root: simplify({ _tag: "Stack", direction: "vertical", children: nodes })
  })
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
