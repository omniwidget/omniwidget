---
name: omniwidget
description: >
  Use when the user asks to create, update, preview, list, or place a desktop,
  phone, Raycast, or chat widget, live status card, countdown, monitor, or
  mini-dashboard. Authors semantic HTML widgets with live streaming previews
  and desktop placement through the omniwidget MCP server.
---

<!-- Installed by `omniwidget setup`, which rewrites this file; `omniwidget uninstall` removes it. -->

Use the `omniwidget` MCP server whenever the user asks for a widget, live status card, mini-dashboard, or desktop/phone tile.

1. Call `widget_guide` on the `omniwidget` MCP server before your first `create_widget` (pass `topics` if you only need specific sections). If the `omniwidget` MCP server is disconnected, tell the user to run `npx omniwidget@latest setup` (or `omniwidget setup`) and restart their agent.
2. Write ordinary semantic HTML inside `<ow-widget title="..." size="small|medium|large|wide" background="#..." foreground="#...">`: headings/paragraphs → `Text`, `<meter>`/`<progress>` → `Gauge`, `<dl><dt>/<dd>` → `Stat`, `<ul>`/`<ol>` → `List`, `data-chart="line|bar|area"` → `Chart`, simple `<svg viewBox="...">` → native `Vector`, `<ow-state>` + `data-set` / `data-show-if` / `data-page` → interactive local state. Never write `<script>` or external CSS.
3. For live data, declare `<ow-data name="..." source="http|shell|mcp" ... sample='...'>` (always provide `sample` JSON matching the selected data so streaming previews render right away) and bind values with `{{...}}`, `data-each`, and `data-if`.
4. Call `create_widget` (or `update_widget`) so the host renders the live MCP Apps preview and `widgetd` puts it on the desktop. If `approval.needed` is true (`shell` or `mcp` sources) or `login.needed` is true (OAuth MCP servers), relay `approval.instructions` / `login.instructions` to the user — never attempt to bypass approvals.
