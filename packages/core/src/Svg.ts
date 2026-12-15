/**
 * SVG → `Vector`: reads an `<svg>` element into the IR's normalized vector
 * node, or says why it can't (then the HTML dialect keeps it as `Html`).
 *
 * The subset (see docs/html-dialect.md, "Vector graphics"):
 *
 *   <svg viewBox width height aria-label data-tone>, <g transform>, <path d>,
 *   <rect rx ry>, <circle>, <ellipse>, <line>, <polyline>, <polygon>,
 *   <text> (one line, text-anchor, dominant-baseline), <linearGradient>,
 *   <radialGradient>, <stop>, <defs>, <title>, <desc>, <metadata>
 *
 *   fill, stroke, stroke-width, stroke-linecap, stroke-linejoin,
 *   stroke-miterlimit, stroke-dasharray, stroke-dashoffset, opacity,
 *   fill-opacity, stroke-opacity, fill-rule, color, display, visibility,
 *   font-size, font-weight, text-anchor, dominant-baseline — as attributes or
 *   in `style`
 *
 *   colours: hex, rgb()/rgba(), hsl()/hsla(), CSS names, `currentColor`, and
 *   the widget's colours `var(--fg)`, `var(--bg)`, `var(--muted)`,
 *   `var(--accent)`, `var(--success)`, `var(--warning)`, `var(--danger)`
 *
 * Everything is resolved here: transforms are multiplied into the path
 * coordinates, arcs become cubic Béziers, shapes become paths, styles are
 * inherited, group opacity is folded into each shape, gradients are moved
 * into viewBox units. Renderers only draw paths and text.
 */
import { type ChildNode, Element, isTag, isText, Text } from "domhandler"
import { parseDocument } from "htmlparser2"
import {
  MAX_PATH_LENGTH,
  MAX_VECTOR_ITEMS,
  type Paint,
  type Vector,
  type VectorColor,
  type VectorItem
} from "./Ir.ts"

export type SvgResult =
  | { readonly _tag: "Vector"; readonly vector: Vector }
  | { readonly _tag: "Unsupported"; readonly reason: string }

class Unsupported extends Error {}
const fail = (reason: string): never => {
  throw new Unsupported(reason)
}

/** An `<svg>` element as a `Vector`, or the reason it stays web content. */
export const fromElement = (svg: Element): SvgResult => {
  try {
    return { _tag: "Vector", vector: convert(lowerCased(svg)) }
  } catch (e) {
    if (e instanceof Unsupported) return { _tag: "Unsupported", reason: e.message }
    return { _tag: "Unsupported", reason: `could not read the SVG (${e instanceof Error ? e.message : String(e)})` }
  }
}

/** The first `<svg>` in some markup as a `Vector` (for warnings and tests). */
export const fromMarkup = (html: string): SvgResult => {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true })
  const find = (nodes: ReadonlyArray<ChildNode>): Element | undefined => {
    for (const n of nodes) {
      if (!isTag(n)) continue
      if (n.name === "svg") return n
      const inner = find(n.children)
      if (inner) return inner
    }
    return undefined
  }
  const svg = find(doc.children)
  return svg ? fromElement(svg) : { _tag: "Unsupported", reason: "no <svg> element" }
}

/**
 * A copy with lowercase element and attribute names: htmlparser2 keeps SVG's
 * camelCase for some names (`linearGradient`) and not others (`viewbox`).
 */
const lowerCased = (el: Element): Element =>
  new Element(
    el.name.toLowerCase(),
    Object.fromEntries(Object.entries(el.attribs).map(([k, v]) => [k.toLowerCase(), v])),
    el.children.flatMap((c): Array<ChildNode> => (isTag(c) ? [lowerCased(c)] : isText(c) ? [new Text(c.data)] : []))
  )

// ── matrices ───────────────────────────────────────────────────────────────

type Matrix = readonly [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]
/** `m · n`: apply `n`, then `m`. */
const mul = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5]
]
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
/** How much the matrix scales lengths (exact for uniform scale and rotation). */
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
const isIdentity = (m: Matrix) => m.every((v, i) => v === IDENTITY[i])

const numbers = (s: string): Array<number> => {
  const out: Array<number> = []
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) out.push(Number(m[0]))
  return out
}

export const parseTransform = (raw: string): Matrix => {
  let m = IDENTITY
  const re = /\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)\s*,?/giy
  let rest = raw.trim()
  if (rest === "" || rest === "none") return m
  let match: RegExpExecArray | null
  let consumed = 0
  re.lastIndex = 0
  while ((match = re.exec(rest)) !== null) {
    consumed = re.lastIndex
    const a = numbers(match[2]!)
    const op = match[1]!.toLowerCase()
    let t: Matrix
    if (op === "matrix") {
      if (a.length !== 6) fail("transform matrix() needs 6 numbers")
      t = a as unknown as Matrix
    } else if (op === "translate") t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]
    else if (op === "scale") t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]
    else if (op === "rotate") {
      const r = ((a[0] ?? 0) * Math.PI) / 180
      const [cx, cy] = [a[1] ?? 0, a[2] ?? 0]
      const cos = Math.cos(r)
      const sin = Math.sin(r)
      t = mul(mul([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -cx, -cy])
    } else if (op === "skewx") t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]
    else t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]
    m = mul(m, t)
  }
  rest = rest.slice(consumed).trim()
  if (rest !== "") fail(`unsupported transform "${raw.trim()}"`)
  return m
}

// ── path data ──────────────────────────────────────────────────────────────

/** An absolute path command: M/L (x y), Q (x1 y1 x y), C (x1 y1 x2 y2 x y), Z. */
interface Cmd {
  readonly c: "M" | "L" | "Q" | "C" | "Z"
  readonly p: ReadonlyArray<number>
}

const ARITY: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }

