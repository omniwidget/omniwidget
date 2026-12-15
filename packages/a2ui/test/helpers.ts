import { expect } from "bun:test"
import { Schema } from "effect"
import { Adapters, Ir } from "@omniwidget/core"
import { type DecodeOptions, read } from "../src/index.ts"

export const fixture = (name: string) => Bun.file(new URL(`./fixtures/${name}`, import.meta.url))

/** An official example file's messages (`{ name, description, messages }`). */
export const example = async (name: string): Promise<ReadonlyArray<unknown>> =>
  ((await fixture(name).json()) as { messages: ReadonlyArray<unknown> }).messages

export const json = (w: Ir.Widget) => Schema.encodeSync(Ir.Widget)(w)

/** Decodes, and checks the widget is valid against the IR schema. */
export const decoded = (source: unknown, options?: DecodeOptions) => {
  const r = read(source, options)
  if (r instanceof Adapters.AdapterError) throw r
  expect(() => Schema.decodeUnknownSync(Ir.Widget)(json(r.widget))).not.toThrow()
  return r
}

/** Every text a widget shows, in order (texts, labels, list rows, image alts). */
export const texts = (n: Ir.Node): Array<string> => {
  switch (n._tag) {
    case "Stack":
      return n.children.flatMap(texts)
    case "Raster":
      return texts(n.of)
    case "Text":
      return [n.text]
    case "Button":
    case "Badge":
      return [n.label]
    case "List":
      return n.items.flatMap((i) => [i.title, ...(i.subtitle ? [i.subtitle] : []), ...(i.accessory ? [i.accessory] : [])])
    case "Image":
      return n.alt ? [n.alt] : []
    default:
      return []
  }
}

export const tags = (n: Ir.Node): Array<string> =>
  n._tag === "Stack" ? [n._tag, ...n.children.flatMap(tags)] : [n._tag]
