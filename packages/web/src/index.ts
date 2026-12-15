/**
 * Web output adapter: IR → self-contained HTML/CSS. Used for chat previews
 * (MCP Apps), the companion app's web tiles, and docs.
 */
import { Effect } from "effect"
import { Adapters, type Ir } from "@omniwidget/core"

/** Point sizes for each widget size, matching macOS widget proportions. */
export const SIZES: Record<Ir.Size, { readonly width: number; readonly height: number }> = {
  small: { width: 170, height: 170 },
  medium: { width: 364, height: 170 },
  large: { width: 364, height: 382 },
  wide: { width: 540, height: 170 }
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const pct = (f: number) => `${(f * 100).toFixed(2)}%`

const actionAttrs = (a: Ir.Action) =>
  a._tag === "OpenUrl"
    ? `data-ow-open="${esc(a.url)}"`
    : a._tag === "Prompt"
    ? `data-ow-prompt="${esc(a.text)}"`
    : `data-ow-run="${esc(a.command)}"`

const node = (n: Ir.Node): string => {
  switch (n._tag) {
    case "Stack": {
      const cls = [
        "ow-stack",
        n.direction === "horizontal" ? "ow-row" : "ow-col",
        n.align ? `ow-align-${n.align}` : "",
        n.justify ? `ow-justify-${n.justify}` : ""
      ].filter(Boolean).join(" ")
      const gap = n.gap !== undefined ? ` style="gap:${n.gap}px"` : ""
      return `<div class="${cls}"${gap}>${n.children.map(node).join("")}</div>`
    }
    case "Text":
      return `<div class="ow-text ow-${n.style ?? "body"} ow-tone-${n.tone ?? "default"}">${esc(n.text)}</div>`
    case "Stat":
      return `<div class="ow-stat"><div class="ow-caption ow-tone-muted">${esc(n.label)}</div><div class="ow-title ow-tone-${n.tone ?? "default"}">${esc(n.value)}</div>${n.delta ? `<div class="ow-caption">${esc(n.delta)}</div>` : ""}</div>`
    case "Gauge":
      return n.variant === "ring"
        ? `<div class="ow-gauge ow-ring"><div class="ow-ring-dial"><svg viewBox="0 0 44 44"><circle class="ow-ring-track" cx="22" cy="22" r="19.5"/><circle class="ow-ring-fill ow-tone-${n.tone ?? "default"}" cx="22" cy="22" r="19.5" pathLength="100" stroke-dasharray="${(n.value * 100).toFixed(2)} 100"/></svg><span>${Math.round(n.value * 100)}%</span></div>${n.label ? `<div class="ow-caption ow-tone-muted">${esc(n.label)}</div>` : ""}</div>`
        : `<div class="ow-gauge">${n.label ? `<div class="ow-caption ow-tone-muted">${esc(n.label)}</div>` : ""}<div class="ow-track"><div class="ow-fill ow-tone-${n.tone ?? "default"}" style="width:${pct(n.value)}"></div></div></div>`
    case "Chart": {
      const values = n.points.filter((p): p is number => p !== null)
      // Bars stand on zero; a line fills the height between its extremes.
      const max = n.kind === "line" && values.length ? Math.max(...values) : Math.max(1, ...values)
      const min = n.kind === "line" && values.length ? Math.min(...values) : Math.min(0, ...values)
      const step = 100 / Math.max(1, n.points.length - 1)
      const y = (v: number) => 30 - ((v - min) / (max - min || 1)) * 28 - 1
      const body = n.kind === "line"
        ? `<polyline fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${n.points.map((p, i) => p === null ? "" : `${i * step},${y(p)}`).filter(Boolean).join(" ")}"/>`
        : n.points.map((p, i) => p === null ? "" : `<rect x="${i * (100 / n.points.length) + 1}" width="${100 / n.points.length - 2}" y="${y(p)}" height="${30 - y(p)}" fill="currentColor"/>`).join("")
      return `<figure class="ow-chart">${n.label ? `<figcaption class="ow-caption ow-tone-muted">${esc(n.label)}</figcaption>` : ""}<svg viewBox="0 0 100 30" preserveAspectRatio="none">${body}</svg></figure>`
    }
    case "List":
      return `<div class="ow-list">${n.items.map((i) =>
        `<div class="ow-item"${i.action ? ` ${actionAttrs(i.action)}` : ""}><div class="ow-item-title">${esc(i.title)}</div><div class="ow-item-sub">${esc(i.subtitle ?? "")}</div><div class="ow-item-acc">${esc(i.accessory ?? "")}</div></div>`
      ).join("")}</div>`
    case "Image":
      return `<img class="ow-image" src="${esc(n.src)}" alt="${esc(n.alt ?? "")}">`
    case "Badge":
      return `<span class="ow-badge ow-tone-${n.tone ?? "accent"}">${esc(n.label)}</span>`
    case "Button":
      return `<button class="ow-button" ${actionAttrs(n.action)}>${esc(n.label)}</button>`
    case "Range":
      return `<div class="ow-range"><div class="ow-range-bar">${n.marker !== undefined ? `<div class="ow-range-marker" style="left:${pct(n.marker)}"></div>` : ""}<div class="ow-range-track">${n.spans.map((s) =>
        `<div class="ow-range-span ow-${s.emphasis}" style="left:${pct(s.from)};width:${pct(Math.max(0, s.to - s.from))}"></div>`
      ).join("")}</div></div>${n.labels?.length ? `<div class="ow-range-labels">${n.labels.map((l) => `<span style="left:${pct(l.at)}">${esc(l.text)}</span>`).join("")}</div>` : ""}</div>`
    case "Html":
      return `<div class="ow-html">${n.html}</div>`
    case "Raster":
      return node(n.of)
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
.ow-chart{margin:0}.ow-chart svg{width:100%;height:40px;display:block}
.ow-badge{display:inline-block;white-space:nowrap;padding:1px 7px;border-radius:999px;font-size:12px;font-weight:600;background:color-mix(in srgb,currentColor 14%,transparent)}
.ow-button{white-space:nowrap;font:inherit;font-weight:600;border:0;border-radius:999px;padding:5px 12px;background:color-mix(in srgb,var(--fg) 12%,transparent);color:var(--fg);cursor:pointer}
.ow-image{max-width:100%;border-radius:10px}
.ow-stat{display:flex;flex-direction:column}
`

/** One widget as an HTML fragment (needs `CSS` on the page). */
export const render = (w: Ir.Widget): string => {
  const { width, height } = SIZES[w.size]
  const vars = [
    w.appearance?.background ? `--bg:${w.appearance.background}` : "",
    w.appearance?.foreground ? `--fg:${w.appearance.foreground}` : ""
  ].filter(Boolean).join(";")
  return `<div class="ow-widget ow-size-${w.size}" style="width:${width}px;height:${height}px;${vars}" aria-label="${esc(w.title)}">${node(w.root)}</div>`
}

export const WebOutput: Adapters.OutputAdapter<string> = {
  name: "web",
  capabilities: {
    nodes: new Set<Ir.NodeTag>(["Stack", "Text", "Stat", "Gauge", "Chart", "List", "Image", "Badge", "Button", "Range", "Html", "Raster"])
  },
  render: (w) => Effect.succeed(render(w))
}
