/**
 * Authoring guidance agents read (via `widget_guide`) before their first
 * `create_widget`. A condensed form of docs/html-dialect.md; the tests parse
 * every sample here with the real HtmlDialect to keep the two in step.
 */
import { Schema } from "effect"

export const Topic = Schema.Literals(["elements", "layout", "sizes", "colors", "actions", "data", "examples"])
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
  { markup: "<div data-chart=\"line\" data-points=\"3,5,,8,6\" aria-label=\"Visitors\"></div>", node: "Chart", notes: "data-chart=line|bar|area on any element; empty entries are gaps" },
  {
    markup: "<figure data-chart=\"area\" data-labels=\"9 AM,,,12 PM\" data-axis data-threshold=\"20\" data-threshold-label=\"Goal\" data-points=\"12,18,15,22\"></figure>",
    node: "Chart",
    notes: "data-labels: x labels (empty = none); data-axis: gridlines and y values; data-threshold (+ data-threshold-label, data-threshold-tone): a dashed rule; data-min / data-max fix the range"
  },
  {
    markup: "<figure data-chart=\"line\" aria-label=\"Visitors\"><ow-series name=\"This week\" points=\"4,6,5\"></ow-series><ow-series name=\"Last week\" points=\"3,4,6\" data-tone=\"muted\"></ow-series></figure>",
    node: "Chart",
    notes: "several series (lines, areas, or grouped bars) with a legend; or data-points + data-name for the first one. data-tone colours a series"
  },
  { markup: "<ow-range marker=\"0.5\"><ow-span from=\"0.3\" to=\"0.7\" emphasis=\"high\"></ow-span><ow-label at=\"0.3\">7:45</ow-label></ow-range>", node: "Range", notes: "track with spans, marker, labels; positions are fractions 0–1; emphasis=low|high" },
  { markup: "<img src=\"https://example.com/a.png\" alt=\"Logo\">", node: "Image", notes: "" },
  { markup: "<mark data-tone=\"warning\">Delayed</mark>", node: "Badge", notes: "" },
  { markup: "<button data-prompt=\"Show tomorrow\">Tomorrow</button>", node: "Button", notes: "needs an action (see actions); also <a href>" },
  {
    markup: "<ul data-page=\"page\" data-page-size=\"3\"><li>One</li><li>Two</li></ul>",
    node: "List",
    notes: "one page of the list, switched by <ow-state> and data-set buttons: see State below"
  },
  {
    markup: "<svg viewBox=\"0 0 24 24\" width=\"20\" height=\"20\" aria-label=\"Sun\"><circle cx=\"12\" cy=\"12\" r=\"5\" fill=\"var(--warning)\"/></svg>",
    node: "Vector",
    notes: "icons and drawings, drawn natively everywhere: see Vector graphics below"
  },
  { markup: "<canvas width=\"10\" height=\"10\"></canvas>", node: "Html", notes: "anything else (<canvas>, <script>, tables, custom elements, <svg> outside the subset) stays raw HTML: web only, a snapshot elsewhere — avoid" }
]

