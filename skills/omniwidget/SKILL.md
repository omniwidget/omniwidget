---
name: omniwidget
description: >
  Use when the user asks to create, update, style, debug, or place a desktop,
  iPhone, Lock Screen, Raycast, or chat widget, live status tile, countdown,
  metric card, PR/CI watcher, or habit tracker, or to turn an Adaptive Card or
  A2UI card into a native widget. Authors semantic HTML widgets with live
  streaming previews and desktop placement through the omniwidget MCP server.
---

<!-- Installed by `omniwidget setup`, which rewrites this file; `omniwidget uninstall` removes it. -->

omniwidget turns one semantic HTML document into native widgets on macOS & iOS WidgetKit, the floating companion app, Raycast, Adaptive Cards, and live streaming MCP Apps previews. Write plain semantic HTML with `data-` attributes and `ow-` elements — no CSS, no `<script>`.

## 1. Workflow

1. **Check existing widgets first.** Call `list_widgets` when a matching widget might already exist; use `update_widget` with its `id` to iterate in place so desktop placement and user approvals stay intact.
2. **If disconnected**, tell the user to run `brew install omniwidget/tap/omniwidget && omniwidget setup` (macOS) or `npx omniwidget@latest setup`, then restart their agent.
3. **Stream top-down.** `create_widget` and `update_widget` stream partial HTML live into the chat preview. Put `<ow-data>` (always with realistic `sample='...'` JSON) and `<ow-state>` first inside `<ow-widget>`, followed immediately by the primary label and headline metric.
4. **Verify to zero warnings.** Inspect `nodes` and `warnings` in the tool result. Your bar is **zero `Html` fallback nodes and empty `warnings`**. Fix any raw-HTML fallback or template/source warning with `update_widget` right away. When the host exposes `screenshot_widget`, call it to check visual balance and clipping. Call `widget_guide` (with optional `topics`) if you need deeper edge-case reference.

## 2. Size budgets, glanceability & Lock Screen rule

**Widgets never scroll — overflow is clipped.** Keep labels to 1–3 words, format numbers cleanly, and cap lists with `data-limit` or `data-page`.

Padding is `16 pt`. Type sizes: `display` 44pt, `title` 22pt, `headline` 17pt, `body` 15pt, `caption` 12pt.

| `size` | Points | Budget |
|---|---|---|
| `small` | 170×170 | 1 focal `display`/`title` metric or `ring` `<meter>` + 1 muted label + 1 caption (max 3 vertical rows) |
| `medium` | 364×170 | 2 horizontal columns (`data-direction="horizontal" data-justify="between"`), or header row + compact chart / `<ow-range>` (max 3 list rows) |
| `large` | 364×382 | Header + chart or stat row + 4–6 list items (or paged `<ul data-page>`) + footer actions |
| `wide` | 540×170 | 3–4 horizontal stats/gauges, or a wide timeline / multi-series chart |

- **iOS Lock Screen (`Compact` extraction):** `accessoryCircular`, `accessoryRectangular`, and `accessoryInline` automatically pick one primary value in order: (1) first non-empty `display`/`title` `Text` (adjacent `Text`-only siblings in a horizontal row join, e.g. `"4:42"` + `"PM"` → `"4:42 PM"`), (2) first `Stat` or `Gauge` (circular draws a capacity ring), (3) highest-ranked `Text`. Put a `data-tone="muted"` label right before a `display` value so Lock Screen widgets use it as the label.
- **Palette & tones:** Omit `background` and `foreground` on `<ow-widget>` for automatic system light/dark colors. When setting a mood palette (`background="#0F172A" foreground="#F1F5F9"`), keep strong contrast — muted text and tracks derive from `foreground`. Use `data-tone="default|muted|accent|success|warning|danger"` semantically, and prefer `var(--fg)`, `var(--bg)`, `var(--muted)`, `var(--accent)`, `var(--success)`, `var(--warning)`, `var(--danger)`, or `currentColor` inside `<svg>`.

## 3. Semantic HTML → native IR reference

