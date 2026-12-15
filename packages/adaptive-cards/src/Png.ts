/**
 * Solid-colour PNGs as data: URIs, for bars drawn as images.
 *
 * Adaptive Cards can't size an image by percentage, but `size: "stretch"`
 * fills the column's width and keeps the aspect ratio (the schema: "Every
 * option preserves aspect ratio"). So a bar segment is a PNG whose pixel
 * size *is* its intended size at a nominal card width: all segments then
 * scale together and the bar keeps one even height.
 *
 * 1-bit palette PNGs with a stored (uncompressed) zlib stream: a few hundred
 * bytes, pure TS, no zlib dependency.
 */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (bytes: ReadonlyArray<number>) => {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const chunk = (type: string, data: ReadonlyArray<number>) => {
  const body = [...type].map((c) => c.charCodeAt(0)).concat(data)
  return [...u32(data.length), ...body, ...u32(crc32(body))]
}

/** Stored deflate blocks in a zlib wrapper. */
const zlibStore = (raw: ReadonlyArray<number>) => {
  const out = [0x78, 0x01]
  for (let i = 0; i < raw.length || i === 0; i += 65535) {
    const block = raw.slice(i, i + 65535)
    const last = i + 65535 >= raw.length ? 1 : 0
    out.push(last, block.length & 0xff, block.length >>> 8, ~block.length & 0xff, (~block.length >>> 8) & 0xff, ...block)
  }
  let a = 1
  let b = 0
  for (const x of raw) {
    a = (a + x) % 65521
    b = (b + a) % 65521
  }
  return [...out, ...u32(((b << 16) | a) >>> 0)]
}

export type Rgba = readonly [number, number, number, number]

/** A `width`×`height` PNG of one colour, as a data: URI. */
export const solid = (rgba: Rgba, width = 1, height = 1): string => {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const row = [0, ...new Array<number>(Math.ceil(w / 8)).fill(0)] // filter byte + palette index 0
  const raw = Array.from({ length: h }, () => row).flat()
  const bytes = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk("IHDR", [...u32(w), ...u32(h), 1, 3, 0, 0, 0]),
    ...chunk("PLTE", [rgba[0], rgba[1], rgba[2]]),
    ...(rgba[3] < 255 ? chunk("tRNS", [rgba[3]]) : []),
    ...chunk("IDAT", zlibStore(raw)),
    ...chunk("IEND", [])
  ]
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`
}

/** Pixel size of a PNG data: URI (from its IHDR), if it is one. */
export const pngSize = (url: string): { readonly width: number; readonly height: number } | undefined => {
  const m = /^data:image\/png;base64,(.+)$/.exec(url)
  if (!m) return undefined
  try {
    const head = atob(m[1]!.slice(0, 32))
    const n = (i: number) => ((head.charCodeAt(i) << 24) | (head.charCodeAt(i + 1) << 16) | (head.charCodeAt(i + 2) << 8) | head.charCodeAt(i + 3)) >>> 0
    return head.slice(12, 16) === "IHDR" ? { width: n(16), height: n(20) } : undefined
  } catch {
    return undefined
  }
}
