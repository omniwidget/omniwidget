/**
 * Web output adapter: IR → self-contained HTML/CSS. Used for chat previews
 * (MCP Apps), the companion app's web tiles, and docs.
 */
import { Effect } from "effect"
import renderHtml from "dom-serializer"
import { type ChildNode, isTag } from "domhandler"
import { parseDocument } from "htmlparser2"
import { Adapters, type Ir, State } from "@omniwidget/core"

/** Point sizes for each widget size, matching macOS widget proportions. */
export const SIZES: Record<Ir.Size, { readonly width: number; readonly height: number }> = {
  small: { width: 170, height: 170 },
  medium: { width: 364, height: 170 },
  large: { width: 364, height: 382 },
  wide: { width: 540, height: 170 }
}

const DANGEROUS_ELEMENTS = new Set(["script", "iframe", "object", "embed", "applet", "base", "meta", "link"])
const URL_ATTRS = new Set(["href", "xlink:href", "src", "action", "formaction"])

const isUnsafeUrlAttr = (value: string): boolean => {
  const normalized = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase()
  return normalized.startsWith("javascript:") || normalized.startsWith("vbscript:") || normalized.startsWith("data:text/html")
}

const sanitizeNodes = (nodes: Array<ChildNode>): Array<ChildNode> => {
  const kept: Array<ChildNode> = []
  for (const child of nodes) {
    if (isTag(child)) {
      if (DANGEROUS_ELEMENTS.has(child.name.toLowerCase())) continue
      for (const attr of Object.keys(child.attribs)) {
        const lower = attr.toLowerCase()
        if (lower.startsWith("on") || lower === "srcdoc" || (URL_ATTRS.has(lower) && isUnsafeUrlAttr(child.attribs[attr] ?? ""))) {
          delete child.attribs[attr]
        }
      }
      child.children = sanitizeNodes(child.children)
    }
    kept.push(child)
  }
  return kept
}

export const sanitizeRawHtml = (html: string): string => {
  const doc = parseDocument(html)
  doc.children = sanitizeNodes(doc.children)
  return renderHtml(doc)
}
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const pct = (f: number) => `${(f * 100).toFixed(2)}%`

const actionAttrs = (a: Exclude<Ir.Action, Ir.SetState>) =>
  a._tag === "OpenUrl"
    ? `data-ow-open="${esc(a.url)}"`
    : a._tag === "Prompt"
    ? `data-ow-prompt="${esc(a.text)}"`
    : `data-ow-run="${esc(a.command)}"`

/**
 * Widget-local state without scripts. Every state variable becomes a group of
 * hidden radio inputs, one per value, at the top of the widget. Conditional
 * content carries `data-ow-if="<radio id>"` and a per-widget stylesheet hides
 * it while that radio isn't checked; `SetState` buttons are `<label for>` the
 * radio of the value they set. `inc`/`dec`/`toggle` depend on the current
 * value, so they're drawn once per value, each shown only in its own state.
 * Works anywhere HTML and CSS do (static pages, sandboxed iframes), with no
 * JavaScript and no network.
 */
interface StateCtx {
  readonly uid: string
  readonly vars: ReadonlyArray<Ir.StateVar>
  /** Radio ids used for conditions, collected for the stylesheet. */
  readonly used: Set<string>
}

const radioId = (s: StateCtx, name: string, value: State.Value): string | undefined => {
  const v = s.vars.find((x) => x.name === name)
  const i = v ? State.domain(v).indexOf(value) : -1
  return v && i >= 0 ? `${s.uid}-${v.name}-${i}` : undefined
}

/** Wraps markup so it shows only while `name == value`; `undefined` if that can never hold. */
const onlyIf = (s: StateCtx, name: string, value: State.Value, html: (attr: string) => string): string | undefined => {
  const id = radioId(s, name, value)
  if (id === undefined) return undefined
  s.used.add(id)
  return html(` data-ow-if="${id}"`)
}

/**
 * A control for a SetState action. `draw(tag, attrs)` draws it as element
 * `tag` ("label" when live, "span" when it would change nothing).
 */
