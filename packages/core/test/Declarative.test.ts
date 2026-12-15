import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect"
import { FetchHttpClient } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
import { Declarative, HtmlDialect, Platform, Source } from "../src/index.ts"

let server: ReturnType<typeof Bun.serve>
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    routes: {
      "/wx": Response.json({ current: { temperature_2m: 21.4, wind: 3 } }),
      "/text": new Response("plain words"),
      "/slow": async () => {
        await Bun.sleep(3000)
        return new Response("late")
      },
      "/500": new Response("nope", { status: 500 })
    }
  })
})
afterAll(() => server.stop(true))
const url = (path: string) => new URL(path, server.url).href

const WIDGET = (base: string) => `<ow-widget title="Desk" refresh="60">
  <ow-data name="wx" source="http" url="${base}/wx" select="current" sample='{"temperature_2m": 18}'></ow-data>
  <ow-data name="up" source="shell" command="echo '{&quot;load&quot;: 1.5}'" sample='{"load": 0.5}'></ow-data>
  <ow-data name="events" source="mcp" server="calendar" tool="list_events" args='{"max": 3}' select="items"
           sample='[{"title": "Standup"}]'></ow-data>
  <h2>{{wx.temperature_2m | number:0}}°</h2>
  <p>load {{up.load}}</p>
  <ul><li data-each="events">{{title}}</li></ul>
</ow-widget>`

/** A platform whose process spawner records every command and never runs one. */
const spyPlatform = () => {
  const spawned: Array<string> = []
  const layer = Layer.mergeAll(
    FileSystem.layerNoop({}),
    Path.layer,
    FetchHttpClient.layer,
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner)(
      ChildProcessSpawner.make((command) => {
        spawned.push(JSON.stringify(command))
        return Effect.fail(PlatformError.systemError({ _tag: "Unknown", module: "spy", method: "spawn" }))
      })
    )
  )
  return { spawned, layer }
}

describe("define", () => {
  test("decodes specs from attributes with Schema", () => {
    const def = Declarative.define(WIDGET("https://example.com"))
    expect(def.errors).toEqual([])
    expect(def.title).toBe("Desk")
    expect(def.refresh).toBe(60)
    expect(def.specs).toEqual([
      { source: "http", name: "wx", url: "https://example.com/wx", select: "current", sample: { temperature_2m: 18 } },
      { source: "shell", name: "up", command: `echo '{"load": 1.5}'`, sample: { load: 0.5 } },
      { source: "mcp", name: "events", server: "calendar", tool: "list_events", args: { max: 3 }, select: "items", sample: [{ title: "Standup" }] }
    ])
    expect(def.warnings).toEqual([])
  })

  test("reports invalid specs and ignores them", () => {
    const def = Declarative.define(`
      <ow-data name="a" source="http" url="file:///etc/passwd"></ow-data>
      <ow-data name="b" source="ftp"></ow-data>
      <ow-data name="c" source="mcp" server="x" tool="y" args="{not json"></ow-data>
      <ow-data name="d d" source="shell" command="ls"></ow-data>
      <ow-data name="e" source="shell" command="ls" timeout="999"></ow-data>
      <ow-data name="f" source="shell" command="ls"></ow-data>
      <ow-data name="f" source="shell" command="pwd"></ow-data>`)
    expect(def.specs.map((s) => s.name)).toEqual(["f"])
    expect(def.errors).toHaveLength(6)
    expect(def.errors.at(-1)).toContain("used twice")
  })

  test("every prefix of a streaming document defines a subset of the final specs", () => {
    const html = WIDGET("https://example.com")
    const final = Declarative.define(html).specs
    let last = 0
    for (let n = 0; n <= html.length; n++) {
      const def = Declarative.define(html.slice(0, n))
      for (const spec of def.specs) expect(final).toContainEqual(spec)
      expect(def.specs.length).toBeGreaterThanOrEqual(last)
      last = def.specs.length
      // The preview renders at every prefix too.
      expect(() => Declarative.preview(html.slice(0, n))).not.toThrow()
    }
    expect(last).toBe(3)
  })

  test("specKey covers what runs, not names, selects or samples", () => {
    const [a] = Declarative.define(`<ow-data name="a" source="mcp" server="s" tool="t" args='{"x":1,"y":2}' select="p"></ow-data>`).specs
    const [b] = Declarative.define(`<ow-data name="b" source="mcp" server="s" tool="t" args='{"y":2,"x":1}' sample="1"></ow-data>`).specs
    const [c] = Declarative.define(`<ow-data name="a" source="mcp" server="s" tool="t" args='{"x":1,"y":3}'></ow-data>`).specs
    const key = (s: Declarative.DataSpec | undefined) => Declarative.specKey(s as Declarative.GatedSpec)
    expect(key(a)).toBe(key(b))
    expect(key(a)).not.toBe(key(c))
  })
})