/** A live widget: what the data section teaches, checked by the tests like the other samples. */
export const DATA_EXAMPLE = `<ow-widget title="Next meetings" size="medium" refresh="300">
  <ow-data name="wx" source="http" select="current"
           url="https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&current=temperature_2m"
           sample='{"temperature_2m": 18.4}'></ow-data>
  <ow-data name="events" source="mcp" server="calendar" tool="list_events" args='{"max":3}' select="items"
           sample='[{"title":"Standup","start":"2026-12-15T09:30:00Z","url":"https://cal.example.com/1"}]'></ow-data>
  <div data-direction="horizontal" data-justify="between">
    <ul>
      <li data-each="events" data-limit="3" data-href="{{url}}">{{title}}<small>{{start | time}}</small></li>
    </ul>
    <span data-style="display">{{wx.temperature_2m | number:0}}°</span>
  </div>
  <small data-if="!events" data-tone="muted">Nothing scheduled</small>
</ow-widget>`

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
  },
  {
    title: "Medium with a vector icon and an area chart",
    html: `<ow-widget title="Weather" size="medium" background="#3B82C4" foreground="#FFFFFF">
  <div data-direction="horizontal" data-justify="between" data-align="start">
    <div data-gap="0"><p data-tone="muted">Lisbon</p><span data-style="display">14°</span></div>
    <div data-direction="horizontal" data-gap="6">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-label="Clear">
        <circle cx="12" cy="12" r="5" fill="#FFC93C"/>
        <path d="M12 2v2M12 20v2M2 12h2M20 12h2" stroke="#FFC93C" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <strong>Clear</strong>
    </div>
  </div>
  <figure data-chart="area" data-points="14,13,12,11,10,10,11,13" data-labels="3 PM,,,6 PM,,,9 PM," aria-label="Next 8 hours"></figure>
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
    "Only the elements above have native meaning. Don't rely on CSS, classes or inline styles: they are dropped.",
    "",
    "### Vector graphics",
    "",
    "An `<svg>` becomes a native Vector (SwiftUI, web; dropped on Raycast and Adaptive Cards, which show its `aria-label`) when everything in it is in this subset; otherwise it stays raw HTML and create_widget says which element to change.",
    "",
    "- Root: `<svg viewBox=\"0 0 24 24\" width=\"20\" height=\"20\" aria-label=\"…\">`. viewBox is required (or width and height); width/height are points (without them it fills the width). `aria-label` or a `<title>` child is the accessibility label. `data-tone` on the `<svg>` sets `currentColor`.",
    "- Shapes: `<path d>` (all commands, arcs too), `<rect rx ry>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`, `<g transform>` (translate, scale, rotate, skewX/skewY, matrix), `<text>` (one line: x, y, font-size, font-weight, text-anchor, dominant-baseline; no `<tspan>`).",
    "- Paint: fill, stroke, stroke-width, stroke-linecap, stroke-linejoin, stroke-dasharray, stroke-dashoffset, opacity, fill-opacity, stroke-opacity, fill-rule, as attributes or in `style`. `fill=\"url(#id)\"` for a `<linearGradient>` or `<radialGradient>` with `<stop>`s (in `<defs>` or anywhere).",
    "- Colours: hex, rgb(), hsl(), names, `currentColor` (the text colour), and the widget's colours `var(--fg)`, `var(--bg)`, `var(--muted)`, `var(--accent)`, `var(--success)`, `var(--warning)`, `var(--danger)` — prefer these, they follow the widget's palette.",
    "- Not supported (the SVG stays raw HTML): `<filter>`, `<mask>`, `<clipPath>`, `<pattern>`, `<use>`/`<symbol>`, `<image>`, `<foreignObject>`, `<style>`, `<script>`, animation, markers, percentages. At most 400 shapes.",
    "",
    "### State: paging, tabs, toggles",
    "",
    "Declare variables with `<ow-state>` (anywhere; never drawn), change them with `data-set`, read them with `data-show-if` and `data-page`. Every surface implements this natively.",
    "",
    "- `<ow-state name=\"page\" value=\"0\" min=\"0\" max=\"3\">`: an integer (a variable that pages a list gets the last page as its max). `<ow-state name=\"tab\" options=\"day,week\" value=\"day\">`: a string. `<ow-state name=\"more\" value=\"false\">`: a boolean. `type=\"number|string|boolean\"` forces the type.",
    "- `data-set=\"page+1\"` / `\"page-1\"` steps (clamped; buttons at a bound are disabled), `data-set=\"tab=week\"` sets (the current value's button is drawn selected), `data-set=\"!more\"` toggles. Works on `<button>`, `<a>`, `<li>`.",
    "- `data-show-if=\"tab == 'week'\"` (also `\"page == 0\"`, `\"more\"`, `\"!more\"`) shows an element only while the condition holds. It is not `data-if`, which tests *data* once when the widget is built.",
    "- `<ul data-page=\"page\" data-page-size=\"4\">` shows one page of the list (size defaults to 4)."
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
    "Optional `relevance=\"0.8\"` (0–1) says how much the widget matters right now; WidgetKit Smart Stacks rotate the most relevant widget to the top. Fill it from data (`relevance=\"{{score}}\"`) or compute it in a widget source: high when something needs the user (a countdown on the day, reviews waiting), low when there's nothing to do. Leave it out when it doesn't change.",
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
    "| `data-set=\"page+1\"` | SetState — changes widget-local state (see State) |",
    "",
    "On `<button>` and `<a>` an action makes a Button; on `<li>` it makes the list item tappable."
  ].join("\n")