| Markup | Native node | Key attributes |
|---|---|---|
| `<ow-widget>` | Root | `title`, `size`, `refresh` (sec, default `300`, min `15`), `relevance` (`0`–`1` for Smart Stacks), `background`, `foreground` |
| `<h1>`/`<h2>`, `<h3>`/`<h4>`/`<strong>`, `<p>`/`<span>`, `<small>`, `<code>` | `Text` | `data-style="display\|title\|headline\|body\|caption\|mono"`, `data-tone` |
| `<div>`, `<section>`, `<header>`, `<footer>`, `<main>`, `<article>`, `<aside>`, `<nav>` | `Stack` | `data-direction="vertical\|horizontal"`, `data-gap`, `data-align="start\|center\|end\|baseline"`, `data-justify="start\|between\|end"` |
| `<meter>`, `<progress>` | `Gauge` | `value`, `min`, `max`, `data-variant="ring\|bar"`, `data-tone`, `aria-label` |
| `<dl><dt>…</dt><dd>…</dd></dl>` | `Stat` | `data-delta="+12%"`, `data-tone` on `<dd>` |
| `<ul>` / `<ol>` + `<li>` | `List` | `<small>` inside `<li>` = subtitle; `data-accessory`, `data-icon`, `data-page`, `data-page-size`, action attrs on `<li>` |
| `data-chart="line\|bar\|area"` | `Chart` | `data-points` (commas; empty = gap), `data-labels`, `data-axis`, `data-threshold`, `data-threshold-label`, `data-threshold-tone`, `data-min`, `data-max`, `<ow-series name points data-tone>` |
| `<ow-range>` | `Range` | `marker` (`0`–`1`), `<ow-span from to emphasis="high\|low">`, `<ow-label at>…</ow-label>` |
| `<mark>`, `<img>`, `<button>`/`<a>` | `Badge`, `Image`, `Button` | `data-tone` on `<mark>`; `src`/`alt` (`http`/`https`) on `<img>`; action attr on `<button>`/`<a>` |
| `<svg viewBox="0 0 W H">` | `Vector` | Native paths & shapes (see subset below) |

- **Native `<svg>` subset:** Include `viewBox` (plus `width`/`height` in pt, and `aria-label` or `<title>`). Allowed: `<path d>`, `<rect rx ry>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`, `<g transform>`, single-line `<text>` (no `<tspan>`), `<linearGradient>` / `<radialGradient>` with `<stop>`. **Avoid:** `<filter>`, `<mask>`, `<clipPath>`, `<pattern>`, `<use>`/`<symbol>`, `<image>`, `<foreignObject>`, `<style>`, `<script>`, animation, markers, `%` lengths (max 400 shapes).
- **Widget-local state (`<ow-state>`):** Declare `<ow-state name="tab" options="today,week" value="today"></ow-state>`, `<ow-state name="page" value="0"></ow-state>`, or `<ow-state name="more" value="false"></ow-state>`. Mutate via `data-set="tab=week"`, `data-set="page+1"`, `data-set="page-1"`, or `data-set="!more"` on `<button>`, `<a>`, or `<li>`. Gate UI via `data-show-if="tab == 'week'"` or `data-show-if="!more"`, and page lists via `<ul data-page="page" data-page-size="3">`. Runs natively via WidgetKit App Intents on macOS and iOS.
- **Actions:** `href` / `data-href` (`OpenUrl`: `http`, `https`, `mailto`), `data-prompt` (`Prompt` back to the agent), `data-run` (`Run` after user confirmation in the macOS app), `data-set` (`SetState`).

## 4. Live data (`<ow-data>`), approvals & pitfalls

| Source | Attributes | Approval |
|---|---|---|
| `http` | `url="https://…"`, optional `select`, `timeout`, `sample` | None — **prefer public HTTPS JSON APIs** when they fit |
| `shell` | `command="…"`, optional `select`, `timeout`, `sample` | User approves exact command (`omniwidget daemon approve <id>` or menu bar → **Approvals…**) |
| `mcp` | `server`, `tool`, `args='{"k":"v"}'`, optional `select`, `timeout`, `sample` | User approves exact call (and `omniwidget daemon login <server>` for OAuth servers) |

- **Formatters (`{{path | fmt}}`, chainable):** `time`, `date`, `datetime`, `relative`, `number`, `number:1`, `percent`, `upper`, `lower`, `length`, `truncate:24`, `default:"—"`.
- **Loops & data checks:** `data-each="items" data-limit="4"` (inside: `{{field}}`, `{{this}}`, `{{@index}}`), `data-if="items"` / `data-if="!items"` (evaluated once at build time — distinct from runtime `data-show-if`), and `{{$status.name}}` (`ok`, `error`, `needs-approval`, `needs-login`).
- **Hard pitfalls:**
  - **Never splice URLs.** `href="https://github.com/{{repo}}"` is stripped. Return the full `https://…` URL from the data source and write `data-href="{{url}}"`. Never interpolate inside `data-run` or `style`.
  - **Never write `<script>`, `<style>`, `<table>`, `<canvas>`, or CSS classes.** Use `<dl>` for label/value pairs and `<ul>` with `data-accessory` for rows.
  - **Settle `shell`/`mcp` commands before asking for approval.** Changing any command, server, tool, or args invalidates approval.
  - **Respect privacy redaction.** Live `shell` and `mcp` values come back redacted (`‹redacted›` / `0`, real shape) unless the user enabled `shareDataWithAgent`. Verify layout from the shape; never ask the user to paste private output.