/** Path data tokens; arc flags may be written without separators ("a1 1 0 01 1 1"). */
const tokenize = (d: string): Array<string | number> => {
  const out: Array<string | number> = []
  let i = 0
  let cmd = ""
  let argIndex = 0
  const num = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
  while (i < d.length) {
    const ch = d[i]!
    if (/[\s,]/.test(ch)) {
      i++
      continue
    }
    if (/[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) {
      out.push(ch)
      cmd = ch.toLowerCase()
      argIndex = 0
      i++
      continue
    }
    // Arc flags (arguments 4 and 5 of each 7) are a single 0 or 1.
    const k = cmd === "a" ? argIndex % 7 : -1
    if ((k === 3 || k === 4) && (ch === "0" || ch === "1")) {
      out.push(ch === "1" ? 1 : 0)
      argIndex++
      i++
      continue
    }
    num.lastIndex = i
    const m = num.exec(d)
    if (!m) fail(`bad path data near "${d.slice(i, i + 12)}"`)
    out.push(Number(m![0]))
    argIndex++
    i = num.lastIndex
  }
  return out
}

/** Arc (SVG endpoint parameterization) → cubic Béziers, from the SVG spec's implementation notes. */
const arcToCubics = (
  x1: number, y1: number, rx: number, ry: number, angle: number, large: boolean, sweep: boolean, x2: number, y2: number
): Array<Cmd> => {
  if (x1 === x2 && y1 === y2) return []
  rx = Math.abs(rx)
  ry = Math.abs(ry)
  if (rx === 0 || ry === 0) return [{ c: "L", p: [x2, y2] }]
  const phi = (angle * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (x1 - x2) / 2
  const dy = (y1 - y2) / 2
  const x1p = cos * dx + sin * dy
  const y1p = -sin * dx + cos * dy
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
  if (lambda > 1) {
    rx *= Math.sqrt(lambda)
    ry *= Math.sqrt(lambda)
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
  const coef = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den))
  const cxp = (coef * rx * y1p) / ry
  const cyp = (-coef * ry * x1p) / rx
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
  let delta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
  if (!sweep && delta > 0) delta -= 2 * Math.PI
  if (sweep && delta < 0) delta += 2 * Math.PI
  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9))
  const step = delta / segments
  const k = (4 / 3) * Math.tan(step / 4)
  const point = (t: number): [number, number] => {
    const x = rx * Math.cos(t)
    const y = ry * Math.sin(t)
    return [cos * x - sin * y + cx, sin * x + cos * y + cy]
  }
  const deriv = (t: number): [number, number] => {
    const x = -rx * Math.sin(t)
    const y = ry * Math.cos(t)
    return [cos * x - sin * y, sin * x + cos * y]
  }
  const out: Array<Cmd> = []
  for (let i = 0; i < segments; i++) {
    const t1 = theta1 + i * step
    const t2 = t1 + step
    const [px1, py1] = point(t1)
    const [px2, py2] = i === segments - 1 ? [x2, y2] : point(t2)
    const [d1x, d1y] = deriv(t1)
    const [d2x, d2y] = deriv(t2)
    out.push({ c: "C", p: [px1 + k * d1x, py1 + k * d1y, px2 - k * d2x, py2 - k * d2y, px2, py2] })
  }
  return out
}

/** Any SVG path data → absolute M/L/Q/C/Z commands. */
export const parsePath = (d: string): Array<Cmd> => {
  if (d.length > MAX_PATH_LENGTH) fail("path data is too long")
  const tokens = tokenize(d)
  const out: Array<Cmd> = []
  let i = 0
  let x = 0
  let y = 0
  let sx = 0
  let sy = 0
  /** The last control point, for S and T. */
  let lastC: [number, number] | undefined
  let lastQ: [number, number] | undefined
  let cmd = ""
  while (i < tokens.length) {
    const t = tokens[i]
    if (typeof t === "string") {
      cmd = t
      i++
      if (cmd === "z" || cmd === "Z") {
        out.push({ c: "Z", p: [] })
        x = sx
        y = sy
        lastC = lastQ = undefined
        continue
      }
    } else if (cmd === "" || cmd === "z" || cmd === "Z") fail("path data must start with a command")
    const lower = cmd.toLowerCase()
    const rel = cmd === lower
    const n = ARITY[lower]!
    const args = tokens.slice(i, i + n)
    if (args.length < n || args.some((a) => typeof a !== "number")) fail(`incomplete "${cmd}" in path data`)
    i += n
    const a = args as Array<number>
    const ox = rel ? x : 0
    const oy = rel ? y : 0
    let nextC: [number, number] | undefined
    let nextQ: [number, number] | undefined
    switch (lower) {
      case "m":
        x = a[0]! + ox
        y = a[1]! + oy
        sx = x
        sy = y
        out.push({ c: "M", p: [x, y] })
        // Further pairs after M are implicit L.
        cmd = rel ? "l" : "L"
        break
      case "l":
        x = a[0]! + ox
        y = a[1]! + oy
        out.push({ c: "L", p: [x, y] })
        break
      case "h":
        x = a[0]! + ox
        out.push({ c: "L", p: [x, y] })
        break
      case "v":
        y = a[0]! + oy
        out.push({ c: "L", p: [x, y] })
        break
      case "c": {
        const p = [a[0]! + ox, a[1]! + oy, a[2]! + ox, a[3]! + oy, a[4]! + ox, a[5]! + oy]
        out.push({ c: "C", p })
        nextC = [p[2]!, p[3]!]
        x = p[4]!
        y = p[5]!
        break
      }
      case "s": {
        const c1: [number, number] = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y]
        const p = [c1[0], c1[1], a[0]! + ox, a[1]! + oy, a[2]! + ox, a[3]! + oy]
        out.push({ c: "C", p })
        nextC = [p[2]!, p[3]!]
        x = p[4]!
        y = p[5]!
        break
      }
      case "q": {
        const p = [a[0]! + ox, a[1]! + oy, a[2]! + ox, a[3]! + oy]
        out.push({ c: "Q", p })
        nextQ = [p[0]!, p[1]!]
        x = p[2]!
        y = p[3]!
        break
      }
      case "t": {
        const c1: [number, number] = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y]
        const p = [c1[0], c1[1], a[0]! + ox, a[1]! + oy]
        out.push({ c: "Q", p })
        nextQ = c1
        x = p[2]!
        y = p[3]!
        break
      }
      case "a": {
        const ex = a[5]! + ox
        const ey = a[6]! + oy
        out.push(...arcToCubics(x, y, a[0]!, a[1]!, a[2]!, a[3] !== 0, a[4] !== 0, ex, ey))
        x = ex
        y = ey
        break
      }
    }
    if (out.length > 0 && out[0]!.c !== "M") fail("path data must start with M")
    lastC = nextC
    lastQ = nextQ
  }
  return out
}

