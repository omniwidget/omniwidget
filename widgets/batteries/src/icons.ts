/**
 * Device icons as vector graphics (the SVG subset in docs/html-dialect.md,
 * "Vector graphics"), drawn natively by every renderer that can. 24 × 24,
 * outlined in the widget's foreground colour; a charging bolt in the
 * success colour sits in the corner while the device charges.
 */
import type { Kind } from "./parse.ts"

const line = `fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"`

const GLYPHS: Record<Kind | "case", string> = {
  mac: `<rect x="4.5" y="5" width="15" height="10.5" rx="1.6" ${line}/><path d="M2.5 18.5h19" ${line}/>`,
  earbuds: `<g ${line}><path d="M6.2 4.5a3 3 0 0 1 3 3v9.8a1.2 1.2 0 0 1-2.4 0V10.4a3 3 0 0 1-.6-5.9z"/><path d="M17.8 4.5a3 3 0 0 0-3 3v9.8a1.2 1.2 0 0 0 2.4 0V10.4a3 3 0 0 0 .6-5.9z"/></g>`,
  case: `<rect x="4" y="7" width="16" height="12" rx="4.5" ${line}/><path d="M4.4 11.2h15.2" ${line}/><circle cx="12" cy="14.6" r="0.9" fill="currentColor"/>`,
  headphones: `<path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3" ${line}/><rect x="3.5" y="13.5" width="4.2" height="6.5" rx="1.6" ${line}/><rect x="16.3" y="13.5" width="4.2" height="6.5" rx="1.6" ${line}/>`,
  keyboard: `<rect x="2.5" y="6.5" width="19" height="11" rx="2" ${line}/><g fill="currentColor"><circle cx="6.5" cy="10" r=".9"/><circle cx="9.5" cy="10" r=".9"/><circle cx="12.5" cy="10" r=".9"/><circle cx="15.5" cy="10" r=".9"/><circle cx="18" cy="10" r=".9"/></g><path d="M8 14h8" ${line}/>`,
  mouse: `<rect x="7" y="3.5" width="10" height="17" rx="5" ${line}/><path d="M12 6.5v3" ${line}/>`,
  trackpad: `<rect x="3.5" y="5" width="17" height="14" rx="2.4" ${line}/><path d="M3.5 15.5h17" ${line} stroke-opacity=".45"/>`,
  gamepad: `<path d="M7.2 7.5h9.6a4.2 4.2 0 0 1 4.1 3.4l.9 4.8a2.4 2.4 0 0 1-4.2 2l-2-2.4H8.4l-2 2.4a2.4 2.4 0 0 1-4.2-2l.9-4.8a4.2 4.2 0 0 1 4.1-3.4z" ${line}/><path d="M8 10v3.4M6.3 11.7h3.4" ${line}/><g fill="currentColor"><circle cx="15.5" cy="10.6" r=".95"/><circle cx="17.4" cy="12.6" r=".95"/></g>`,
  other: `<rect x="3" y="7.5" width="16" height="9" rx="2" ${line}/><path d="M21.5 10.5v3" ${line}/><rect x="5" y="9.5" width="7" height="5" rx=".8" fill="currentColor"/>`
}

/** Lightning bolt with a ring in the background colour, so it stands off the glyph. */
const BOLT = `<g transform="translate(13.5 11.5) scale(.5)"><circle cx="10" cy="11" r="10" fill="var(--bg)"/><path d="M11.5 3 5 12.5h4.6L8.4 19l6.6-9.6h-4.6z" fill="var(--success)"/></g>`

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export const deviceIcon = (kind: Kind | "case", size: number, label: string, charging = false): string =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-label="${esc(charging ? `${label}, charging` : label)}">${GLYPHS[kind]}${charging ? BOLT : ""}</svg>`
