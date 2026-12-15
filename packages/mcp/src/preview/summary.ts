/**
 * A short plain-text description of a rendered widget, for the preview's
 * `ui/update-model-context`: what the user is looking at, in a few lines the
 * model can read without the IR.
 */
import type { Ir } from "@omniwidget/core"

const MAX_LENGTH = 800

const lines = (n: Ir.Node): Array<string> => {
  switch (n._tag) {
    case "Stack": {
      const children = n.children.map(lines)
      // A row of short parts reads best on one line.
      return n.direction === "horizontal" && children.every((c) => c.length <= 1)
        ? [children.flat().join(" · ")].filter(Boolean)
        : children.flat()
    }
    case "Text":
      return [n.text]
    case "Stat":
      return [`${n.label}: ${n.value}${n.delta ? ` (${n.delta})` : ""}`]
    case "Gauge":
      return [`${n.label ? `${n.label}: ` : ""}${Math.round(n.value * 100)}%`]
    case "Chart": {
      const values = n.points.filter((p): p is number => p !== null)
      const range = values.length ? `, ${Math.min(...values)}–${Math.max(...values)}` : ""
      const more = n.series?.length ? `, ${n.series.length + 1} series` : ""
      return [`${n.label ?? "Chart"} (${n.kind} chart, ${n.points.length} points${range}${more})`]
    }
    case "List":
      return n.items.map((i) => ["-", i.title, i.subtitle, i.accessory].filter(Boolean).join(" "))
    case "Image":
      return n.alt ? [`[image: ${n.alt}]`] : []
    case "Badge":
      return [`[${n.label}]`]
    case "Button":
      return [`[button: ${n.label}]`]
    case "Range":
      return n.labels?.length ? [n.labels.map((l) => l.text).join(" … ")] : []
    case "Html":
      return ["[custom HTML]"]
    case "Vector":
      return n.label ? [`[picture: ${n.label}]`] : []
    case "Raster":
      return lines(n.of)
  }
}

export const summarize = (widget: Ir.Widget): string => {
  const body = lines(widget.root).filter((l) => l.trim() !== "").join("\n")
  const text = `The omniwidget preview shows the widget "${widget.title}" (${widget.size}):\n${body}`
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text
}