const K = 0.5522847498
/** An ellipse as four cubic Béziers, clockwise from the right. */
const ellipsePath = (cx: number, cy: number, rx: number, ry: number): Array<Cmd> => [
  { c: "M", p: [cx + rx, cy] },
  { c: "C", p: [cx + rx, cy + K * ry, cx + K * rx, cy + ry, cx, cy + ry] },
  { c: "C", p: [cx - K * rx, cy + ry, cx - rx, cy + K * ry, cx - rx, cy] },
  { c: "C", p: [cx - rx, cy - K * ry, cx - K * rx, cy - ry, cx, cy - ry] },
  { c: "C", p: [cx + K * rx, cy - ry, cx + rx, cy - K * ry, cx + rx, cy] },
  { c: "Z", p: [] }
]

const rectPath = (x: number, y: number, w: number, h: number, rx: number, ry: number): Array<Cmd> => {
  if (rx <= 0 || ry <= 0) {
    return [{ c: "M", p: [x, y] }, { c: "L", p: [x + w, y] }, { c: "L", p: [x + w, y + h] }, { c: "L", p: [x, y + h] }, { c: "Z", p: [] }]
  }
  const kx = K * rx
  const ky = K * ry
  return [
    { c: "M", p: [x + rx, y] },
    { c: "L", p: [x + w - rx, y] },
    { c: "C", p: [x + w - rx + kx, y, x + w, y + ry - ky, x + w, y + ry] },
    { c: "L", p: [x + w, y + h - ry] },
    { c: "C", p: [x + w, y + h - ry + ky, x + w - rx + kx, y + h, x + w - rx, y + h] },
    { c: "L", p: [x + rx, y + h] },
    { c: "C", p: [x + rx - kx, y + h, x, y + h - ry + ky, x, y + h - ry] },
    { c: "L", p: [x, y + ry] },
    { c: "C", p: [x, y + ry - ky, x + rx - kx, y, x + rx, y] },
    { c: "Z", p: [] }
  ]
}

/** The bounding box of path commands (curves sampled), for objectBoundingBox gradients. */
const bbox = (cmds: ReadonlyArray<Cmd>) => {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  let cx = 0
  let cy = 0
  for (const c of cmds) {
    if (c.c === "M" || c.c === "L") {
      ;[cx, cy] = [c.p[0]!, c.p[1]!]
      add(cx, cy)
    } else if (c.c === "Q" || c.c === "C") {
      const pts = c.c === "Q"
        ? [[cx, cy], [c.p[0]!, c.p[1]!], [c.p[2]!, c.p[3]!]]
        : [[cx, cy], [c.p[0]!, c.p[1]!], [c.p[2]!, c.p[3]!], [c.p[4]!, c.p[5]!]]
      for (let s = 1; s <= 16; s++) {
        const t = s / 16
        // de Casteljau
        let row = pts.map((p) => [...p] as [number, number])
        while (row.length > 1) row = row.slice(1).map((p, i) => [row[i]![0] + (p[0] - row[i]![0]) * t, row[i]![1] + (p[1] - row[i]![1]) * t] as [number, number])
        add(row[0]![0], row[0]![1])
      }
      ;[cx, cy] = pts[pts.length - 1] as [number, number]
    }
  }
  return minX === Infinity ? { x: 0, y: 0, w: 0, h: 0 } : { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

const fmt = (n: number): string => {
  const s = (Math.round(n * 1000) / 1000).toFixed(3).replace(/\.?0+$/, "")
  return s === "-0" ? "0" : s
}
const round = (n: number) => Number(fmt(n))

const serialize = (cmds: ReadonlyArray<Cmd>, m: Matrix): string =>
  cmds.map((c) => {
    const pts: Array<string> = []
    for (let i = 0; i < c.p.length; i += 2) {
      const [x, y] = apply(m, c.p[i]!, c.p[i + 1]!)
      pts.push(fmt(x), fmt(y))
    }
    return [c.c, ...pts].join(" ")
  }).join(" ")

// ── colours ────────────────────────────────────────────────────────────────

const NAMED = Object.fromEntries(
  ("aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 " +
    "blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 " +
    "chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b " +
    "darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b " +
    "darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f " +
    "darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 " +
    "deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 " +
    "fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f " +
    "grey:808080 honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa " +
    "lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff " +
    "lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a " +
    "lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de " +
    "lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa " +
    "mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee " +
    "mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa " +
    "mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 " +
    "orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee " +
    "palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 " +
    "purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 " +
    "sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd " +
    "slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 " +
    "tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32")
    .split(" ").map((e) => e.split(":") as [string, string])
)

const WIDGET_COLORS: Record<string, Extract<VectorColor, { _tag: "Tone" }>["tone"]> = {
  fg: "default",
  foreground: "default",
  bg: "background",
  background: "background",
  muted: "muted",
  accent: "accent",
  success: "success",
  warning: "warning",
  danger: "danger"
}

const hex2 = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0")

/** A colour with its alpha split out; `undefined` for `none`/`transparent`. */
interface Solid {
  readonly color: VectorColor
  readonly alpha: number
}

const hsl = (h: number, s: number, l: number): [number, number, number] => {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [f(0) * 255, f(8) * 255, f(4) * 255]
}

/** A CSS colour (no `url()`); `current` is what `currentColor` means here. */
const parseColor = (raw: string, current: Solid): Solid | undefined => {
  const v = raw.trim().toLowerCase()
  if (v === "none" || v === "transparent") return undefined
  if (v === "currentcolor") return current
  const variable = /^var\(\s*--(?:ow-)?([a-z]+)\s*(?:,[^)]*)?\)$/.exec(v)
  if (variable) {
    const tone = WIDGET_COLORS[variable[1]!]
    if (tone === undefined) fail(`unknown colour variable "${raw.trim()}": use var(--fg), var(--bg), var(--muted), var(--accent), var(--success), var(--warning) or var(--danger)`)
    return { color: { _tag: "Tone", tone: tone! }, alpha: 1 }
  }
  const named = NAMED[v]
  if (named) return { color: { _tag: "Color", color: `#${named}` }, alpha: 1 }
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v)
  if (hex) {
    let h = hex[1]!
    if (h.length <= 4) h = [...h].map((c) => c + c).join("")
    return { color: { _tag: "Color", color: `#${h.slice(0, 6)}` }, alpha: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 }
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(v)
  if (fn) {
    const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean)
    const val = (p: string | undefined, scale: number) =>
      p === undefined ? NaN : p.endsWith("%") ? (Number(p.slice(0, -1)) / 100) * scale : Number(p)
    const alpha = parts[3] === undefined ? 1 : Math.min(1, Math.max(0, val(parts[3], 1)))
    let rgb: [number, number, number]
    if (fn[1]!.startsWith("rgb")) rgb = [val(parts[0], 255), val(parts[1], 255), val(parts[2], 255)]
    else rgb = hsl(Number(parts[0]?.replace(/deg$/, "")), val(parts[1], 1), val(parts[2], 1))
    if (rgb.some((c) => !Number.isFinite(c)) || !Number.isFinite(alpha)) fail(`bad colour "${raw.trim()}"`)
    return { color: { _tag: "Color", color: `#${rgb.map(hex2).join("")}` }, alpha }
  }
  return fail(`unsupported colour "${raw.trim()}"`)
}

