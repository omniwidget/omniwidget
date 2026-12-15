/**
 * A2UI (Google's agent-to-UI protocol) → IR: an input adapter for A2UI
 * message streams, v1.0 (current), v0.9 and v0.8.
 */
export { A2uiInput, type A2uiEvent, type Decoded, decode, type DecodeOptions, ICON_GLYPHS, promptText, read, safeMediaUrl, stripMarkdown } from "./Input.ts"
export { closeJson } from "./Json.ts"
export type { Dialect } from "./Protocol.ts"
