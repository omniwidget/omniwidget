/**
 * Lowers a widget tree to what an output surface can draw.
 *
 * Unsupported nodes are wrapped in `Raster`, meaning "draw this one as an
 * image snapshot". A surface that can't show images either gets the node's
 * text fallback or loses the node.
 */
import type { Node, NodeTag } from "./Ir.ts"

export interface Capabilities {
  readonly nodes: ReadonlySet<NodeTag>
}

export const lower = (node: Node, caps: Capabilities): Node | undefined => {
  if (node._tag === "Stack") {
    if (!caps.nodes.has("Stack")) return wrap(node, caps)
    const children = node.children.flatMap((child) => {
      const lowered = lower(child, caps)
      return lowered === undefined ? [] : [lowered]
    })
    return { ...node, children }
  }
  return caps.nodes.has(node._tag) ? node : wrap(node, caps)
}

const wrap = (node: Node, caps: Capabilities): Node | undefined =>
  caps.nodes.has("Raster") ? { _tag: "Raster", of: node } : undefined

/** Nodes in the tree that need a snapshot before the surface can show them. */
export const rasterTargets = (node: Node): ReadonlyArray<Node> => {
  switch (node._tag) {
    case "Raster":
      return [node.of]
    case "Stack":
      return node.children.flatMap(rasterTargets)
    default:
      return []
  }
}
