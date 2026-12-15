/**
 * Authoring guidance agents read (via `widget_guide`) before their first
 * `create_widget`. A condensed form of docs/html-dialect.md; the tests parse
 * every sample here with the real HtmlDialect to keep the two in step.
 */
import { Schema } from "effect"

export const Topic = Schema.Literals(["elements", "layout", "sizes", "colors", "actions", "examples"])
export type Topic = typeof Topic.Type
export const TOPICS: ReadonlyArray<Topic> = Topic.literals

/** One row of the element table: sample markup and the IR node it becomes. */
export interface ElementRow {
  readonly markup: string
  readonly node: string
  readonly notes: string
}

export const ELEMENTS: ReadonlyArray<ElementRow> = [
  { markup: "<h1>Title</h1>", node: "Text", notes: "style title (also <h2>)" },
  { markup: "<h3>Headline</h3>", node: "Text", notes: "style headline (also <h4>, <strong>, <b>)" },
  { markup: "<p>Body</p>", node: "Text", notes: "style body (also <span>, loose text)" },
  { markup: "<small>Caption</small>", node: "Text", notes: "style caption" },
  { markup: "<code>mono</code>", node: "Text", notes: "style mono" },
  { markup: "<span data-style=\"display\">72°</span>", node: "Text", notes: "data-style=display|title|headline|body|caption|mono overrides" },
  { markup: "<meter value=\"0.7\" aria-label=\"Battery\" data-variant=\"ring\"></meter>", node: "Gauge", notes: "value scaled by min/max to 0–1; data-variant=ring|bar" },
  { markup: "<progress value=\"3\" max=\"10\"></progress>", node: "Gauge", notes: "bar" },
  { markup: "<dl><dt>Steps</dt><dd data-delta=\"+12%\" data-tone=\"success\">8,421</dd></dl>", node: "Stat", notes: "one Stat per dt/dd pair" },
  { markup: "<ul><li data-accessory=\"9:30\">Standup <small>Room 4</small></li></ul>", node: "List", notes: "also <ol>; <small> in li = subtitle; data-accessory, data-icon, actions on li" },
  { markup: "<div data-chart=\"line\" data-points=\"3,5,,8,6\" aria-label=\"Visitors\"></div>", node: "Chart", notes: "data-chart=line|bar on any element; empty entries are gaps" },
  { markup: "<ow-range marker=\"0.5\"><ow-span from=\"0.3\" to=\"0.7\" emphasis=\"high\"></ow-span><ow-label at=\"0.3\">7:45</ow-label></ow-range>", node: "Range", notes: "track with spans, marker, labels; positions are fractions 0–1; emphasis=low|high" },
  { markup: "<img src=\"https://example.com/a.png\" alt=\"Logo\">", node: "Image", notes: "" },
  { markup: "<mark data-tone=\"warning\">Delayed</mark>", node: "Badge", notes: "" },
  { markup: "<button data-prompt=\"Show tomorrow\">Tomorrow</button>", node: "Button", notes: "needs an action (see actions); also <a href>" },
  { markup: "<svg viewBox=\"0 0 10 10\"><circle cx=\"5\" cy=\"5\" r=\"4\"/></svg>", node: "Html", notes: "anything else (<svg>, <canvas>, <script>, tables, custom elements) stays raw HTML: web only, a snapshot elsewhere — avoid" }
]

export const EXAMPLES: ReadonlyArray<{ readonly title: string; readonly html: string }> = [
  {
    title: "Small stat with a ring gauge",
    html: `<ow-widget title="Battery" size="small">
  <div data-justify="between">
    <small data-tone="muted">MacBook Pro</small>
    <span data-style="display">82%</span>
    <meter value="0.82" data-variant="ring" data-tone="success" aria-label="Charge"></meter>
  </div>
</ow-widget>`
  },
  {
    title: "Medium two-column with stats and a chart",
    html: `<ow-widget title="Site traffic" size="medium" background="#0F172A" foreground="#E2E8F0">
  <div data-direction="horizontal" data-justify="between" data-gap="16">
    <dl>
      <dt>Visitors</dt><dd data-delta="+8%" data-tone="success">12.4k</dd>
      <dt>Bounce</dt><dd data-tone="warning">41%</dd>
    </dl>
    <div data-chart="line" data-points="4,6,5,8,9,7,11" aria-label="Last 7 days"></div>
  </div>
</ow-widget>`
  },
  {
    title: "Large list with actions",
    html: `<ow-widget title="Today" size="large">
  <h2>Today</h2>
  <ul>
    <li data-accessory="9:30" data-prompt="Summarize the standup notes">Standup <small>Zoom</small></li>
    <li data-accessory="13:00" data-href="https://calendar.example.com/e/42">Design review <small>Room 4</small></li>
  </ul>
  <div data-direction="horizontal" data-gap="6">
    <mark data-tone="accent">3 meetings</mark>
    <button data-prompt="What's next on my calendar?">What's next?</button>
  </div>
</ow-widget>`
  }
]

