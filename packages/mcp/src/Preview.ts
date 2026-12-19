/**
 * The `ui://omniwidget/preview.html` MCP Apps resource: one self-contained
 * page with the browser bundle of `preview/app.ts` (the real HtmlDialect
 * parser and web renderer) and the renderer's CSS inlined.
 */
import { realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { CSS, SIZES } from "@omniwidget/web"

export const PREVIEW_URI = "ui://omniwidget/preview.html"
export const PREVIEW_MIME_TYPE = "text/html;profile=mcp-app"

export class PreviewBuildError extends Schema.TaggedError<PreviewBuildError>()("PreviewBuildError", {
  message: Schema.String
}) {}

/**
 * Page chrome (status line, placeholder) follows the host's standard MCP Apps
 * style variables when it sends them, with our own fallbacks. The widget keeps
 * its own look: it should match what native surfaces draw.
 */
const PAGE_CSS = `
html,body{margin:0;padding:0;background:transparent}
#app{display:inline-block;padding:8px}
#status{font:12px/1.4 var(--font-sans,system-ui,sans-serif);color:var(--color-text-secondary,#6e6e73);margin-top:6px;max-width:${SIZES.wide.width}px;white-space:pre-wrap}
#status:empty{display:none}
#status[data-kind=error]{color:var(--color-text-danger,#c4302b)}
.ow-placeholder{width:${SIZES.medium.width}px;height:${SIZES.medium.height}px;border-radius:22px;
  background:color-mix(in srgb,currentColor 8%,transparent);display:flex;align-items:center;justify-content:center;
  font:13px var(--font-sans,system-ui,sans-serif);color:var(--color-text-secondary,#6e6e73)}
[data-theme=dark] .ow-widget{--fg:#f5f5f7;--bg:#2c2c2e}
[data-theme=dark] #status{color:var(--color-text-secondary,#a1a1a6)}
[data-ow-prompt],[data-ow-open]{cursor:pointer}
`

/** Keeps inlined code from closing its `<script>` early. */
const inlineScript = (js: string) => js.replace(/<\/(script)/gi, "<\\/$1")

export const page = (js: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>omniwidget preview</title>
<style>${CSS}${PAGE_CSS}</style>
</head>
<body>
<div id="app"><div id="stage"><div class="ow-placeholder">Waiting for the widget…</div></div><div id="status"></div></div>
<script type="module">${inlineScript(js)}</script>
</body>
</html>
`

/** Bundles the browser entry with Bun.build and wraps it in the page. */
export const buildPreview: Effect.Effect<string, PreviewBuildError> = Effect.tryPromise({
  try: async () => {
    const prebuiltPath = process.env.OMNIWIDGET_PREVIEW_HTML_PATH
    if (prebuiltPath) {
      const file = Bun.file(prebuiltPath)
      if (await file.exists()) return await file.text()
    }
    let execDir: string | undefined
    try { execDir = dirname(realpathSync(process.execPath)) } catch { /* ignore */ }
    if (execDir) {
      for (const candidate of [join(execDir, "preview.html"), join(execDir, "..", "share", "omniwidget", "preview.html")]) {
        const f = Bun.file(candidate)
        if (await f.exists()) return await f.text()
      }
    }
    const localPrebuilt = Bun.file(new URL("./preview.html", import.meta.url))
    if (await localPrebuilt.exists()) return await localPrebuilt.text()

    const result = await Bun.build({
      entrypoints: [new URL("./preview/app.ts", import.meta.url).pathname],
      target: "browser",
      format: "esm",
      minify: true
    })
    const output = result.outputs[0]
    if (!result.success || output === undefined) {
      throw new Error(result.logs.map((l) => l.message).join("\n") || "no output")
    }
    return page(await output.text())
  },
  catch: (cause) => new PreviewBuildError({ message: `Could not bundle the preview: ${cause instanceof Error ? cause.message : String(cause)}` })
})

export class Preview extends Context.Service<Preview, { readonly html: string }>()("@omniwidget/mcp/Preview") {
  /** Builds the page once, when the server starts. */
  static readonly layer = Layer.effect(Preview, Effect.map(buildPreview, (html) => Preview.of({ html })))
}