// ── styles ─────────────────────────────────────────────────────────────────

/** Inherited presentation properties, as raw values. */
interface Style {
  readonly fill: string
  readonly stroke: string
  readonly strokeWidth: number
  readonly lineCap: "butt" | "round" | "square"
  readonly lineJoin: "miter" | "round" | "bevel"
  readonly miterLimit: number
  readonly dash: ReadonlyArray<number> | undefined
  readonly dashOffset: number
  readonly fillOpacity: number
  readonly strokeOpacity: number
  readonly fillRule: "nonzero" | "evenodd"
  readonly current: Solid
  readonly fontSize: number
  readonly fontWeight: number
  readonly anchor: "start" | "middle" | "end"
  readonly baseline: "alphabetic" | "middle" | "hanging"
  readonly visible: boolean
}

/** Properties we read. */
const PROPS = new Set([
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray",
  "stroke-dashoffset", "opacity", "fill-opacity", "stroke-opacity", "fill-rule", "color", "display", "visibility",
  "font-size", "font-weight", "text-anchor", "dominant-baseline", "stop-color", "stop-opacity"
])
/** Properties that don't change what's drawn here (or only in ways we accept), ignored. */
const IGNORED_PROPS = new Set([
  "clip-rule", "shape-rendering", "text-rendering", "image-rendering", "color-interpolation", "color-interpolation-filters",
  "color-rendering", "enable-background", "overflow", "font-family", "font-style", "font-stretch", "font-variant",
  "letter-spacing", "word-spacing", "isolation", "line-height", "-inkscape-font-specification", "font-feature-settings",
  "solid-color", "solid-opacity", "white-space", "writing-mode", "direction", "baseline-shift", "pointer-events", "cursor"
])
/** Properties that are fine at their default value only. */
const DEFAULT_ONLY: Record<string, ReadonlyArray<string>> = {
  "clip-path": ["none"],
  mask: ["none"],
  filter: ["none"],
  "marker-start": ["none"],
  "marker-mid": ["none"],
  "marker-end": ["none"],
  marker: ["none"],
  "mix-blend-mode": ["normal"],
  "vector-effect": ["none"],
  "paint-order": ["normal", "fill", "fill stroke", "fill stroke markers", "normal markers"],
  "text-decoration": ["none"],
  transform: ["none"]
}

/** Attributes allowed on any element besides the properties. */
const isHarmlessAttr = (name: string) =>
  name === "id" || name === "class" || name === "style" || name === "role" || name === "focusable" ||
  name === "version" || name === "xml:space" || name === "tabindex" || name === "lang" || name === "xml:lang" ||
  name.startsWith("xmlns") || name.startsWith("data-") || name.startsWith("aria-") ||
  name.startsWith("sodipodi:") || name.startsWith("inkscape:")

/** An element's properties: its attributes, overridden by its `style`. */
const propsOf = (el: Element, own: ReadonlySet<string>): Map<string, string> => {
  const out = new Map<string, string>()
  const check = (name: string, value: string, where: string) => {
    if (PROPS.has(name)) out.set(name, value.trim())
    else if (IGNORED_PROPS.has(name)) return
    else if (DEFAULT_ONLY[name]) {
      if (!DEFAULT_ONLY[name]!.includes(value.trim().toLowerCase())) {
        fail(name.startsWith("marker") ? `unsupported ${name} (markers): draw arrowheads as paths`
          : name === "filter" ? "unsupported filter: use paths and fills only (no blur or shadow effects)"
          : name === "mask" || name === "clip-path" ? `unsupported ${name}: draw the visible shape as a path instead`
          : `unsupported ${name}="${value.trim()}"`)
      }
    } else if (where === "style") fail(`unsupported style property "${name}"`)
  }
  for (const [name, value] of Object.entries(el.attribs)) {
    if (own.has(name) || isHarmlessAttr(name)) continue
    if (name.startsWith("on")) fail(`event handler attribute ${name} (scripts never run in widgets)`)
    if (!PROPS.has(name) && !IGNORED_PROPS.has(name) && !DEFAULT_ONLY[name]) fail(`unsupported attribute ${name} on <${el.name}>`)
    check(name, value, "attr")
  }
  for (const decl of (el.attribs.style ?? "").split(";")) {
    const i = decl.indexOf(":")
    if (i < 0) {
      if (decl.trim() !== "") fail(`bad style "${decl.trim()}"`)
      continue
    }
    const name = decl.slice(0, i).trim().toLowerCase()
    let value = decl.slice(i + 1).trim()
    if (value.endsWith("!important")) value = value.slice(0, -10).trim()
    check(name, value, "style")
  }
  return out
}