const setControl = (s: StateCtx | undefined, a: Ir.SetState, draw: (tag: "label" | "span", attrs: string) => string): string => {
  const v = s?.vars.find((x) => x.name === a.name)
  if (s === undefined || v === undefined) return draw("span", ` aria-disabled="true" data-ow-disabled`)
  if (a.op === "set") {
    const target = radioId(s, a.name, a.value ?? "")
    if (target === undefined) return draw("span", ` aria-disabled="true" data-ow-disabled`)
    s.used.add(target)
    return draw("label", ` for="${target}" data-ow-set`)
  }
  return State.domain(v).map((value) => {
    const to = State.next(s.vars, value, a)
    const target = to === undefined || to === value ? undefined : radioId(s, a.name, to)
    return onlyIf(s, a.name, value, (cond) =>
      target === undefined ? draw("span", `${cond} aria-disabled="true" data-ow-disabled`) : draw("label", `${cond} for="${target}"`)
    ) ?? ""
  }).join("")
}

/** Tone colours, the same as the `.ow-tone-*` classes and the SwiftUI renderer. */
const TONES: Record<Exclude<Ir.Tone, "default" | "muted">, string> = {
  accent: "#0a64d6",
  success: "#1f8a3b",
  warning: "#b26a00",
  danger: "#c4302b"
}
const MUTED = "color-mix(in srgb,var(--fg) 68%,transparent)"
const toneCss = (t: Ir.Tone | "background"): string =>
  t === "default" ? "var(--fg)" : t === "muted" ? MUTED : t === "background" ? "var(--bg)" : TONES[t]

// ── charts ──────────────────────────────────────────────────────────────────
// Marks are drawn in a 100 × 30 box stretched to the plot (40 pt high). The
// SwiftUI renderer (ChartView, Swift Charts) uses the same geometry: values
// map lo → 29 and hi → 1, bars and areas reach the bottom (30).

/** Short tick labels: 12, 1.5, 12k, 3.4M. Same rule in Swift (`chartTick`). */
export const chartTick = (v: number): string => {
  const a = Math.abs(v)
  const trim = (x: number) => (Math.round(x * 10) / 10).toString()
  return a >= 1e6 ? `${trim(v / 1e6)}M` : a >= 1e4 ? `${trim(v / 1e3)}k` : Number.isInteger(v) ? String(v) : trim(v)
}

export interface ChartSeriesGeometry {
  readonly name?: string | undefined
  readonly points: ReadonlyArray<number | null>
  /** CSS colour. */
  readonly color: string
}

/** The value range a chart is drawn in, shared by every renderer. */
export const chartRange = (c: Ir.Chart): { readonly lo: number; readonly hi: number } => {
  const values = [c.points, ...(c.series ?? []).map((s) => s.points)].flat().filter((p): p is number => p !== null)
  if (c.threshold) values.push(c.threshold.value)
  const bar = c.kind === "bar"
  let lo = c.min ?? (bar ? Math.min(0, ...values) : values.length ? Math.min(...values) : 0)
  let hi = c.max ?? (bar ? Math.max(1, ...values) : values.length ? Math.max(...values) : 1)
  if (hi <= lo) hi = lo + 1
  return { lo, hi }
}

const seriesOf = (c: Ir.Chart): Array<ChartSeriesGeometry> => {
  const fallback = ["var(--fg)", "color-mix(in srgb,var(--fg) 45%,transparent)", "color-mix(in srgb,var(--fg) 25%,transparent)"]
  return [{ name: c.name, points: c.points, tone: c.tone }, ...(c.series ?? [])].map((s, i) => ({
    name: s.name,
    points: s.points,
    color: s.tone ? toneCss(s.tone) : fallback[Math.min(i, 2)]!
  }))
}

const n3 = (v: number) => (Math.round(v * 1000) / 1000).toString()

