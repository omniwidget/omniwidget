/**
 * Builds the documentation site into site/dist:
 *  - the docs pages come from docs/*.md (single source of truth)
 *  - the live demo is site/app.ts, bundled with the real omniwidget packages
 *  - SwiftUI renders come from scripts/render.ts + owrender
 *   bun scripts/site.ts
 */
import { Marked, Renderer } from "marked"

const root = `${import.meta.dir}/..`
const dist = `${root}/site/dist`

const docs = [
  { id: "architecture", label: "Architecture" },
  { id: "html-dialect", label: "HTML dialect" },
  { id: "data-sources", label: "Data sources" },
  { id: "ir", label: "IR reference" },
  { id: "writing-a-widget", label: "Writing a widget" },
  { id: "renderers", label: "Renderers" },
  { id: "widgets", label: "Widget catalog" },
  { id: "mcp", label: "MCP server" },
  { id: "raycast", label: "Raycast" },
  { id: "companion", label: "Companion app" },
  { id: "macos-widgets", label: "macOS widgets" },
  { id: "ios", label: "iOS" },
  { id: "adaptive-cards", label: "Adaptive Cards" },
  { id: "a2ui", label: "A2UI" },
  { id: "adapters", label: "Adapters & protocols" },
  { id: "dogfood-sunrise-sunset", label: "Dogfood log" },
  { id: "releasing", label: "Releasing" },
  { id: "roadmap", label: "Roadmap" }
]

// 1. fresh SwiftUI renders
// --sample: never publish this machine's live data (system stats, PRs, habits)
const r = Bun.spawnSync(["bun", `${root}/scripts/render.ts`, dist, "--sample"], { cwd: root, stderr: "inherit" })
if (r.exitCode !== 0) throw new Error("render failed")

// 2. live demo bundle
const built = await Bun.build({ entrypoints: [`${root}/site/app.ts`], target: "browser", minify: true })
if (!built.success) throw new AggregateError(built.logs, "bundle failed")
const js = (await built.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script")

// 3. docs (pass 1: parse & collect heading slugs; pass 2: rewrite internal/cross-doc links)
const ids = new Set(docs.map((d) => d.id))
const docSlugs = new Map<string, Set<string>>()

const slugify = (raw: string): string =>
  raw
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/ /g, "-")
    .replace(/^-+|-+$/g, "")

const parsedDocs = await Promise.all(
  docs.map(async (d) => {
    const md = await Bun.file(`${root}/docs/${d.id}.md`).text()
    const counts = new Map<string, number>()
    const slugs = new Set<string>()
    docSlugs.set(d.id, slugs)
    const renderer = new Renderer()
    renderer.heading = function ({ tokens, depth }) {
      const inner = this.parser.parseInline(tokens)
      const base = slugify(inner) || "section"
      const n = counts.get(base) ?? 0
      counts.set(base, n + 1)
      const slug = n === 0 ? base : `${base}-${n}`
      slugs.add(slug)
      return `<h${depth} id="${d.id}--${slug}">${inner}</h${depth}>\n`
    }
    const html = await new Marked({ renderer }).parse(md)
    return { id: d.id, html }
  })
)

const sections = parsedDocs
  .map(({ id, html }) => {
    const slugs = docSlugs.get(id)
    const rewritten = html
      .replace(/href="#([a-z0-9-]+)"/g, (m, anchor: string) =>
        slugs?.has(anchor) ? `href="#${id}--${anchor}"` : m
      )
      .replace(/href="(?:docs\/)?([a-z0-9-]+)\.md(?:#([a-z0-9-]+))?"/g, (m, docId: string, anchor?: string) => {
        if (!ids.has(docId)) return m
        if (anchor && docSlugs.get(docId)?.has(anchor)) return `href="#${docId}--${anchor}"`
        return `href="#${docId}"`
      })
      .replace(/href="(?:\.\.\/)?(CHANGELOG\.md|LICENSE)"/g, (_, file: string) =>
        `href="https://github.com/omniwidget/omniwidget/blob/main/${file}"`
      )
      .replace(/<table>/g, '<div class="scroll"><table>')
      .replace(/<\/table>/g, "</table></div>")
    return `<section class="doc" id="${id}">${rewritten}</section>`
  })
  .join("\n")