/** A length in user units (numbers, px; em relative to the font size). */
const length = (raw: string | undefined, what: string, fontSize = 16): number | undefined => {
  if (raw === undefined) return undefined
  const v = raw.trim()
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|em|pt|pc|mm|cm|in)?$/i.exec(v)
  if (!m) return fail(`unsupported ${what} "${v}"${v.endsWith("%") ? " (percentages aren't supported)" : ""}`)
  const n = Number(m[1])
  const unit = m[2]?.toLowerCase()
  const per: Record<string, number> = { pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }
  return unit === "em" ? n * fontSize : unit !== undefined && unit !== "px" ? n * per[unit]! : n
}

const inherit = (parent: Style, props: Map<string, string>): Style => {
  const get = (k: string) => {
    const v = props.get(k)
    return v === undefined || v === "inherit" ? undefined : v
  }
  const frac = (k: string, base: number) => {
    const v = get(k)
    if (v === undefined) return base
    const n = v.endsWith("%") ? Number(v.slice(0, -1)) / 100 : Number(v)
    if (!Number.isFinite(n)) fail(`bad ${k} "${v}"`)
    return Math.min(1, Math.max(0, n))
  }
  const oneOf = <A extends string>(k: string, all: ReadonlyArray<A>, base: A, map: Record<string, A> = {}): A => {
    const v = get(k)?.toLowerCase()
    if (v === undefined) return base
    const hit = all.find((a) => a === v) ?? map[v]
    if (hit === undefined) fail(`unsupported ${k} "${v}"`)
    return hit!
  }
  const fontSize = length(get("font-size"), "font-size", parent.fontSize) ?? parent.fontSize
  const dashRaw = get("stroke-dasharray")
  let dash = parent.dash
  if (dashRaw !== undefined) {
    if (dashRaw === "none") dash = undefined
    else {
      const parts = dashRaw.split(/[\s,]+/).filter(Boolean).map((p) => length(p, "stroke-dasharray", fontSize)!)
      if (parts.some((p) => p < 0)) fail("negative stroke-dasharray")
      dash = parts.length % 2 === 1 ? [...parts, ...parts] : parts
      if (dash.every((p) => p === 0)) dash = undefined
    }
  }
  const color = get("color")
  const weightRaw = get("font-weight")?.toLowerCase()
  const weight = weightRaw === undefined ? parent.fontWeight
    : weightRaw === "normal" ? 400
    : weightRaw === "bold" ? 700
    : weightRaw === "bolder" ? Math.min(900, parent.fontWeight + 300)
    : weightRaw === "lighter" ? Math.max(100, parent.fontWeight - 300)
    : Number(weightRaw)
  if (!Number.isFinite(weight) || weight < 1 || weight > 1000) fail(`bad font-weight "${weightRaw}"`)
  return {
    fill: get("fill") ?? parent.fill,
    stroke: get("stroke") ?? parent.stroke,
    strokeWidth: length(get("stroke-width"), "stroke-width", fontSize) ?? parent.strokeWidth,
    lineCap: oneOf("stroke-linecap", ["butt", "round", "square"] as const, parent.lineCap),
    lineJoin: oneOf("stroke-linejoin", ["miter", "round", "bevel"] as const, parent.lineJoin, { "miter-clip": "miter", arcs: "round" }),
    miterLimit: Math.max(1, Number(get("stroke-miterlimit") ?? parent.miterLimit) || 4),
    dash,
    dashOffset: length(get("stroke-dashoffset"), "stroke-dashoffset", fontSize) ?? parent.dashOffset,
    fillOpacity: frac("fill-opacity", parent.fillOpacity),
    strokeOpacity: frac("stroke-opacity", parent.strokeOpacity),
    fillRule: oneOf("fill-rule", ["nonzero", "evenodd"] as const, parent.fillRule),
    current: color === undefined ? parent.current : parseColor(color, parent.current) ?? { ...parent.current, alpha: 0 },
    fontSize,
    fontWeight: Math.round(Math.min(900, Math.max(100, weight)) / 100) * 100,
    anchor: oneOf("text-anchor", ["start", "middle", "end"] as const, parent.anchor),
    baseline: oneOf("dominant-baseline", ["alphabetic", "middle", "hanging"] as const, parent.baseline, {
      auto: "alphabetic",
      central: "middle",
      "text-before-edge": "hanging",
      "text-top": "hanging",
      baseline: "alphabetic"
    }),
    visible: (get("visibility") ?? (parent.visible ? "visible" : "hidden")) === "visible"
  }
}

// ── gradients ──────────────────────────────────────────────────────────────

interface GradientDef {
  readonly el: Element
}

