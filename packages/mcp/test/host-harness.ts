/**
 * A minimal fake MCP Apps host, for driving the preview page in a headless
 * browser: it embeds the page in an iframe, answers `ui/initialize`, streams
 * the HTML in growing `tool-input-partial` chunks, sends `tool-input` and
 * `tool-result`, clicks a prompt button, asks for a screenshot, and writes
 * everything it saw as JSON to `POST /done` on the page's own server.
 */
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c")

export const hostPage = (preview: string, args: { readonly title: string; readonly size: string; readonly html: string }, resultWidget: unknown) => `<!DOCTYPE html>
<html><body>
<iframe id="f" sandbox="allow-scripts allow-same-origin" style="width:800px;height:600px;border:0"></iframe>
<pre id="out"></pre>
<script>
const preview = ${js(preview)};
const args = ${js(args)};
const resultWidget = ${js(resultWidget)};
const f = document.getElementById("f");
const out = { received: [], frames: [], messages: [], links: [], sizes: [], screenshot: null, tools: null, theme: null, final: null };
const send = (m) => f.contentWindow.postMessage({ jsonrpc: "2.0", ...m }, "*");
const stage = () => f.contentDocument.getElementById("stage").innerHTML;
const tick = () => new Promise((r) => setTimeout(r, 20));
let nextId = 1000;
const waiting = new Map();
const call = (method, params) => { const id = nextId++; send({ id, method, params }); return new Promise((r) => waiting.set(id, r)); };

async function run() {
  // Stream the HTML in chunks, like a host recovering partial JSON.
  const step = Math.max(1, Math.ceil(args.html.length / 12));
  for (let n = step; n < args.html.length; n += step) {
    send({ method: "ui/notifications/tool-input-partial", params: { arguments: { title: args.title, size: args.size, html: args.html.slice(0, n) } } });
    await tick();
    out.frames.push(stage().length);
  }
  send({ method: "ui/notifications/tool-input", params: { arguments: args } });
  await tick();
  send({ method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "ok" }], structuredContent: { widget: resultWidget } } });
  await tick();
  send({ method: "ui/notifications/host-context-changed", params: { theme: "light" } });
  await tick();
  out.theme = f.contentDocument.documentElement.dataset.theme;
  out.final = stage();
  f.contentDocument.querySelector("[data-ow-prompt]")?.click();
  f.contentDocument.querySelector("[data-ow-open]")?.click();
  await tick();
  out.tools = await call("tools/list", {});
  const shot = await call("tools/call", { name: "screenshot_widget", arguments: {} });
  out.screenshot = shot.result?.content?.[0]?.type === "image"
    ? { mimeType: shot.result.content[0].mimeType, bytes: shot.result.content[0].data.length, png: shot.result.content[0].data.startsWith("iVBORw0KGgo"), data: shot.result.content[0].data }
    : shot;
  out.done = true;
  flush();
  await fetch("/done", { method: "POST", body: JSON.stringify(out) });
}
const flush = () => { document.getElementById("out").textContent = JSON.stringify(out); };
window.addEventListener("error", (e) => { out.errors = [...(out.errors ?? []), String(e.message)]; flush(); });

window.addEventListener("message", (e) => {
  if (e.source !== f.contentWindow) return;
  const m = e.data;
  out.received.push(m.method ?? "response");
  if (m.method === "ui/initialize") {
    out.initialize = m.params;
    send({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "test-host", version: "0" }, hostCapabilities: { openLinks: {} }, hostContext: { theme: "dark" } } });
  } else if (m.method === "ui/notifications/initialized") {
    out.initialTheme = f.contentDocument.documentElement.dataset.theme;
    run();
  } else if (m.method === "ui/message") {
    out.messages.push(m.params);
    send({ id: m.id, result: {} });
  } else if (m.method === "ui/open-link") {
    out.links.push(m.params.url);
    send({ id: m.id, result: {} });
  } else if (m.method === "ui/notifications/size-changed") {
    out.sizes.push(m.params);
  } else if (m.method === undefined && waiting.has(m.id)) {
    waiting.get(m.id)(m);
    waiting.delete(m.id);
  }
  flush();
});
f.srcdoc = preview;
</script>
</body></html>`