const data = () =>
  [
    "## Live data",
    "",
    "Widgets can load their own data and refresh on the desktop. Declare each source with `<ow-data>` inside `<ow-widget>` and use it in `{{…}}` placeholders. `refresh` on `<ow-widget>` sets the seconds between loads (default 300, at least 15).",
    "",
    "| Source | Attributes | Permission |",
    "|---|---|---|",
    "| `<ow-data name=\"wx\" source=\"http\" url=\"https://…\">` | GET, JSON or text | runs without asking |",
    "| `<ow-data name=\"up\" source=\"shell\" command=\"uptime\">` | `/bin/sh -c`, stdout as JSON or text | **the user must approve** |",
    "| `<ow-data name=\"events\" source=\"mcp\" server=\"calendar\" tool=\"list_events\" args='{\"max\":3}'>` | a tool on an MCP server the user configured | **the user must approve** |",
    "",
    "Every source takes `select=\"items.0\"` (a dot path into the result), `timeout=\"10\"` (seconds) and **`sample='…'`: JSON shaped like the selected data. Always give a sample**: the preview renders it while you write, and galleries show it.",
    "",
    "Templates:",
    "",
    "- `{{wx.temperature_2m}}` inserts a value, always as text (HTML in data is shown as text, never run). Missing values render empty.",
    "- `{{start | time}}` formats: `time`, `date`, `datetime`, `relative` (\"in 5 min\"), `number` / `number:1` (decimals), `percent` (0.42 → 42%), `upper`, `lower`, `length`, `truncate:20`, `default:\"n/a\"`. Chain with `|`.",
    "- `data-each=\"events\"` repeats an element per array item (inside, `{{title}}` reads the item, `{{this}}` is the item itself, `{{@index}}` its position); `data-limit=\"3\"` caps it.",
    "- `data-if=\"events\"` / `data-if=\"!events\"` keeps an element only if the value is non-empty / empty.",
    "- URL attributes (`href`, `data-href`, `src`) take a whole value only: `data-href=\"{{url}}\"`, never `https://x/{{id}}`; it must be http(s). `data-run` and `style` never take data.",
    "- `{{$status.events}}` is `ok`, `error`, `needs-approval` or `needs-login`.",
    "",
    "`server` names an MCP server the user configured for omniwidget (`mcp.json` in its data dir); create_widget warns when it doesn't know one.",
    "",
    "Permissions: shell and mcp sources don't run until the user approves them on their machine; until then the desktop widget shows \"Needs approval\". create_widget tells you what needs approval and the command the user runs; relay it. You can't approve anything yourself (approval_status only reports). Changing a command, server, tool or args needs a new approval, so settle them before asking. Remote MCP servers that use OAuth also need the user to sign in once (`widgetd login <server>`); until then the widget shows \"Needs login\" and create_widget says so.",
    "",
    "Privacy: by default the values of shell and mcp sources reach you redacted (`‹redacted›` for strings, 0 for numbers, the real shape) in create_widget, update_widget and get_widget results; the user sees the real data. Debug layout with that; don't ask for the data.",
    "",
    "```html",
    DATA_EXAMPLE,
    "```"
  ].join("\n")

const examples = () =>
  ["## Examples", ...EXAMPLES.flatMap((e) => ["", `### ${e.title}`, "", "```html", e.html, "```"])].join("\n")

const SECTIONS: Record<Topic, () => string> = { elements, layout, sizes, colors, actions, data, examples }

const INTRO = [
  "# Writing omniwidget widgets",
  "",
  "Write one widget as semantic HTML; omniwidget reads its meaning into native nodes (WidgetKit, Raycast, the web, chat previews).",
  "Plain semantic HTML plus a few `data-` attributes and `ow-` elements. No CSS, no scripts.",
  "Partial HTML parses too, so the preview builds up while you write. Put the most important content first.",
  "create_widget puts the widget on the user's desktop, where it stays live; for data that changes, use `<ow-data>` sources (see Live data)."
].join("\n")

export const guide = (topics?: ReadonlyArray<Topic>): string => {
  const chosen = topics && topics.length > 0 ? TOPICS.filter((t) => topics.includes(t)) : TOPICS
  return [INTRO, ...chosen.map((t) => SECTIONS[t]())].join("\n\n")
}