const chart = (c: Ir.Chart): string => {
  const series = seriesOf(c)
  const count = Math.max(1, ...series.map((s) => s.points.length))
  const { lo, hi } = chartRange(c)
  const y = (v: number) => 29 - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 28
  const step = 100 / Math.max(1, count - 1)
  const slot = 100 / count
  const marks: Array<string> = []
  if (c.yAxis) {
    for (const gy of [1, 15, 29]) marks.push(`<line class="ow-chart-grid" x1="0" x2="100" y1="${gy}" y2="${gy}"/>`)
  }
  if (c.kind === "bar") {
    const k = series.length
    const inner = k > 1 ? Math.min(0.4, slot / 20) : 0
    const sub = (slot - 2) / k
    series.forEach((s, j) =>
      s.points.forEach((p, i) => {
        if (p === null) return
        const x = i * slot + 1 + j * sub
        marks.push(`<rect x="${n3(x)}" width="${n3(Math.max(0.1, sub - inner))}" y="${n3(y(p))}" height="${n3(30 - y(p))}" style="fill:${s.color}"/>`)
      })
    )
  } else {
    for (const s of series) {
      // Runs of points between gaps.
      const runs: Array<Array<[number, number]>> = [[]]
      s.points.forEach((p, i) => {
        if (p === null) runs.push([])
        else runs[runs.length - 1]!.push([i * step, y(p)])
      })
      for (const run of runs.filter((r) => r.length > 0)) {
        const pts = run.map(([x, yy]) => `${n3(x)},${n3(yy)}`).join(" ")
        if (c.kind === "area") {
          marks.push(`<polygon points="${n3(run[0]![0])},30 ${pts} ${n3(run[run.length - 1]![0])},30" style="fill:${s.color};fill-opacity:.22"/>`)
        }
        marks.push(`<polyline points="${pts}" style="fill:none;stroke:${s.color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`)
      }
    }
  }
  const t = c.threshold
  const tColor = t ? toneCss(t.tone ?? "muted") : ""
  if (t) {
    marks.push(`<line x1="0" x2="100" y1="${n3(y(t.value))}" y2="${n3(y(t.value))}" style="stroke:${tColor}" stroke-width="1" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>`)
  }
  const named = series.filter((s) => s.name)
  const legend = series.length > 1 && named.length > 0
    ? `<div class="ow-chart-legend">${named.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name!)}</span>`).join("")}</div>`
    : ""
  const head = c.label || legend
    ? `<figcaption class="ow-chart-head">${c.label ? `<span class="ow-caption ow-tone-muted">${esc(c.label)}</span>` : ""}${legend}</figcaption>`
    : ""
  // The label sits above the rule, or below it when the rule is near the top (where the legend is).
  const tLabel = t?.label
    ? `<span class="ow-chart-tlabel" style="${y(t.value) < 10 ? `top:${n3((y(t.value) / 30) * 100)}%;margin-top:2px` : `bottom:${n3(((30 - y(t.value)) / 30) * 100)}%;margin-bottom:2px`};color:${tColor}">${esc(t.label)}</span>`
    : ""
  const plot = `<div class="ow-chart-plot"><svg viewBox="0 0 100 30" preserveAspectRatio="none">${marks.join("")}</svg>${tLabel}</div>`
  const axis = c.yAxis
    ? `<div class="ow-chart-y"><span>${esc(chartTick(hi))}</span><span>${esc(chartTick((lo + hi) / 2))}</span><span>${esc(chartTick(lo))}</span></div>`
    : ""
  const labels = c.xLabels?.some((l) => l !== "")
    ? `<div class="ow-chart-x">${c.xLabels.slice(0, count).map((l, i) => {
      if (l === "") return ""
      const bar = c.kind === "bar"
      const first = i === 0
      const last = i === count - 1 && count > 1
      const at = bar ? (first ? 0 : last ? 100 : (i + 0.5) * slot) : i * step
      const shift = first ? "0" : last ? "-100%" : "-50%"
      return `<span style="left:${n3(at)}%;transform:translateX(${shift})">${esc(l)}</span>`
    }).join("")}</div>`
    : ""
  return `<figure class="ow-chart">${head}<div class="ow-chart-body"><div class="ow-chart-main">${plot}${labels}</div>${axis}</div></figure>`
}

// ── vectors ─────────────────────────────────────────────────────────────────

let vseq = 0

const colorCss = (c: Ir.VectorColor): string => (c._tag === "Color" ? c.color : toneCss(c.tone))

/** A paint as a CSS value, adding gradient definitions to `defs`. */
const paintCss = (p: Ir.Paint, defs: Array<string>, uid: string): string => {
  if (p._tag === "Color" || p._tag === "Tone") return colorCss(p)
  const id = `${uid}-${defs.length}`
  const stops = p.stops.map((s) =>
    `<stop offset="${n3(s.offset)}" style="stop-color:${colorCss(s.color)}${s.opacity !== undefined ? `;stop-opacity:${n3(s.opacity)}` : ""}"/>`
  ).join("")
  defs.push(
    p._tag === "Linear"
      ? `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n3(p.x1)}" y1="${n3(p.y1)}" x2="${n3(p.x2)}" y2="${n3(p.y2)}">${stops}</linearGradient>`
      : `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n3(p.cx)}" cy="${n3(p.cy)}" r="${n3(p.r)}">${stops}</radialGradient>`
  )
  return `url(#${id})`
}

