/**
 * Raster snapshots (fidelity level 3): the pages a host rasterizes for nodes
 * a native surface can't draw.
 *
 *   <dataDir>/instances/<id>.<size>.raster/<path>.html   written by widgetd
 *   <dataDir>/instances/<id>.<size>.raster/<path>.png    written by the host (2x)
 *
 * A target is every `Html` node and every `Raster` node (whose `of` is drawn)
 * that isn't inside another target. `<path>` is the node's index path from the
 * widget's root: the child indexes of the stacks on the way, joined with
 * dots (`0`, `1.2`); `root` when the root itself is the target. The page shows
 * just that node through `@omniwidget/web`, with the widget's colours, on a
 * transparent background, at most as wide as the widget's content box and
 * otherwise as small as its content. Hosts snapshot the `.ow-widget` element
 * at 2x; native renderers draw `<path>.png` at half its pixel size.
 */
import { CSS, render, SIZES } from "@omniwidget/web"
import type { Ir } from "@omniwidget/core"

export interface RasterTarget {
  /** File name stem: `root`, `0`, `1.2`, … */
  readonly path: string
  /** What to draw: the `Html` node, or a `Raster` node's `of`. */
  readonly node: Ir.Node
}

export const rasterPathName = (path: ReadonlyArray<number>): string => (path.length === 0 ? "root" : path.join("."))

/** Nodes of `root` that need a snapshot, with their index paths. */
export const rasterTargets = (root: Ir.Node): ReadonlyArray<RasterTarget> => {
  const walk = (node: Ir.Node, path: ReadonlyArray<number>): ReadonlyArray<RasterTarget> => {
    switch (node._tag) {
      case "Html":
        return [{ path: rasterPathName(path), node }]
      case "Raster":
        return [{ path: rasterPathName(path), node: node.of }]
      case "Stack":
        return node.children.flatMap((child, i) => walk(child, [...path, i]))
      default:
        return []
    }
  }
  return walk(root, [])
}

/** Widget padding in both renderers. */
const PADDING = 16

/** A page with one node, for a host to snapshot. */
export const rasterPage = (widget: Ir.Widget, node: Ir.Node): string => {
  const maxWidth = SIZES[widget.size].width - 2 * PADDING
  const maxHeight = SIZES[widget.size].height - 2 * PADDING
  const body = render({ ...widget, root: node } as Ir.Widget)
  return `<!doctype html><html><head><meta charset="utf-8"><title>raster</title>
<style>${CSS}
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
.ow-widget{display:block!important;width:fit-content!important;height:auto!important;max-width:${maxWidth}px;max-height:${maxHeight}px;
  padding:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important}
.ow-widget>*{flex:none}</style></head>
<body>${body}</body></html>
`
}