describe("preview", () => {
  test("renders the template with the samples", () => {
    const widget = Declarative.preview(WIDGET("https://example.com"))
    expect(JSON.stringify(widget.root)).toContain(`"text":"18°"`)
    expect(JSON.stringify(widget.root)).toContain(`"title":"Standup"`)
    expect(JSON.stringify(widget.root)).toContain(`load 0.5`)
  })

  test("the dialect parser ignores <ow-data>", () => {
    expect(HtmlDialect.parse(`<ow-data name="a" source="http" url="https://x"></ow-data><p>hi</p>`).root)
      .toEqual({ _tag: "Text", text: "hi", style: "body" })
  })
})

describe("load and permissions", () => {
  test("unapproved shell and mcp sources never run (spy), http does, and the widget asks for approval", async () => {
    const spy = spyPlatform()
    const mcpCalls: Array<string> = []
    const source = Declarative.source({ id: "desk", html: WIDGET(server.url.origin) }, {
      isApproved: () => false,
      mcp: (call) => Effect.sync(() => mcpCalls.push(call.tool))
    })
    const data = await Effect.runPromise(source.load({}).pipe(Effect.provide(spy.layer)))
    expect(spy.spawned).toEqual([])
    expect(mcpCalls).toEqual([])
    expect(data.values).toEqual({ wx: { temperature_2m: 21.4, wind: 3 } })
    expect(data.status).toEqual({ wx: { state: "ok" }, up: { state: "needs-approval" }, events: { state: "needs-approval" } })
    expect(data.pending.map((s) => s.name)).toEqual(["up", "events"])

    const widget = Source.render(source, data, "medium")
    const json = JSON.stringify(widget.root)
    expect(json).toContain("Needs approval")
    expect(json).toContain(`shell: echo '{\\"load\\": 1.5}'`)
    expect(json).toContain(`MCP calendar → list_events({\\"max\\":3})`)
  })

  test("approval is per exact spec: approving one key runs only that one", async () => {
    const spy = spyPlatform()
    const mcpCalls: Array<unknown> = []
    const def = Declarative.define(WIDGET(server.url.origin))
    const approved = new Set([Declarative.specKey(def.specs[2] as Declarative.GatedSpec)])
    const source = Declarative.source({ id: "desk", html: WIDGET(server.url.origin) }, {
      isApproved: (spec) => approved.has(Declarative.specKey(spec)),
      mcp: (call) => Effect.sync(() => (mcpCalls.push(call), { items: [{ title: "Live standup" }] }))
    })
    const data = await Effect.runPromise(source.load({}).pipe(Effect.provide(spy.layer)))
    expect(spy.spawned).toEqual([])
    expect(mcpCalls).toHaveLength(1)
    expect(mcpCalls[0]).toMatchObject({ server: "calendar", tool: "list_events", args: { max: 3 } })
    expect(data.values.events).toEqual([{ title: "Live standup" }])
    expect(data.pending.map((s) => s.name)).toEqual(["up"])
  })

  test("approved sources all run, and the view applies the data", async () => {
    const source = Declarative.source({ id: "desk", html: WIDGET(server.url.origin) }, {
      isApproved: () => true,
      mcp: () => Effect.succeed({ items: [{ title: "A" }, { title: "B" }] })
    })
    const widget = await Effect.runPromise(Source.build(source, "large").pipe(Effect.provide(Platform.layer)))
    expect(widget.id).toBe("desk")
    expect(widget.title).toBe("Desk")
    expect(widget.refresh).toBe(60)
    const json = JSON.stringify(widget.root)
    expect(json).toContain(`"text":"21°"`)
    expect(json).toContain("load 1.5")
    expect(json).toContain(`{"title":"A"},{"title":"B"}`)
  })

  test("timeouts and errors leave that value empty; all failing fails the load", async () => {
    const html = `<ow-widget>
      <ow-data name="slow" source="http" url="${url("/slow")}" timeout="1"></ow-data>
      <ow-data name="bad" source="http" url="${url("/500")}"></ow-data>
      <ow-data name="txt" source="http" url="${url("/text")}"></ow-data>
      <p>[{{slow}}][{{bad}}][{{txt}}] {{$status.slow}}</p></ow-widget>`
    const source = Declarative.source({ id: "t", html }, Declarative.httpOnly)
    const data = await Effect.runPromise(source.load({}).pipe(Effect.provide(Platform.layer)))
    expect(data.status.slow?.state).toBe("error")
    expect(data.status.slow?.message).toContain("timed out")
    expect(data.status.bad?.state).toBe("error")
    expect(Source.render(source, data, "small").root).toEqual({ _tag: "Text", text: "[][][plain words] error", style: "body" })

    const failing = Declarative.source({ id: "t", html: `<ow-data name="bad" source="http" url="${url("/500")}"></ow-data>` }, Declarative.httpOnly)
    const exit = await Effect.runPromiseExit(failing.load({}).pipe(Effect.provide(Platform.layer)))
    expect(exit._tag).toBe("Failure")
  }, 10_000)

  test("a widget without data is static", () => {
    const source = Declarative.source({ id: "s", html: "<ow-widget title='Hi'><p>Hello</p></ow-widget>" }, Declarative.httpOnly)
    expect(source.refresh).toBeUndefined()
    expect(Source.render(source, source.sample!, "small").root).toEqual({ _tag: "Text", text: "Hello", style: "body" })
  })
})