/**
 * A `Vector` as inline SVG. Everything is written from the validated IR
 * (numbers, normalized path data, escaped text, colours from a closed set),
 * so no markup from the source survives.
 */
const vector = (v: Ir.Vector): string => {
  const uid = `ow-v${++vseq}`
  const defs: Array<string> = []
  const body = v.items.map((it) => {
    if (it._tag === "Text") {
      const style = [
        `font-size:${n3(it.size)}px`,
        it.weight !== undefined ? `font-weight:${it.weight}` : "",
        `fill:${it.fill ? paintCss(it.fill, defs, uid) : "none"}`,
        it.fillOpacity !== undefined ? `fill-opacity:${n3(it.fillOpacity)}` : ""
      ].filter(Boolean).join(";")
      const baseline = it.baseline === "middle" ? ` dominant-baseline="central"` : it.baseline === "hanging" ? ` dominant-baseline="hanging"` : ""
      const anchor = it.anchor && it.anchor !== "start" ? ` text-anchor="${it.anchor}"` : ""
      const transform = it.transform ? ` transform="matrix(${it.transform.map(n3).join(" ")})"` : ""
      return `<text x="${n3(it.x)}" y="${n3(it.y)}"${anchor}${baseline}${transform} style="${style}">${esc(it.text)}</text>`
    }
    const style = [
      `fill:${it.fill ? paintCss(it.fill, defs, uid) : "none"}`,
      it.fillOpacity !== undefined ? `fill-opacity:${n3(it.fillOpacity)}` : "",
      it.fillRule === "evenodd" ? "fill-rule:evenodd" : "",
      it.stroke ? `stroke:${paintCss(it.stroke, defs, uid)}` : "",
      it.stroke && it.strokeOpacity !== undefined ? `stroke-opacity:${n3(it.strokeOpacity)}` : "",
      it.stroke ? `stroke-width:${n3(it.strokeWidth ?? 1)}` : "",
      it.stroke && it.lineCap ? `stroke-linecap:${it.lineCap}` : "",
      it.stroke && it.lineJoin ? `stroke-linejoin:${it.lineJoin}` : "",
      it.stroke && it.miterLimit !== undefined ? `stroke-miterlimit:${n3(it.miterLimit)}` : "",
      it.stroke && it.dash?.length ? `stroke-dasharray:${it.dash.map(n3).join(" ")}` : "",
      it.stroke && it.dashOffset !== undefined ? `stroke-dashoffset:${n3(it.dashOffset)}` : ""
    ].filter(Boolean).join(";")
    return `<path d="${esc(it.d)}" style="${style}"/>`
  }).join("")
  const size = [
    v.width !== undefined ? `width:${n3(v.width)}px` : v.height === undefined ? "width:100%" : "",
    v.height !== undefined ? `height:${n3(v.height)}px` : ""
  ].filter(Boolean).join(";")
  const a11y = v.label ? `role="img" aria-label="${esc(v.label)}"` : `aria-hidden="true"`
  const sized = v.width !== undefined || v.height !== undefined ? " ow-vector-sized" : ""
  return `<svg class="ow-vector${sized}" viewBox="${v.viewBox.map(n3).join(" ")}" style="${size}" ${a11y}>${defs.length ? `<defs>${defs.join("")}</defs>` : ""}${body}</svg>`
}