const built_at = `${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(Date.now())} UTC`

const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>omniwidget</title>
<meta name="description" content="Write a widget once as semantic HTML. Render it natively across macOS and iOS WidgetKit, Raycast, Windows Adaptive Cards, and MCP Apps.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;800&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#10172a);--ink:light-dark(#14203a,#e4eaf4);--soft:light-dark(#55607a,#a3aec4);
--line:light-dark(#dfe6ef,#26304a);--code:light-dark(#eef5fc,#18223a);--sky:#a7cdef;--navy:#11243b;--coral:#ff8a5c}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
html{scroll-padding-top:24px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 Onest,system-ui,-apple-system,sans-serif;overflow-x:clip}
a{color:inherit;text-decoration-color:var(--coral);text-underline-offset:3px}
.band{padding-block:clamp(28px,4vw,64px);padding-inline:max(5vw,16px)}
.wrap{max-width:1240px;margin:0 auto}
.hero{position:relative;color:#f3f1f7;background:linear-gradient(180deg,#1c2440 0%,#3a3f62 45%,#8c7489 78%,#c49b97 100%);overflow:hidden;padding-bottom:140px}
.hero .stars{position:absolute;inset:0;background-image:radial-gradient(1.5px 1.5px at 12% 18%,#fff9 50%,#0000),radial-gradient(1px 1px at 33% 9%,#fff8 50%,#0000),radial-gradient(1.5px 1.5px at 58% 22%,#fffa 50%,#0000),radial-gradient(1px 1px at 76% 12%,#fff8 50%,#0000),radial-gradient(1.5px 1.5px at 91% 30%,#fff9 50%,#0000),radial-gradient(1px 1px at 22% 38%,#fff6 50%,#0000),radial-gradient(1px 1px at 68% 40%,#fff6 50%,#0000)}
.hero svg.hills{position:absolute;left:0;right:0;bottom:0;width:100%;height:180px}
.hero .wrap{position:relative}
h1{font-size:clamp(40px,6vw,52px);line-height:1.05;font-weight:800;margin:0 0 12px;letter-spacing:-.02em}
.lead{font-size:clamp(17px,2vw,20px);max-width:620px;margin:0 0 22px;color:#e3def0}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 28px}
.chip,.seg button{font:500 15px Onest,system-ui,sans-serif;min-height:44px;padding:0 16px;border-radius:999px;border:1px solid #ffffff55;background:#ffffff14;color:inherit;cursor:pointer}
.chip[aria-pressed=true]{background:var(--sky);color:var(--navy);border-color:var(--sky)}
.chip:focus-visible,.seg button:focus-visible,.copy:focus-visible{outline:3px solid var(--coral);outline-offset:2px}
.stage{display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start}
.stage .col{display:flex;flex-direction:column;gap:24px}
.slot{min-height:170px}
.note{font-size:13px;color:#e3def0;margin-top:18px}
h2{font-size:clamp(28px,4vw,40px);line-height:1.1;margin:0 0 10px;letter-spacing:-.01em}
.split{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:28px;align-items:start}
.renders{display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start}
.renders img{display:block;max-width:100%;height:auto}
.renders figure{margin:0}
figcaption{font-size:13px;color:var(--soft);margin-top:6px}
.gallery{display:flex;flex-wrap:wrap;gap:28px 24px;margin-top:20px;align-items:flex-start}
.tile{margin:0}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:12px;margin:24px 0 0;padding:0;list-style:none}
.steps li{background:var(--code);border-radius:14px;padding:14px 16px}
.steps b{display:block;font-size:17px}
.steps span{color:var(--soft);font-size:15px}
.steps li:nth-child(3){background:var(--navy);color:#f3f1f7}.steps li:nth-child(3) span{color:#c9d6e8}
.inspect{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:20px;margin-top:20px}
.pane{border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
.pane header{display:flex;justify-content:space-between;align-items:center;padding:8px 8px 8px 16px;border-bottom:1px solid var(--line);font-weight:600}
.pane pre{margin:0;max-height:420px;border-radius:0}
.copy{font:500 14px Onest,system-ui,sans-serif;min-height:44px;padding:0 14px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer}
.seg{display:inline-flex;gap:6px;flex-wrap:wrap}
.seg button{border-color:var(--line);background:var(--bg)}
.seg button[aria-pressed=true]{background:var(--sky);color:var(--navy);border-color:var(--sky)}
pre,.scroll{overflow-x:auto}
pre{background:var(--code);padding:14px 16px;border-radius:12px;font:13.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}
code{font:0.92em ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
:not(pre)>code{background:var(--code);padding:1px 5px;border-radius:5px}
.toc{display:flex;gap:8px;overflow-x:auto;padding-bottom:6px;margin-bottom:8px}
.toc a{flex:none;text-decoration:none;padding:10px 14px;border-radius:999px;background:var(--code);font-weight:500;font-size:15px}
.toc a:hover{background:var(--sky);color:var(--navy)}
.doc{max-width:860px;padding-top:28px;border-top:1px solid var(--line);margin-top:28px}
.doc h1{font-size:clamp(30px,4vw,40px);margin-bottom:14px}
.doc h2{font-size:24px;margin-top:30px}
.doc h3{font-size:19px;margin-top:24px}
.doc p,.doc li{max-width:70ch}
.doc blockquote{margin:16px 0;padding:10px 16px;border-left:4px solid var(--coral);background:var(--code);border-radius:0 10px 10px 0}
table{border-collapse:collapse;font-size:15px;width:100%}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600}
footer{background:var(--navy);color:#c9d6e8;font-size:15px}
footer p{margin:0 0 6px;max-width:70ch}
@media(max-width:420px){.slot{zoom:.86}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}
</style>
</head>
<body>
<header class="hero band">
  <div class="stars"></div>
  <div class="wrap">
    <h1>omniwidget</h1>
    <p class="lead">Write a widget once as semantic HTML, or ask Claude for one. It renders live in chat, then lands on your desktop as a native widget: macOS &amp; iOS widgets, Raycast, Windows. This one is running live in your browser: pick a city.</p>
    <div class="chips" id="places" role="group" aria-label="City"></div>
    <div class="stage">
      <div class="slot" id="w-large"></div>
      <div class="col"><div class="slot" id="w-small"></div><div class="slot" id="w-medium"></div></div>
    </div>
    <p class="note">The Sunrise &amp; Sunset widget, built in this page by the real omniwidget pipeline and drawn by its web renderer. Times are for the city, in its own time zone.</p>
  </div>
  <svg class="hills" viewBox="0 0 1440 180" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 120 C120 70 210 95 300 80 C390 64 450 30 540 48 C640 68 700 104 800 92 C900 80 960 40 1060 52 C1170 66 1240 110 1340 96 L1440 88 L1440 180 L0 180Z" fill="#6c5e70"/>
    <path d="M0 150 C140 118 240 136 360 124 C480 112 560 90 680 106 C800 122 880 146 1000 134 C1120 122 1220 100 1440 128 L1440 180 L0 180Z" fill="#4a4152"/>
    <path d="M0 180 L0 166 C200 150 380 170 560 160 C760 148 980 172 1180 158 C1300 150 1380 160 1440 156 L1440 180Z" fill="var(--bg)"/>
  </svg>
</header>

<main>
<section class="band"><div class="wrap">
  <h2>One source, real native views</h2>
  <p>The same widget source, sent through the SwiftUI renderer and exported by SwiftUI's own <code>ImageRenderer</code>. No web view is involved: these are <code>HStack</code>s, <code>Text</code> and shapes.</p>
  <div class="renders">
    <figure><img src="sun-large-swiftui.png" width="388" height="406" alt="Large Sunrise and Sunset widget drawn by SwiftUI"><figcaption>large</figcaption></figure>
    <div class="col" style="display:flex;flex-direction:column;gap:18px">
      <figure><img src="sun-small-swiftui.png" width="194" height="194" alt="Small widget drawn by SwiftUI"><figcaption>small</figcaption></figure>
      <figure><img src="sun-medium-swiftui.png" width="388" height="194" alt="Medium widget drawn by SwiftUI"><figcaption>medium · Toronto, rendered ${built_at}</figcaption></figure>
    </div>
  </div>
  <ol class="steps">
    <li><b>Widget source</b><span>settings, a loader, a view per size</span></li>
    <li><b>HTML dialect</b><span>&lt;meter&gt; is a gauge, &lt;dl&gt; is stats</span></li>
    <li><b>IR</b><span>typed nodes, validated by Effect Schema</span></li>
    <li><b>Renderers</b><span>web, SwiftUI, WidgetKit, Raycast, Adaptive Cards</span></li>
  </ol>
</div></section>

<section class="band" style="padding-top:0"><div class="wrap">
  <h2>More widgets, same pipeline</h2>
  <p>Every widget that ships with omniwidget, drawn by the web renderer. The pure ones run live in this page; the ones that need your Mac, your files or GitHub show their fictional sample data here.</p>
  <div class="gallery" id="gallery"></div>
</div></section>

<section class="band" style="padding-top:0"><div class="wrap">
  <h2>Look inside</h2>
  <p>What the widget wrote, and what omniwidget understood. Pick a size; both panes follow the city above.</p>
  <div class="seg" id="sizes" role="group" aria-label="Size">
    <button type="button" data-size="small" aria-pressed="true">Small</button>
    <button type="button" data-size="medium" aria-pressed="false">Medium</button>
    <button type="button" data-size="large" aria-pressed="false">Large</button>
  </div>
  <div class="inspect">
    <div class="pane"><header>HTML source <button class="copy" type="button" data-copy="src">Copy</button></header><pre id="src"></pre></div>
    <div class="pane"><header>IR <button class="copy" type="button" data-copy="ir">Copy</button></header><pre id="ir"></pre></div>
  </div>
</div></section>

<section class="band" style="padding-top:0" id="docs"><div class="wrap">
  <h2>Documentation</h2>
  <nav class="toc scroll" aria-label="Guides">${docs.map((d) => `<a href="#${d.id}">${d.label}</a>`).join("")}</nav>
  ${sections}
</div></section>
</main>

<footer class="band"><div class="wrap">
  <p>omniwidget is an independent, <a href="https://github.com/omniwidget/omniwidget/blob/main/LICENSE">MIT-licensed</a> project (<a href="https://github.com/omniwidget/omniwidget">GitHub</a>). It is not affiliated with or endorsed by Anthropic, Raycast, Apple, Microsoft or Google.</p>
  <p>This page is built from the project's own docs and runs the project's own code.</p>
</div></footer>
<script type="module">${js}</script>
</body>
</html>`

const leftoverMd = [...sections.matchAll(/href="([^"]*\.md(?:#[^"]*)?)"/g)]
  .map((m) => m[1]!)
  .filter((h) => !/^https?:\/\//.test(h))
if (leftoverMd.length > 0) {
  throw new Error(`Broken .md links in docs: ${[...new Set(leftoverMd)].join(", ")}`)
}
const pageIds = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!))
const brokenAnchors = [...page.matchAll(/href="#([^"]+)"/g)]
  .map((m) => m[1]!)
  .filter((anchor) => !pageIds.has(anchor))
if (brokenAnchors.length > 0) {
  throw new Error(`Broken #anchor links in site: ${[...new Set(brokenAnchors)].join(", ")}`)
}

await Bun.write(`${dist}/index.html`, page)
await Bun.write(`${dist}/.nojekyll`, "")
console.log(`site → ${dist}/index.html (${(page.length / 1024).toFixed(0)} KB)`)
