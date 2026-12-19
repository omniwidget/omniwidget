# AGENTS.md

## Architecture

omniwidget turns one widget source into native widgets across surfaces through a typed IR defined in `packages/core/src/Ir.ts`:

- **Input adapters** (foreign format -> IR): `packages/core/src/HtmlDialect.ts` (semantic HTML), `packages/adaptive-cards`, `packages/a2ui`. Unknown subtrees are kept as `Html` nodes.
- **Output adapters** (IR -> surface): `packages/web`, `apps/swift-render` (SwiftUI + `owrender` CLI), `apps/macos` (Omniwidget.app + WidgetKit + LaunchAgent + embedded `widgetd`), `apps/ios` (iPhone app + Home/Lock Screen WidgetKit + JSC engine + Mac LAN sync), `packages/raycast`, `packages/adaptive-cards`. Each surface declares `Capabilities`; `Fidelity.lower` wraps undrawable nodes in `Raster` for snapshot rendering.
- **Data providers**: declarative `<ow-data>` (HTTP, shell, MCP tool calls) with safe template interpolation (`packages/core/src/Template.ts`) and approval gates in `packages/daemon/src/Approvals.ts`.
- **Chat & runtime**: `packages/mcp` (MCP server + MCP Apps live preview), `packages/daemon` (`widgetd`), `packages/cli` (unified CLI bundle).
- **Shipped widgets**: `widgets/*` (9 widgets registered in `packages/widgets/src/index.ts`).

## Commands

### TypeScript / Bun
- `bun install --frozen-lockfile` — install workspace dependencies
- `bun run typecheck` — `tsc -p .`
- `bun test` — run full test suite (`OW_LIVE=1 bun test` runs live macOS widget loaders)
- `bun run render out --sample` — render web gallery + SwiftUI PNGs (if `owrender` is built)
- `bun run site` — rebuild documentation site into `site/dist` from `docs/*.md`
- `bun scripts/pack-npm.ts` — build and pack the standalone `omniwidget` npm CLI into `dist/npm/` (`--check` runs `npm pack --dry-run`)
- `bun scripts/register-claude.ts [--apply]` — print or apply Claude Desktop / Claude Code MCP config

### Swift / Apple
- `(cd apps/swift-render && swift test && swift build -c release)` — SwiftUI renderer tests + `owrender`
- `(cd apps/companion && swift build -c release)` — standalone floating companion app
- `(cd apps/macos && ./build.sh [install])` — macOS app + WidgetKit extension + LaunchAgent + embedded `widgetd` (requires `apps/macos/Local.xcconfig`)
- `(cd apps/ios && ./build.sh [run|snapshot|device])` — iOS app + WidgetKit extension + bundled JSC engine
- `./apps/ios/engine/check.sh` — bare JavaScriptCore engine smoke check
- `./scripts/package-macos.sh` — build standalone macOS arm64 release tarball + `SHA256SUMS.txt` into `dist/release/`

## Conventions

- **Effect**: This repository uses Effect 4. Before writing Effect code, read `node_modules/effect/AGENTS.md` completely and follow its links as needed. Search `node_modules/effect/src` for APIs not covered there.
- **Changing the IR**: Follow "Changing the IR" in `docs/ir.md` (update `Ir.ts`, `HtmlDialect.ts`, both renderers, `apps/swift-render/Sources/OmniWidgetUI/IR.swift`, and docs).
- **Docs are the source of truth for the site**: Edit `docs/*.md` and `README.md`, then run `bun run site`.
- **Isolated workspaces**: Do not use `git worktree`. Use `rift` (`/Users/af/.local/bin/rift`) copy-on-write workspaces (`rift create --name <task> .`), configured in `.rift.toml`.