const node = (n: Ir.Node, s?: StateCtx): string => {
  switch (n._tag) {
    case "Stack": {
      const cls = [
        "ow-stack",
        n.direction === "horizontal" ? "ow-row" : "ow-col",
        n.align ? `ow-align-${n.align}` : "",
        n.justify ? `ow-justify-${n.justify}` : ""
      ].filter(Boolean).join(" ")
      const gap = n.gap !== undefined ? ` style="gap:${n.gap}px"` : ""
      const html = (cond: string) => `<div class="${cls}"${gap}${cond}>${n.children.map((c) => node(c, s)).join("")}</div>`
      if (n.when === undefined) return html("")
      return s === undefined ? "" : onlyIf(s, n.when.name, n.when.equals, html) ?? ""
    }
    case "Text":
      return `<div class="ow-text ow-${n.style ?? "body"} ow-tone-${n.tone ?? "default"}">${esc(n.text)}</div>`
    case "Stat":
      return `<div class="ow-stat"><div class="ow-caption ow-tone-muted">${esc(n.label)}</div><div class="ow-title ow-tone-${n.tone ?? "default"}">${esc(n.value)}</div>${n.delta ? `<div class="ow-caption">${esc(n.delta)}</div>` : ""}</div>`
    case "Gauge":
      return n.variant === "ring"
        ? `<div class="ow-gauge ow-ring"><div class="ow-ring-dial"><svg viewBox="0 0 44 44"><circle class="ow-ring-track" cx="22" cy="22" r="19.5"/><circle class="ow-ring-fill ow-tone-${n.tone ?? "default"}" cx="22" cy="22" r="19.5" pathLength="100" stroke-dasharray="${(n.value * 100).toFixed(2)} 100"/></svg><span>${Math.round(n.value * 100)}%</span></div>${n.label ? `<div class="ow-caption ow-tone-muted">${esc(n.label)}</div>` : ""}</div>`
        : `<div class="ow-gauge">${n.label ? `<div class="ow-caption ow-tone-muted">${esc(n.label)}</div>` : ""}<div class="ow-track"><div class="ow-fill ow-tone-${n.tone ?? "default"}" style="width:${pct(n.value)}"></div></div></div>`
    case "Chart":
      return chart(n)
    case "List": {
      const cells = (i: typeof Ir.ListItem.Type) =>
        `<div class="ow-item-title">${esc(i.title)}</div><div class="ow-item-sub">${esc(i.subtitle ?? "")}</div><div class="ow-item-acc">${esc(i.accessory ?? "")}</div>`
      const item = (i: typeof n.items[number], cond: string) =>
        i.action?._tag === "SetState"
          ? setControl(s, i.action, (tag, attrs) => `<${tag} class="ow-item"${cond}${attrs}>${cells(i)}</${tag}>`)
          : `<div class="ow-item"${cond}${i.action ? ` ${actionAttrs(i.action)}` : ""}>${cells(i)}</div>`
      const page = n.page
      const pageVar = page && s?.vars.find((v) => v.name === page.name && v.type === "number")
      return `<div class="ow-list">${n.items.map((i, k) => {
        if (page === undefined) return item(i, "")
        // Paged: each item shows only on its own page.
        if (s === undefined || pageVar === undefined) return k < page.size ? item(i, "") : ""
        return onlyIf(s, page.name, Math.floor(k / page.size), (cond) => item(i, cond)) ?? ""
      }).join("")}</div>`
    }
    case "Image":
      return `<img class="ow-image" src="${esc(n.src)}" alt="${esc(n.alt ?? "")}">`
    case "Badge":
      return `<span class="ow-badge ow-tone-${n.tone ?? "accent"}">${esc(n.label)}</span>`
    case "Button": {
      const a = n.action
      return a._tag === "SetState"
        ? setControl(s, a, (tag, attrs) => `<${tag} class="ow-button"${attrs}>${esc(n.label)}</${tag}>`)
        : `<button class="ow-button" ${actionAttrs(a)}>${esc(n.label)}</button>`
    }
    case "Range":
      return `<div class="ow-range"><div class="ow-range-bar">${n.marker !== undefined ? `<div class="ow-range-marker" style="left:${pct(n.marker)}"></div>` : ""}<div class="ow-range-track">${n.spans.map((s) =>
        `<div class="ow-range-span ow-${s.emphasis}" style="left:${pct(s.from)};width:${pct(Math.max(0, s.to - s.from))}"></div>`
      ).join("")}</div></div>${n.labels?.length ? `<div class="ow-range-labels">${n.labels.map((l) => `<span style="left:${pct(l.at)}">${esc(l.text)}</span>`).join("")}</div>` : ""}</div>`
    case "Html":
      return `<div class="ow-html">${sanitizeRawHtml(n.html)}</div>`
    case "Vector":
      return vector(n)
    case "Raster":
      return node(n.of, s)
  }
}