/** A gradient resolved for one shape, in the shape's local coordinates. */
const gradientPaint = (
  defs: ReadonlyMap<string, GradientDef>,
  id: string,
  box: { x: number; y: number; w: number; h: number },
  ctm: Matrix,
  current: Solid,
  alpha: number
): Paint | undefined => {
  const chain: Array<Element> = []
  let el = defs.get(id)?.el
  while (el && chain.length < 8) {
    chain.push(el)
    const href = (el.attribs.href ?? el.attribs["xlink:href"])?.trim()
    el = href?.startsWith("#") ? defs.get(href.slice(1))?.el : undefined
  }
  const first = chain[0]
  if (first === undefined) return fail(`fill or stroke refers to a missing gradient "#${id}"`)
  const attr = (name: string) => chain.find((e) => e.attribs[name] !== undefined)?.attribs[name]
  const stopsEl = chain.find((e) => e.children.some((c) => isTag(c) && c.name === "stop"))
  const spread = attr("spreadmethod")
  if (spread !== undefined && spread !== "pad") fail(`unsupported gradient spreadMethod "${spread}"`)
  const userUnits = attr("gradientunits") === "userSpaceOnUse"
  // Gradient space → shape space: gradientTransform, then the bounding box for the default units.
  let g = parseTransform(attr("gradienttransform") ?? "")
  if (!userUnits) g = mul([box.w, 0, 0, box.h, box.x, box.y], g)
  const m = mul(ctm, g)
  const coord = (name: string, fallback: string) => {
    const v = (attr(name) ?? fallback).trim()
    if (v.endsWith("%")) {
      if (userUnits) fail(`unsupported gradient ${name} "${v}" (percentages with userSpaceOnUse)`)
      return Number(v.slice(0, -1)) / 100
    }
    const n = Number(v)
    if (!Number.isFinite(n)) fail(`bad gradient ${name} "${v}"`)
    return n
  }
  const stops: Array<{ offset: number; color: VectorColor; opacity?: number }> = []
  let last = 0
  for (const s of (stopsEl?.children ?? []).filter((c): c is Element => isTag(c) && c.name === "stop")) {
    const props = propsOf(s, new Set(["offset"]))
    const rawOffset = (s.attribs.offset ?? "0").trim()
    let offset = rawOffset.endsWith("%") ? Number(rawOffset.slice(0, -1)) / 100 : Number(rawOffset)
    if (!Number.isFinite(offset)) fail(`bad stop offset "${rawOffset}"`)
    offset = Math.max(last, Math.min(1, Math.max(0, offset)))
    last = offset
    const solid = parseColor(props.get("stop-color") ?? "black", current) ?? { color: { _tag: "Color", color: "#000000" }, alpha: 0 }
    const so = props.get("stop-opacity")
    const opacity = solid.alpha * (so === undefined ? 1 : Math.min(1, Math.max(0, Number(so) || 0))) * alpha
    stops.push({ offset: round(offset), color: solid.color, ...(opacity < 1 ? { opacity: round(opacity) } : {}) })
  }
  if (stops.length === 0) return undefined
  if (stops.length > 16) fail("more than 16 gradient stops")
  if (first.name === "lineargradient") {
    const [x1, y1] = apply(m, coord("x1", "0%"), coord("y1", "0%"))
    const [x2, y2] = apply(m, coord("x2", "100%"), coord("y2", "0%"))
    return { _tag: "Linear", x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2), stops }
  }
  const [cx, cy] = apply(m, coord("cx", "50%"), coord("cy", "50%"))
  const r = coord("r", "50%") * scaleOf(m)
  return { _tag: "Radial", cx: round(cx), cy: round(cy), r: round(Math.max(0, r)), stops }
}

// ── conversion ─────────────────────────────────────────────────────────────

const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"])
const SKIPPED = new Set(["title", "desc", "metadata", "sodipodi:namedview", "defs"])
const GEOMETRY: Record<string, ReadonlyArray<string>> = {
  svg: ["viewbox", "width", "height", "x", "y", "preserveaspectratio", "baseprofile", "enable-background"],
  g: ["transform"],
  path: ["d", "transform"],
  rect: ["x", "y", "width", "height", "rx", "ry", "transform"],
  circle: ["cx", "cy", "r", "transform"],
  ellipse: ["cx", "cy", "rx", "ry", "transform"],
  line: ["x1", "y1", "x2", "y2", "transform"],
  polyline: ["points", "transform"],
  polygon: ["points", "transform"],
  text: ["x", "y", "transform"]
}

/** Why an element isn't in the subset, with what to use instead. */
const SVG_NAMES = new Map(
  ["clipPath", "foreignObject", "feGaussianBlur", "feDropShadow", "feOffset", "feBlend", "feColorMatrix", "feMerge",
    "animateTransform", "animateMotion", "textPath", "linearGradient", "radialGradient"].map((n) => [n.toLowerCase(), n])
)
const unsupportedElement = (lower: string): string => {
  const name = SVG_NAMES.get(lower) ?? lower
  switch (lower) {
    case "filter":
    case "fegaussianblur":
    case "fedropshadow":
      return `unsupported SVG element <${name}>: use paths and fills only (no blur or shadow effects)`
    case "mask":
    case "clippath":
      return `unsupported SVG element <${name}>: draw the visible shape as a path instead`
    case "use":
    case "symbol":
      return `unsupported SVG element <${name}>: repeat the shapes instead of referencing them`
    case "image":
    case "foreignobject":
      return `unsupported SVG element <${name}>: use <img> outside the SVG`
    case "pattern":
      return `unsupported SVG element <pattern>: use solid colours or gradients`
    case "style":
      return `unsupported SVG element <style>: put fill and stroke on the shapes`
    case "script":
      return `unsupported SVG element <script>: scripts never run in widgets`
    case "animate":
    case "animatetransform":
    case "animatemotion":
    case "set":
      return `unsupported SVG element <${name}>: widgets don't animate`
    case "tspan":
    case "textpath":
      return `unsupported SVG element <${name}>: use one <text> per line`
    case "marker":
      return `unsupported SVG element <marker>: draw arrowheads as paths`
    case "svg":
      return "nested <svg> elements aren't supported: use <g transform> instead"
    default:
      return `unsupported SVG element <${name}>: use paths and fills only`
  }
}

const textOf = (n: ChildNode): string => (isText(n) ? n.data : isTag(n) ? n.children.map(textOf).join("") : "")

