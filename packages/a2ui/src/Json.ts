/**
 * Reading A2UI sources: an array of messages, a `{ messages }` wrapper, one
 * message, or text (JSON or JSONL). With `partial`, text cut off anywhere is
 * still read: an incomplete last line is closed at its last complete value.
 */
import { Predicate } from "effect"

/**
 * Closes a JSON text cut off anywhere, at the last point where it was
 * complete. Returns undefined when nothing usable has arrived yet.
 * (The same algorithm as `closeJson` in @omniwidget/adaptive-cards, copied so
 * this package depends on core only.)
 */
export const closeJson = (text: string): unknown => {
  const stack: Array<string> = []
  const cuts: Array<{ readonly at: number; readonly stack: ReadonlyArray<string> }> = []
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === "\"") inString = false
      continue
    }
    if (c === "\"") inString = true
    else if (c === "{" || c === "[") {
      stack.push(c === "{" ? "}" : "]")
      cuts.push({ at: i + 1, stack: [...stack] })
    } else if (c === "}" || c === "]") {
      stack.pop()
      cuts.push({ at: i + 1, stack: [...stack] })
    } else if (c === ",") cuts.push({ at: i, stack: [...stack] })
  }
  const close = (s: ReadonlyArray<string>) => [...s].reverse().join("")
  const attempts = [text + (inString ? "\"" : "") + close(stack), ...cuts.reverse().map((c) => text.slice(0, c.at) + close(c.stack))]
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt)
    } catch {
      // try an earlier cut
    }
  }
  return undefined
}

/** One message of the stream; `complete` is false for a message still being streamed. */
export interface Raw {
  readonly value: unknown
  readonly complete: boolean
}

const fromJson = (json: unknown, lastComplete: boolean): ReadonlyArray<Raw> => {
  const list = Array.isArray(json)
    ? json
    : Predicate.isObject(json) && Array.isArray(json.messages)
    ? json.messages
    : [json]
  return list.map((value, i) => ({ value, complete: lastComplete || i < list.length - 1 }))
}

/** The messages of a source, or an error message. */
export const messages = (source: unknown, partial: boolean): ReadonlyArray<Raw> | string => {
  if (!Predicate.isString(source)) return fromJson(source, true)
  if (source.trim() === "") return partial ? [] : "The A2UI source is empty"
  try {
    return fromJson(JSON.parse(source), true)
  } catch {
    // JSONL, or cut off
  }
  const lines = source.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "")
  const out: Array<Raw> = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    try {
      out.push(...fromJson(JSON.parse(line), true))
      continue
    } catch {
      // handled below
    }
    if (!partial) return `Line ${i + 1} of the A2UI stream is not valid JSON`
    if (i < lines.length - 1) {
      // Not JSONL: one pretty-printed document, still streaming.
      const closed = closeJson(source)
      return closed === undefined ? [] : fromJson(closed, false)
    }
    const closed = closeJson(line)
    if (closed !== undefined) out.push(...fromJson(closed, false))
  }
  return out
}
