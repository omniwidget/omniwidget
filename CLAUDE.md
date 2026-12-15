# omniwidget

One widget source, many surfaces: macOS WidgetKit, Raycast widgets, a companion
floating-widget app, and agent chats (MCP Apps). Adapter-first: everything goes
through the IR in `packages/core/src/Ir.ts`.

- Input adapters: foreign format → IR (`HtmlDialect.ts` first; MCP Apps, A2UI, Adaptive Cards next)
- Output adapters: IR → surface, each declaring `Capabilities`; `Fidelity.lower`
  wraps undrawable nodes in `Raster` (draw as a snapshot image)
- Data providers: shell, HTTP, MCP tool calls
- Agents author semantic HTML (see the mapping in `HtmlDialect.ts`); we read its
  meaning into native nodes, and keep unknown subtrees as `Html`

Bun for everything (`bun test`, `bun run typecheck`, `bun run render`,
`bun run site`). Swift lives in `apps/` (`apps/swift-render`: SwiftUI renderer +
`owrender` CLI; build with `swift build -c release` there).

Docs are the source of truth for the site: edit `docs/*.md` and `README.md`,
then `bun run site`. When the IR changes, follow "Changing the IR" in
`docs/ir.md` (dialect, both renderers, `IR.swift`, docs). The site is published
as a claude.ai artifact (slug c09a97af-62eb-44f2-9ddf-23d1a94eb749); republish
site/dist with base_version from get_artifact.

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.