- **Surfaces:** `create_widget` places widgets on the desktop by default (`show: false` keeps it chat-only; manage with `show_widget`, `hide_widget`, `delete_widget`). iPhone syncs over LAN (`omniwidget daemon sync pair`) or imports standalone widgets via `omniwidget://add?html=<percent-encoded-html>`.

## 5. Reference examples

### Live HTTP weather (`medium`, zero approval, native SVG + area chart)

```html
<ow-widget title="Madrid Weather" size="medium" refresh="900" background="#1E3A5F" foreground="#F1F5F9">
  <ow-data name="wx" source="http" select="current"
           url="https://api.open-meteo.com/v1/forecast?latitude=40.42&longitude=-3.70&current=temperature_2m,relative_humidity_2m"
           sample='{"temperature_2m": 18.4, "relative_humidity_2m": 54}'></ow-data>
  <ow-data name="hrs" source="http" select="hourly.temperature_2m"
           url="https://api.open-meteo.com/v1/forecast?latitude=40.42&longitude=-3.70&hourly=temperature_2m&forecast_hours=8"
           sample='[18, 17, 16, 15, 14, 14, 15, 17]'></ow-data>
  <div data-direction="horizontal" data-justify="between" data-align="start">
    <div data-gap="2">
      <p data-tone="muted">Madrid</p>
      <span data-style="display">{{wx.temperature_2m | number:0}}°</span>
    </div>
    <div data-direction="horizontal" data-gap="6" data-align="center">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-label="Clear">
        <circle cx="12" cy="12" r="5" fill="var(--warning)"/>
        <path d="M12 2v2M12 20v2M2 12h2M20 12h2" stroke="var(--warning)" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <small data-tone="muted">{{wx.relative_humidity_2m | number:0}}% humidity</small>
    </div>
  </div>
  <figure data-chart="area" data-points="{{hrs}}" data-labels="Now,,,+3h,,,+6h," aria-label="Next 8 hours"></figure>
</ow-widget>
```

### Interactive tabbed & paged PR queue (`large`, shell source + `<ow-state>`)

```html
<ow-widget title="Pull Requests" size="large" refresh="300" relevance="0.8">
  <ow-data name="review" source="shell"
           command="gh search prs --review-requested=@me --state=open --json title,url,repository,updatedAt"
           sample='[{"title":"Fix token refresh","url":"https://github.com/org/app/pull/42","repository":{"name":"app"},"updatedAt":"2026-12-19T10:30:00Z"},{"title":"Add dark theme tokens","url":"https://github.com/org/ui/pull/18","repository":{"name":"ui"},"updatedAt":"2026-12-19T08:00:00Z"}]'></ow-data>
  <ow-data name="mine" source="shell"
           command="gh search prs --author=@me --state=open --json title,url,repository,updatedAt"
           sample='[{"title":"Release v0.1.0 docs","url":"https://github.com/org/docs/pull/7","repository":{"name":"docs"},"updatedAt":"2026-12-19T09:15:00Z"}]'></ow-data>
  <ow-state name="tab" options="review,mine" value="review"></ow-state>
  <ow-state name="page" value="0"></ow-state>
  <div data-direction="horizontal" data-justify="between" data-align="center">
    <h2>Pull Requests</h2>
    <div data-direction="horizontal" data-gap="6">
      <button data-set="tab=review">Review</button>
      <button data-set="tab=mine">Mine</button>
    </div>
  </div>
  <div data-show-if="tab == 'review'">
    <ul data-page="page" data-page-size="3">
      <li data-each="review" data-href="{{url}}" data-accessory="{{repository.name}}">{{title}}<small>{{updatedAt | relative}}</small></li>
    </ul>
    <small data-if="!review" data-tone="muted">Nothing waiting for review</small>
  </div>
  <div data-show-if="tab == 'mine'">
    <ul data-page="page" data-page-size="3">
      <li data-each="mine" data-href="{{url}}" data-accessory="{{repository.name}}">{{title}}<small>{{updatedAt | relative}}</small></li>
    </ul>
    <small data-if="!mine" data-tone="muted">No open pull requests</small>
  </div>
  <div data-direction="horizontal" data-justify="between" data-align="center">
    <button data-set="page-1">Prev</button>
    <button data-set="page+1">Next</button>
  </div>
</ow-widget>
```