const elements = () =>
  [
    "## Elements → native nodes",
    "",
    "| Markup | Node | Notes |",
    "|---|---|---|",
    ...ELEMENTS.map((r) => `| \`${r.markup}\` | ${r.node} | ${r.notes} |`),
    "",
    "`data-tone=\"default|muted|accent|success|warning|danger\"` works on any text, stat, gauge or badge.",
    "Only the elements above have native meaning. Don't rely on CSS, classes or inline styles: they are dropped."
  ].join("\n")

const layout = () =>
  [
    "## Layout",
    "",
    "`<div>`, `<section>`, `<header>`, `<footer>`, `<main>`, `<article>`, `<aside>`, `<nav>` become a Stack.",
    "",
    "| Attribute | Values | Default |",
    "|---|---|---|",
    "| `data-direction` | vertical, horizontal | vertical |",
    "| `data-gap` | number (points) | 8 |",
    "| `data-align` | start, center, end, baseline (cross axis) | start |",
    "| `data-justify` | start, between, end (main axis) | start |",
    "",
    "A stack with one child collapses into that child. Widgets don't scroll: content that doesn't fit is clipped, so keep it short."
  ].join("\n")

const sizes = () =>
  [
    "## Root and sizes",
    "",
    "Wrap the widget in `<ow-widget title=\"…\" size=\"…\" refresh=\"60\" background=\"#…\" foreground=\"#…\">`. The `title` and `size` tool arguments override the attributes.",
    "",
    "| size | points | fits |",
    "|---|---|---|",
    "| small | 170×170 | one number or gauge plus a caption |",
    "| medium | 364×170 | two columns, or a stat row plus a chart/range |",
    "| large | 364×382 | a heading, a list of 4–6 items, a footer |",
    "| wide | 540×170 | a row of 3–4 stats, or a timeline |",
    "",
    "Padding is 16 points. Display text is 44pt, titles 22pt, body 15pt, captions 12pt."
  ].join("\n")

const colors = () =>
  [
    "## Colors",
    "",
    "Set `background` and `foreground` on `<ow-widget>` as CSS colors (`#A7CDEF`, `rgb(…)`). Muted text and tracks are derived from the foreground, so pick a pair with strong contrast.",
    "Without them the surface uses its own light/dark colors — usually the best choice.",
    "Use `data-tone` for meaning (success, warning, danger, accent), not decoration."
  ].join("\n")

const actions = () =>
  [
    "## Actions",
    "",
    "| Markup | Action |",
    "|---|---|",
    "| `<a href=\"…\">` or `data-href=\"…\"` | OpenUrl |",
    "| `data-prompt=\"…\"` | Prompt — sends the text to the agent as if the user typed it |",
    "| `data-run=\"…\"` | Run — runs a command; hosts ask first, chat previews can't run it |",
    "",
    "On `<button>` and `<a>` an action makes a Button; on `<li>` it makes the list item tappable."
  ].join("\n")

const examples = () =>
  ["## Examples", ...EXAMPLES.flatMap((e) => ["", `### ${e.title}`, "", "```html", e.html, "```"])].join("\n")

const SECTIONS: Record<Topic, () => string> = { elements, layout, sizes, colors, actions, examples }

const INTRO = [
  "# Writing omniwidget widgets",
  "",
  "Write one widget as semantic HTML; omniwidget reads its meaning into native nodes (WidgetKit, Raycast, the web, chat previews).",
  "Plain semantic HTML plus a few `data-` attributes and `ow-` elements. No CSS, no scripts.",
  "Partial HTML parses too, so the preview builds up while you write. Put the most important content first."
].join("\n")

export const guide = (topics?: ReadonlyArray<Topic>): string => {
  const chosen = topics && topics.length > 0 ? TOPICS.filter((t) => topics.includes(t)) : TOPICS
  return [INTRO, ...chosen.map((t) => SECTIONS[t]())].join("\n\n")
}