const convert = (svg: Element): Vector => {
  const rootProps = propsOf(svg, new Set(GEOMETRY.svg))
  const par = svg.attribs.preserveaspectratio?.trim()
  if (par !== undefined && par !== "" && !/^xMidYMid(\s+meet)?$/i.test(par)) fail(`unsupported preserveAspectRatio "${par}"`)
  const size = (v: string | undefined) => {
    if (v === undefined || v.trim() === "" || v.trim() === "auto" || v.trim().endsWith("%")) return undefined
    const em = /^([\d.]+)em$/.exec(v.trim())
    if (em) return Number(em[1]) * 15
    const n = length(v, "width or height")
    return n !== undefined && n > 0 ? n : undefined
  }
  const width = size(svg.attribs.width)
  const height = size(svg.attribs.height)
  const vbRaw = svg.attribs.viewbox
  let viewBox: [number, number, number, number]
  if (vbRaw !== undefined) {
    const vb = numbers(vbRaw)
    if (vb.length !== 4 || !(vb[2]! > 0) || !(vb[3]! > 0)) fail(`bad viewBox "${vbRaw}"`)
    viewBox = vb as [number, number, number, number]
  } else if (width !== undefined && height !== undefined) viewBox = [0, 0, width, height]
  else return fail("the <svg> needs a viewBox (or a width and height)")

  const tone = svg.attribs["data-tone"]
  const toneColor: Extract<VectorColor, { _tag: "Tone" }>["tone"] =
    tone === "muted" || tone === "accent" || tone === "success" || tone === "warning" || tone === "danger" ? tone : "default"
  const base: Style = {
    fill: "black",
    stroke: "none",
    strokeWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 4,
    dash: undefined,
    dashOffset: 0,
    fillOpacity: 1,
    strokeOpacity: 1,
    fillRule: "nonzero",
    current: { color: { _tag: "Tone", tone: toneColor }, alpha: 1 },
    fontSize: 16,
    fontWeight: 400,
    anchor: "start",
    baseline: "alphabetic",
    visible: true
  }

  // Gradients may be defined anywhere (usually in <defs>), before or after use.
  const defs = new Map<string, GradientDef>()
  const collect = (el: Element) => {
    for (const c of el.children) {
      if (!isTag(c)) continue
      if ((c.name === "lineargradient" || c.name === "radialgradient") && c.attribs.id) defs.set(c.attribs.id, { el: c })
      collect(c)
    }
  }
  collect(svg)

  const items: Array<VectorItem> = []
  let total = 0
  const push = (item: VectorItem) => {
    if (items.length >= MAX_VECTOR_ITEMS) fail(`more than ${MAX_VECTOR_ITEMS} shapes`)
    if (item._tag === "Path") {
      total += item.d.length
      if (total > MAX_PATH_LENGTH) fail("the drawing is too detailed")
    }
    items.push(item)
  }

  const paintFor = (raw: string, style: Style, box: () => { x: number; y: number; w: number; h: number }, ctm: Matrix, alpha: number):
    { paint: Paint; opacity: number } | undefined => {
    const v = raw.trim()
    const url = /^url\(\s*['"]?#([^)'"]+)['"]?\s*\)\s*(.*)$/i.exec(v)
    if (url) {
      if (!defs.has(url[1]!)) {
        // A missing reference falls back to its fallback colour, if any.
        if (url[2]) return paintFor(url[2], style, box, ctm, alpha)
        return fail(`fill or stroke refers to "#${url[1]}", which isn't a gradient (only linear and radial gradients are supported)`)
      }
      const g = gradientPaint(defs, url[1]!, box(), ctm, style.current, 1)
      return g === undefined ? undefined : { paint: g, opacity: alpha }
    }
    const solid = parseColor(v, style.current)
    if (solid === undefined || solid.alpha * alpha <= 0) return undefined
    return { paint: solid.color, opacity: solid.alpha * alpha }
  }

  const walk = (el: Element, parent: Style, ctm: Matrix, opacity: number, depth: number): void => {
    if (depth > 32) fail("groups are nested too deeply")
    for (const child of el.children) {
      if (!isTag(child)) continue
      const name = child.name
      if (SKIPPED.has(name) || name === "lineargradient" || name === "radialgradient") {
        if (name === "defs") checkDefs(child)
        continue
      }
      if (name !== "g" && name !== "text" && !SHAPES.has(name)) fail(unsupportedElement(name))
      const props = propsOf(child, new Set(GEOMETRY[name] ?? []))
      if (props.get("display") === "none") continue
      const style = inherit(parent, props)
      const own = props.get("opacity")
      const alpha = opacity * (own === undefined ? 1 : Math.min(1, Math.max(0, Number(own.endsWith("%") ? Number(own.slice(0, -1)) / 100 : own) || 0)))
      const m = child.attribs.transform ? mul(ctm, parseTransform(child.attribs.transform)) : ctm
      if (name === "g") {
        walk(child, style, m, alpha, depth + 1)
        continue
      }
      if (!style.visible || alpha <= 0) continue
      if (name === "text") {
        text(child, style, m, alpha)
        continue
      }
      const cmds = shape(child, style)
      if (cmds.length === 0) continue
      let box: { x: number; y: number; w: number; h: number } | undefined
      const boxOf = () => (box ??= bbox(cmds))
      const fill = name === "line" ? undefined : paintFor(style.fill, style, boxOf, m, style.fillOpacity * alpha)
      const stroke = style.strokeWidth > 0 ? paintFor(style.stroke, style, boxOf, m, style.strokeOpacity * alpha) : undefined
      if (fill === undefined && stroke === undefined) continue
      const scale = scaleOf(m)
      push({
        _tag: "Path",
        d: serialize(cmds, m),
        ...(fill ? { fill: fill.paint, ...(fill.opacity < 1 ? { fillOpacity: round(fill.opacity) } : {}) } : {}),
        ...(fill && style.fillRule === "evenodd" ? { fillRule: "evenodd" as const } : {}),
        ...(stroke
          ? {
            stroke: stroke.paint,
            ...(stroke.opacity < 1 ? { strokeOpacity: round(stroke.opacity) } : {}),
            strokeWidth: round(style.strokeWidth * scale),
            ...(style.lineCap !== "butt" ? { lineCap: style.lineCap } : {}),
            ...(style.lineJoin !== "miter" ? { lineJoin: style.lineJoin } : {}),
            ...(style.lineJoin === "miter" && style.miterLimit !== 4 ? { miterLimit: round(style.miterLimit) } : {}),
            ...(style.dash ? { dash: style.dash.map((d) => round(d * scale)) } : {}),
            ...(style.dash && style.dashOffset !== 0 ? { dashOffset: round(style.dashOffset * scale) } : {})
          }
          : {})
      })
    }
  }

  const checkDefs = (defsEl: Element) => {
    for (const c of defsEl.children) {
      if (!isTag(c)) continue
      if (c.name === "lineargradient" || c.name === "radialgradient") {
        for (const s of c.children) if (isTag(s) && s.name !== "stop") fail(unsupportedElement(s.name))
        continue
      }
      if (SKIPPED.has(c.name)) continue
      // Shapes in <defs> are never drawn by themselves; anything else is a feature we don't have.
      if (SHAPES.has(c.name) || c.name === "g") continue
      fail(unsupportedElement(c.name))
    }
  }

  const num = (el: Element, name: string, style: Style, fallback = 0) => length(el.attribs[name], name, style.fontSize) ?? fallback

  const shape = (el: Element, style: Style): Array<Cmd> => {
    switch (el.name) {
      case "path":
        return el.attribs.d ? parsePath(el.attribs.d) : []
      case "rect": {
        const w = num(el, "width", style)
        const h = num(el, "height", style)
        if (w <= 0 || h <= 0) return []
        let rx = length(el.attribs.rx === "auto" ? undefined : el.attribs.rx, "rx", style.fontSize)
        let ry = length(el.attribs.ry === "auto" ? undefined : el.attribs.ry, "ry", style.fontSize)
        rx ??= ry ?? 0
        ry ??= rx
        return rectPath(num(el, "x", style), num(el, "y", style), w, h, Math.min(Math.max(0, rx), w / 2), Math.min(Math.max(0, ry), h / 2))
      }
      case "circle": {
        const r = num(el, "r", style)
        return r > 0 ? ellipsePath(num(el, "cx", style), num(el, "cy", style), r, r) : []
      }
      case "ellipse": {
        let rx = length(el.attribs.rx === "auto" ? undefined : el.attribs.rx, "rx", style.fontSize)
        let ry = length(el.attribs.ry === "auto" ? undefined : el.attribs.ry, "ry", style.fontSize)
        rx ??= ry ?? 0
        ry ??= rx
        return rx > 0 && ry > 0 ? ellipsePath(num(el, "cx", style), num(el, "cy", style), rx, ry) : []
      }
      case "line":
        return [{ c: "M", p: [num(el, "x1", style), num(el, "y1", style)] }, { c: "L", p: [num(el, "x2", style), num(el, "y2", style)] }]
      default: {
        const pts = numbers(el.attribs.points ?? "")
        if (pts.length < 4) return []
        const cmds: Array<Cmd> = []
        for (let i = 0; i + 1 < pts.length; i += 2) cmds.push({ c: i === 0 ? "M" : "L", p: [pts[i]!, pts[i + 1]!] })
        if (el.name === "polygon") cmds.push({ c: "Z", p: [] })
        return cmds
      }
    }
  }

  const text = (el: Element, style: Style, m: Matrix, alpha: number) => {
    for (const c of el.children) if (isTag(c)) fail(unsupportedElement(c.name))
    const content = textOf(el).replace(/\s+/g, " ").trim()
    if (content === "") return
    if (style.stroke.trim().toLowerCase() !== "none") fail("stroked <text> isn't supported: use fill only")
    const first = (name: string) => {
      const ns = numbers(el.attribs[name] ?? "0")
      if ((el.attribs[name] ?? "").trim().endsWith("%")) fail(`unsupported text ${name} (percentages aren't supported)`)
      if (ns.length > 1) fail(`per-character text ${name} positions aren't supported`)
      return ns[0] ?? 0
    }
    if (/^url\(/i.test(style.fill.trim())) fail("gradient-filled <text> isn't supported: use a colour")
    const fill = paintFor(style.fill, style, () => ({ x: 0, y: 0, w: 0, h: 0 }), m, style.fillOpacity * alpha)
    if (fill === undefined) return
    let x = first("x")
    let y = first("y")
    let size = style.fontSize
    let transform: Matrix | undefined
    // Translations and uniform scales are folded into the position and size.
    if (m[1] === 0 && m[2] === 0 && m[0] === m[3] && m[0] > 0) {
      ;[x, y] = apply(m, x, y)
      size *= m[0]
    } else transform = m
    push({
      _tag: "Text",
      text: content.slice(0, 200),
      x: round(x),
      y: round(y),
      size: round(size),
      ...(style.fontWeight !== 400 ? { weight: style.fontWeight } : {}),
      ...(style.anchor !== "start" ? { anchor: style.anchor } : {}),
      ...(style.baseline !== "alphabetic" ? { baseline: style.baseline } : {}),
      fill: fill.paint,
      ...(fill.opacity < 1 ? { fillOpacity: round(fill.opacity) } : {}),
      ...(transform && !isIdentity(transform) ? { transform: transform.map(round) as unknown as Matrix } : {})
    })
  }

  const rootStyle = inherit(base, rootProps)
  const rootOpacity = rootProps.get("opacity")
  walk(svg, rootStyle, IDENTITY, rootOpacity === undefined ? 1 : Math.min(1, Math.max(0, Number(rootOpacity) || 0)), 0)

  const hidden = svg.attribs["aria-hidden"] === "true"
  const titleEl = svg.children.find((c): c is Element => isTag(c) && c.name === "title")
  const label = hidden ? undefined : (svg.attribs["aria-label"]?.trim() || (titleEl ? textOf(titleEl).replace(/\s+/g, " ").trim() : "")) || undefined
  return {
    _tag: "Vector",
    viewBox: viewBox.map(round) as unknown as [number, number, number, number],
    ...(width !== undefined ? { width: round(width) } : {}),
    ...(height !== undefined ? { height: round(height) } : {}),
    ...(label ? { label } : {}),
    items
  }
}