export const CSS = `
.ow-widget{--fg:#1d1d1f;--bg:#f5f5f7;box-sizing:border-box;padding:16px;border-radius:22px;background:var(--bg);color:var(--fg);
  font:15px/1.25 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;overflow:hidden;display:flex;flex-direction:column;
  box-shadow:0 1px 0 rgba(255,255,255,.5) inset,0 8px 24px rgba(0,0,0,.12)}
.ow-widget>*{flex:1;min-height:0}
.ow-widget>.ow-row{flex:0 0 auto}
.ow-widget *{box-sizing:border-box}
.ow-stack{display:flex;gap:8px;min-width:0}
.ow-col{flex-direction:column}.ow-row{flex-direction:row;align-items:center}
.ow-col>*{max-width:100%}
.ow-align-start{align-items:flex-start}.ow-align-center{align-items:center}.ow-align-end{align-items:flex-end}.ow-align-baseline{align-items:baseline}
.ow-justify-between{justify-content:space-between}.ow-justify-end{justify-content:flex-end}
.ow-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-display{font-size:44px;font-weight:700;letter-spacing:-.02em;line-height:1;font-variant-numeric:tabular-nums}
.ow-title{font-size:22px;font-weight:700;letter-spacing:-.01em}
.ow-headline{font-size:15px;font-weight:600}
.ow-body{font-size:15px}
.ow-caption{font-size:12px}
.ow-mono{font:13px ui-monospace,SFMono-Regular,monospace}
.ow-tone-muted{color:color-mix(in srgb,var(--fg) 68%,transparent)}
.ow-tone-accent{color:#0a64d6}.ow-tone-success{color:#1f8a3b}.ow-tone-warning{color:#b26a00}.ow-tone-danger{color:#c4302b}
.ow-range{padding-top:14px}
.ow-range-bar{position:relative}
.ow-range-track{position:relative;height:12px;border-radius:6px;background:color-mix(in srgb,var(--fg) 16%,transparent)}
.ow-range-span{position:absolute;top:0;bottom:0;border-radius:6px}
.ow-range-span.ow-low{background:color-mix(in srgb,var(--fg) 30%,transparent)}
.ow-range-span.ow-high{background:var(--fg);top:1px;bottom:1px}
.ow-range-marker{position:absolute;top:-13px;width:9px;height:9px;margin-left:-4.5px;border-radius:50%;background:var(--fg)}
.ow-range-labels{position:relative;height:18px;margin-top:5px;font-size:12px;color:color-mix(in srgb,var(--fg) 68%,transparent)}
.ow-range-labels span{position:absolute;transform:translateX(-50%);white-space:nowrap}
.ow-list{display:flex;flex-direction:column;gap:9px}
.ow-item{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1.3fr) auto;gap:8px;align-items:baseline;font-size:14px}
.ow-item>div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-item-title{font-weight:600}.ow-item-sub{color:color-mix(in srgb,var(--fg) 68%,transparent)}.ow-item-acc{font-weight:600;text-align:right}
.ow-row>.ow-row,.ow-row>.ow-badge,.ow-row>.ow-button,.ow-row>.ow-ring{flex-shrink:0}
.ow-col:not(.ow-align-center):not(.ow-align-end)>.ow-badge,.ow-col:not(.ow-align-center):not(.ow-align-end)>.ow-button{align-self:flex-start}
.ow-row>.ow-gauge:not(.ow-ring),.ow-row>.ow-chart,.ow-row>.ow-range,.ow-row>.ow-list{flex:1 1 0;min-width:0}
.ow-ring{display:flex;flex-direction:column;align-items:center;gap:4px}
.ow-ring-dial{position:relative;width:44px;height:44px}
.ow-ring-dial svg{width:44px;height:44px;display:block;transform:rotate(-90deg)}
.ow-ring-dial circle{fill:none;stroke-width:5}
.ow-ring-track{stroke:color-mix(in srgb,var(--fg) 16%,transparent)}
.ow-ring-fill{stroke:currentColor;stroke-linecap:round}
.ow-ring-dial span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.ow-track{height:8px;border-radius:4px;background:color-mix(in srgb,var(--fg) 16%,transparent);overflow:hidden}
.ow-fill{height:100%;background:currentColor}
.ow-chart{margin:0;display:flex;flex-direction:column;gap:4px;min-width:0}
.ow-chart-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;min-width:0}
.ow-chart-head>.ow-caption{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-chart-legend{display:flex;gap:8px;font-size:10px;color:color-mix(in srgb,var(--fg) 68%,transparent);white-space:nowrap;flex-shrink:0}
.ow-chart-legend i{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:3px;vertical-align:1px}
.ow-chart-body{display:flex;gap:4px;align-items:flex-start}
.ow-chart-main{flex:1;min-width:0}
.ow-chart-plot{position:relative}
.ow-chart-plot svg{width:100%;height:40px;display:block;overflow:visible}
.ow-chart-grid{stroke:color-mix(in srgb,var(--fg) 18%,transparent);stroke-width:.5px;vector-effect:non-scaling-stroke}
.ow-chart-tlabel{position:absolute;right:0;font-size:9px;line-height:1;white-space:nowrap}
.ow-chart-y{height:48px;display:flex;flex-direction:column;justify-content:space-between;font-size:9px;line-height:1;color:color-mix(in srgb,var(--fg) 68%,transparent);font-variant-numeric:tabular-nums;text-align:right;margin:-4px 0}
.ow-chart-x{position:relative;height:12px;margin-top:3px;font-size:9px;line-height:12px;color:color-mix(in srgb,var(--fg) 68%,transparent)}
.ow-chart-x span{position:absolute;white-space:nowrap}
.ow-vector{display:block;flex-shrink:1;min-width:0;overflow:hidden}
.ow-row>.ow-vector-sized{flex-shrink:0}
.ow-badge{display:inline-block;white-space:nowrap;padding:1px 7px;border-radius:999px;font-size:12px;font-weight:600;background:color-mix(in srgb,currentColor 14%,transparent)}
label.ow-button,span.ow-button{display:inline-block;user-select:none;-webkit-user-select:none}
label.ow-item{cursor:pointer}
.ow-button[data-ow-disabled]{opacity:.35;cursor:default}
.ow-state{display:none}
.ow-button{white-space:nowrap;font:inherit;font-weight:600;border:0;border-radius:999px;padding:5px 12px;background:color-mix(in srgb,var(--fg) 12%,transparent);color:var(--fg);cursor:pointer}
.ow-image{max-width:100%;border-radius:10px}
.ow-stat{display:flex;flex-direction:column}
`

