/**
 * The JavaScriptCore engine bundle (jsc/engine.ts, as iOS runs it): built with
 * apps/ios/engine/build.ts and run in a bare JavaScriptCore shell (macOS's
 * `jsc`), with a fake native fetch, so no Bun or web globals can leak in.
 */
import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"
const hasJsc = await Bun.file(JSC).exists()

const prelude = `
var console = { log: print, error: print, warn: print, info: print, debug: print };
var fetched = [];
var __owNative = { log: function() {}, fetch: function(url, method, headers, timeoutMs, done) {
  fetched.push({ url: url, method: method, headers: JSON.parse(headers) });
  setTimeout(function() {
    if (url.indexOf("fail") >= 0) done("offline", 0, "{}", "", url);
    else done(null, 200, '{"content-type":"application/json"}', '{"current":{"temperature_2m":21.4}}', url);
  }, 1);
}};
`

const widget = `<ow-widget title="Berlin" size="small" refresh="900">
  <ow-data name="wx" source="http" select="current" sample='{"temperature_2m":18}'
           url="https://api.open-meteo.com/v1/forecast?latitude=52.5&amp;longitude=13.4&amp;current=temperature_2m"></ow-data>
  <ow-data name="up" source="shell" command="uptime"></ow-data>
  <p data-tone="muted">Berlin</p><h2>{{wx.temperature_2m | number:1}}°</h2><small>{{$status.up}}</small>
</ow-widget>`

const run = async (script: string) => {
  const dir = await mkdtemp(join(tmpdir(), "ow-jsc-"))
  try {
    const bundle = join(dir, "engine.js")
    const build = Bun.spawnSync(["bun", join(import.meta.dir, "../../../apps/ios/engine/build.ts"), bundle])
    expect(build.exitCode).toBe(0)
    await Bun.write(join(dir, "pre.js"), prelude)
    await Bun.write(join(dir, "run.js"), script)
    const p = Bun.spawnSync([JSC, join(dir, "pre.js"), bundle, join(dir, "run.js")])
    return p.stdout.toString().trim().split("\n")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test.skipIf(!hasJsc)("inspect, preview and build in bare JavaScriptCore", async () => {
  const html = JSON.stringify(widget)
  const out = await run(`
    print(omniwidget.inspect(${html}));
    print(omniwidget.preview(${html}, "w", "medium"));
    omniwidget.build(${html}, "w", "small,large", function(e, r) { print(JSON.stringify({ e: e, r: JSON.parse(r), fetched: fetched })) });
    omniwidget.build(${html.replace("api.open-meteo", "fail.example")}, "w", "", function(e, r) { print(JSON.stringify({ e: e })) });
  `)
  const inspect = JSON.parse(out[0]!)
  expect(inspect.sources.map((s: { name: string; available: boolean }) => [s.name, s.available])).toEqual([["wx", true], ["up", false]])
  expect(inspect.refresh).toBe(900)
  const preview = JSON.parse(out[1]!)
  expect(preview.size).toBe("medium")
  expect(preview.root.children[1].text).toBe("18.0°")
  const results = out.slice(2).map((l) => JSON.parse(l))
  const ok = results.find((r) => r.r)
  expect(ok.e).toBeNull()
  expect(Object.keys(ok.r.widgets).sort()).toEqual(["large", "small"])
  expect(ok.r.widgets.small.root.children[1].text).toBe("21.4°")
  expect(ok.r.widgets.small.root.children[2].text).toBe("error")
  expect(ok.r.status).toEqual({ wx: { state: "ok" }, up: { state: "unavailable", message: "shell sources need a Mac" } })
  // GET only, JSON accepted, no trace headers to third parties.
  expect(ok.fetched[0].method).toBe("GET")
  expect(ok.fetched[0].url).toBe("https://api.open-meteo.com/v1/forecast?latitude=52.5&longitude=13.4&current=temperature_2m")
  expect(Object.keys(ok.fetched[0].headers)).toEqual(["accept"])
  // Every http source failed: the build fails, so the host keeps its last good IR.
  expect(results.find((r) => !r.r).e).toContain("fail.example.com/v1/forecast?latitude=52.5&longitude=13.4&current=temperature_2m failed")
}, 30_000)

test.skipIf(!hasJsc)("a widget with only Mac sources shows the unavailable view", async () => {
  const html = JSON.stringify(`<ow-widget title="Load"><ow-data name="up" source="shell" command="uptime"></ow-data><h2>{{up}}</h2></ow-widget>`)
  const [line] = await run(`omniwidget.build(${html}, "w", "small", function(e, r) { print(r) })`)
  const r = JSON.parse(line!)
  expect(JSON.stringify(r.widgets.small)).toContain("Unavailable on iPhone")
  expect(r.status.up.state).toBe("unavailable")
}, 30_000)