let seq = 0

export interface RenderOptions {
  /** Initial state values (default: the widget's defaults). */
  readonly state?: State.Values
  /** Prefix for the radio ids of this widget's state; default a fresh `ow-s<n>`. Must be unique on the page. */
  readonly uid?: string
}

/** The hidden radios and the stylesheet that drive a widget's state. */
const stateMarkup = (s: StateCtx, values: State.Values): string => {
  const radios = s.vars.map((v) =>
    State.domain(v).map((value, i) =>
      `<input type="radio" class="ow-state" hidden name="${s.uid}-${v.name}" id="${s.uid}-${v.name}-${i}"${values[v.name] === value ? " checked" : ""}>`
    ).join("")
  ).join("")
  const rules = [...s.used].map((id) =>
    `#${id}:not(:checked)~[data-ow-if~="${id}"],#${id}:not(:checked)~* [data-ow-if~="${id}"]{display:none!important}` +
    `#${id}:checked~* label[data-ow-set][for="${id}"]{background:var(--fg);color:var(--bg);cursor:default}`
  ).join("")
  return `${radios}<style>${rules}</style>`
}

/** One widget as an HTML fragment (needs `CSS` on the page). State works without scripts. */
export const render = (w: Ir.Widget, options: RenderOptions = {}): string => {
  const { width, height } = SIZES[w.size]
  const vars = [
    w.appearance?.background ? `--bg:${w.appearance.background}` : "",
    w.appearance?.foreground ? `--fg:${w.appearance.foreground}` : ""
  ].filter(Boolean).join(";")
  const s: StateCtx | undefined = w.state?.length
    ? { uid: options.uid ?? `ow-s${++seq}`, vars: w.state, used: new Set() }
    : undefined
  const body = node(w.root, s)
  const state = s ? stateMarkup(s, State.normalize(w.state, options.state)) : ""
  return `<div class="ow-widget ow-size-${w.size}" style="width:${width}px;height:${height}px;${vars}" aria-label="${esc(w.title)}">${state}${body}</div>`
}

export const WebOutput: Adapters.OutputAdapter<string> = {
  name: "web",
  capabilities: {
    nodes: new Set<Ir.NodeTag>(["Stack", "Text", "Stat", "Gauge", "Chart", "List", "Image", "Badge", "Button", "Range", "Html", "Raster", "Vector"])
  },
  render: (w) => Effect.succeed(render(w))
}
