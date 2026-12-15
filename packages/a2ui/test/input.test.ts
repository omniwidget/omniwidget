import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Adapters, State } from "@omniwidget/core"
import { A2uiInput, read, safeMediaUrl, stripMarkdown } from "../src/index.ts"
import { decoded, example, fixture, json, tags, texts } from "./helpers.ts"

const V = "1.0"
const surface = (components: ReadonlyArray<unknown>, dataModel?: unknown) => [
  { version: V, createSurface: { surfaceId: "s", catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json" } },
  { version: V, updateComponents: { surfaceId: "s", components } },
  ...(dataModel === undefined ? [] : [{ version: V, updateDataModel: { surfaceId: "s", value: dataModel } }])
]

describe("official examples (v1.0)", () => {
  test("contact form (JSONL): texts and the submit button survive, inputs are dropped with warnings", async () => {
    const text = await fixture("v1_0-contact-form.jsonl").text()
    const beforeDelete = text.split("\n").filter((l) => !l.includes("deleteSurface")).join("\n")
    const { widget, warnings } = decoded(beforeDelete)
    expect(widget.id).toBe("contact_form_1")
    expect(widget.title).toBe("Contact Us")
    expect(texts(widget.root)).toEqual([
      "✉",
      "Contact Us",
      "First Name",
      "Last Name",
      "Email Address",
      "Phone Number",
      "Preferred Contact Method",
      "Send Message"
    ])
    const submit = widget.root._tag === "Stack" ? widget.root.children.at(-1) : undefined
    expect(submit).toEqual({
      _tag: "Button",
      label: "Send Message",
      action: {
        _tag: "Prompt",
        text: "submitContactForm {\"formId\":\"contact_form_1\",\"clientTime\":\"Mon Feb 2, 2026 3:17 PM\",\"isNewsletterSubscribed\":true}"
      }
    })
    expect(warnings).toEqual([
      "Dropped input TextField \"first_name_field\": the IR has no input nodes",
      "Dropped input TextField \"last_name_field\": the IR has no input nodes",
      "Dropped input TextField \"email_field\": the IR has no input nodes",
      "Dropped input TextField \"phone_field\": the IR has no input nodes",
      "Dropped input ChoicePicker \"pref_picker\": the IR has no input nodes",
      "Dropped input CheckBox \"newsletter_checkbox\": the IR has no input nodes"
    ])
  })

  test("contact form: the full stream ends with deleteSurface, so there is nothing to show", async () => {
    const r = read(await fixture("v1_0-contact-form.jsonl").text())
    expect(r).toBeInstanceOf(Adapters.AdapterError)
    expect((r as Adapters.AdapterError).message).toBe("Every surface in the stream was deleted")
  })

  test("child list template: one row per data-model item, relative paths resolved", async () => {
    const { widget, warnings } = decoded(await example("v1_0-child-list-template.json"))
    expect(warnings).toEqual([])
    expect(widget.title).toBe("Dynamic Item List")
    expect(texts(widget.root)).toEqual([
      "Dynamic Item List",
      "Apple", "- Qty:", "10",
      "Banana", "- Qty:", "5",
      "Cherry", "- Qty:", "20"
    ])
    // Rows of three texts aren't simple list rows: the List stays a Stack of rows.
    expect(tags(widget.root)).not.toContain("List")
  })

  test("recipe card: Tabs become a state variable, SetState buttons and `when` stacks", async () => {
    const { widget, warnings } = decoded(await example("v1_0-recipe-card.json"))
    expect(warnings).toEqual([])
    expect(widget.state).toEqual([{ name: "tab_tabs_container", type: "number", default: 0, min: 0, max: 2 }])
    const root = json(widget).root as any
    expect(root.children[0].children.map((b: any) => [b.label, b.action])).toEqual([
      ["Overview", { _tag: "SetState", name: "tab_tabs_container", op: "set", value: 0 }],
      ["Ingredients", { _tag: "SetState", name: "tab_tabs_container", op: "set", value: 1 }],
      ["Instructions", { _tag: "SetState", name: "tab_tabs_container", op: "set", value: 2 }]
    ])
    expect(root.children.slice(1).map((s: any) => s.when)).toEqual([0, 1, 2].map((equals) => ({ name: "tab_tabs_container", equals })))
    const all = texts(widget.root)
    expect(all).toContain("Mediterranean Quinoa Bowl")
    expect(all).toContain("(1,247 reviews)") // formatString + formatNumber + pluralize
    expect(all).toContain("1 cup quinoa")
    expect(all).toContain("4. Mix with diced vegetables.")
    // A static surface shows the first tab only.
    const first = texts(State.resolve(widget).root)
    expect(first).toContain("Mediterranean Quinoa Bowl")
    expect(first).not.toContain("1 cup quinoa")
    expect(first).not.toContain("Overview")
    expect(texts(State.resolve(widget, { tab_tabs_container: 1 }).root)).toEqual([
      "1 cup quinoa",
      "2 cups water",
      "1 cucumber, diced",
      "1 cup cherry tomatoes, halved"
    ])
  })

  test("incremental: later messages append data and replace components", async () => {
    const { widget, warnings } = decoded(await example("v1_0-scaffold-incremental.json"))
    expect(warnings).toEqual([])
    expect(texts(widget.root)).toEqual([
      "The Golden Fork", "Fine Dining & Spirits", "123 Gastronomy Lane", "Book now",
      "Ocean's Bounty", "Fresh Daily Seafood", "456 Shoreline Dr", "Book now",
      "Pizzeria Roma", "Authentic Wood-Fired Pizza", "789 Napoli Way", "Book now",
      "Spice Route", "Exotic Flavors from the East", "101 Silk Road St", "Book now"
    ])
    const prompts: Array<string> = []
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) n.forEach(walk)
      else if (n !== null && typeof n === "object") {
        const o = n as Record<string, unknown>
        if (o._tag === "Prompt" && typeof o.text === "string") prompts.push(o.text)
        Object.values(o).forEach(walk)
      }
    }
    walk(json(widget).root)
    expect(prompts.map((p) => p.match(/^book_now \{"restaurantName":"[^"]*"/)?.[0])).toEqual([
      `book_now {"restaurantName":"The Golden Fork"`,
      `book_now {"restaurantName":"Ocean's Bounty"`,
      `book_now {"restaurantName":"Pizzeria Roma"`,
      `book_now {"restaurantName":"Spice Route"`
    ])
  })

  test("modal: the trigger toggles a boolean, the content is a `when` stack", async () => {
    const { widget } = decoded(await example("v1_0-modal.json"))
    expect(widget.state).toEqual([{ name: "modal_modal_comp", type: "boolean", default: false }])
    expect(json(widget).root).toEqual({
      _tag: "Stack",
      direction: "vertical",
      children: [
        { _tag: "Text", text: "Modal Component Sample", style: "title" },
        { _tag: "Button", label: "Open Modal", action: { _tag: "SetState", name: "modal_modal_comp", op: "toggle" } },
        {
          _tag: "Stack",
          direction: "vertical",
          when: { name: "modal_modal_comp", equals: true },
          children: [{ _tag: "Text", text: "This is the content inside the modal.", style: "body" }]
        }
      ]
    })
  })

  test("flight status: formatDate (UTC by default), Markdown headings, layout", async () => {
    const { widget, warnings } = decoded(await example("v1_0-flight-status.json"))
    expect(warnings).toEqual([])
    expect(texts(widget.root)).toEqual([
      "➤", "OS 87", "Mon, Dec 15",
      "Vienna", "→", "New York",
      "Departs", "10:15 AM", "Status", "On Time", "Arrives", "2:30 PM"
    ])
    const root = json(widget).root as any
    expect(root.children[0]).toMatchObject({ direction: "horizontal", justify: "between", align: "center" })
    expect(root.children[1].children[0]).toEqual({ _tag: "Text", text: "Vienna", style: "title" })
    expect(root.children[2].children.map((c: any) => c.align)).toEqual(["start", "center", "end"])
    const vienna = decoded(await example("v1_0-flight-status.json"), { timeZone: "Europe/Vienna" })
    expect(texts(vienna.widget.root)).toContain("11:15 AM")
  })
})

describe("older protocol versions", () => {
  test("v0.8 track list: surfaceUpdate, dataModelUpdate (valueMap), beginRendering, usageHint", async () => {
    const { widget, warnings } = decoded(await fixture("v0_8-track-list.json").json())
    expect(warnings).toEqual([])
    expect(widget.title).toBe("Focus Flow")
    expect(texts(widget.root)).toEqual([
      "→", "Focus Flow",
      "1", "Weightless", "Marconi Union", "8:09",
      "2", "Clair de Lune", "Debussy", "5:12",
      "3", "Ambient Light", "Brian Eno", "6:45"
    ])
    expect(tags(widget.root).filter((t) => t === "Image")).toHaveLength(3)
  })

  test("v0.9 contact form: `path` bindings and h2 variants", async () => {
    const text = await fixture("v0_9-contact-form.jsonl").text()
    const { widget } = decoded(text.split("\n").filter((l) => !l.includes("deleteSurface")).join("\n"))
    expect(texts(widget.root).slice(0, 2)).toEqual(["✉", "Contact Us"])
    expect(texts(widget.root).at(-1)).toBe("Send Message")
  })

  test("v0.8 templates over a map, literal defaults and list actions", () => {
    const { widget } = decoded([
      {
        surfaceUpdate: {
          surfaceId: "old",
          components: [
            { id: "main", component: { Column: { children: { explicitList: ["title", "list"] } } } },
            { id: "title", component: { Text: { text: { path: "/title", literalString: "Untitled" }, usageHint: "h1" } } },
            { id: "list", component: { List: { children: { template: { componentId: "row", dataBinding: "/people" } } } } },
            { id: "row", component: { Text: { text: { path: "name" } } } }
          ]
        }
      },
      {
        dataModelUpdate: {
          surfaceId: "old",
          contents: [{ key: "people", valueMap: [{ key: "a", valueMap: [{ key: "name", valueString: "Ada" }] }, { key: "b", valueMap: [{ key: "name", valueString: "Bob" }] }] }]
        }
      },
      { beginRendering: { surfaceId: "old", root: "main" } }
    ])
    expect(json(widget).root).toEqual({
      _tag: "Stack",
      direction: "vertical",
      children: [
        { _tag: "Text", text: "Untitled", style: "title" },
        { _tag: "List", items: [{ title: "Ada" }, { title: "Bob" }] }
      ]
    })
  })
})

describe("mapping", () => {
  test("List of simple rows → IR List; rows with an image get it as their icon", () => {
    const { widget } = decoded(surface([
      { id: "root", component: "List", children: { componentId: "row", path: "/items" } },
      { id: "row", component: "Row", children: ["pic", "info"] },
      { id: "pic", component: "Image", url: { "@path": "img" } },
      { id: "info", component: "Column", children: ["name", "note"] },
      { id: "name", component: "Text", text: { "@path": "name" } },
      { id: "note", component: "Text", text: { "@call": "formatString", args: { value: "#${@index(offset: 1)} of ${/count}" } }, variant: "caption" }
    ], { count: 2, items: [{ name: "One", img: "https://x/1.png" }, { name: "Two", img: "https://x/2.png" }] }))
    expect(json(widget).root).toEqual({
      _tag: "List",
      items: [
        { title: "One", subtitle: "#1 of 2", icon: "https://x/1.png" },
        { title: "Two", subtitle: "#2 of 2", icon: "https://x/2.png" }
      ]
    })
  })

  test("buttons: event → Prompt (userMessage wins), openUrl → OpenUrl, other functions dropped; prompt option", () => {
    const components = [
      { id: "root", component: "Row", children: ["a", "b", "c", "d"], justify: "spaceEvenly", align: "stretch" },
      { id: "a", component: "Button", child: "a_label", action: { event: { name: "approve", userMessage: { "@call": "formatString", args: { value: "Approve ${/id}" } } } } },
      { id: "a_label", component: "Text", text: "**Approve**" },
      { id: "b", component: "Button", child: "b_label", action: { functionCall: { "@call": "openUrl", args: { url: { "@path": "/link" } } } } },
      { id: "b_label", component: "Row", children: ["b_icon", "b_text"] },
      { id: "b_icon", component: "Icon", name: "share" },
      { id: "b_text", component: "Text", text: "Open" },
      { id: "c", component: "Button", child: "c_label", action: { functionCall: { "@call": "copyToClipboard", args: {} } } },
      { id: "c_label", component: "Text", text: "Copy" },
      { id: "d", component: "Button", child: "d_label", action: { event: { name: "reject", context: { id: { "@path": "/id" } } } } },
      { id: "d_label", component: "Text", text: "Reject" }
    ]
    const { widget, warnings } = decoded(surface(components, { id: 42, link: "https://example.com" }))
    expect(json(widget).root).toEqual({
      _tag: "Stack",
      direction: "horizontal",
      justify: "between",
      children: [
        { _tag: "Button", label: "Approve", action: { _tag: "Prompt", text: "Approve 42" } },
        { _tag: "Button", label: "⇪ Open", action: { _tag: "OpenUrl", url: "https://example.com" } },
        { _tag: "Button", label: "Reject", action: { _tag: "Prompt", text: "reject {\"id\":42}" } }
      ]
    })
    expect(warnings).toEqual(["Dropped button \"c\": its function copyToClipboard runs on the renderer, which the IR can't express"])
    const custom = decoded(surface(components, { id: 42 }), { prompt: (e) => `${e.label}: ${e.name}` })
    expect(texts(custom.widget.root)).toEqual(["Approve", "Reject"])
    expect(JSON.stringify(json(custom.widget))).toContain("\"text\":\"Reject: reject\"")
  })

  test("unknown components, inputs, media and unsafe image URLs are dropped with warnings", () => {
    const { widget, warnings } = decoded(surface([
      { id: "root", component: "Column", children: ["t", "chart", "slider", "video", "img", "icon", "svg", "div", "missing"] },
      { id: "t", component: "Text", text: "Hello" },
      { id: "chart", component: "PieChart", values: [1, 2] },
      { id: "slider", component: "Slider", value: { "@path": "/v" }, max: 10 },
      { id: "video", component: "Video", url: "https://x/v.mp4" },
      { id: "img", component: "Image", url: "javascript:alert(1)" },
      { id: "icon", component: "Icon", name: "accountCircle" },
      { id: "svg", component: "Icon", name: { svgPath: "M0 0" } },
      { id: "div", component: "Divider" }
    ]))
    expect(json(widget).root).toEqual({ _tag: "Text", text: "Hello", style: "body" })
    expect(warnings).toEqual([
      "Dropped unknown component PieChart \"chart\"",
      "Dropped input Slider \"slider\": the IR has no input nodes",
      "Dropped Video \"video\": the IR has no media players",
      "Dropped image \"img\": its URL scheme is not allowed",
      "Dropped icon \"icon\" (accountCircle): it has no text glyph",
      "Dropped icon \"svg\" (custom SVG path): it has no text glyph",
      "Component \"missing\" (a child of \"root\") is not defined"
    ])
  })

  test("data model: updates at paths, deletes with null, inline createSurface data, cycles cut", () => {
    const { widget, warnings } = decoded([
      {
        version: V,
        createSurface: {
          surfaceId: "s",
          dataModel: { user: { first: "Ada", last: "Lovelace", temp: "x" }, tags: ["a"] },
          components: [
            { id: "root", component: "Column", children: ["name", "tags", "loop"] },
            { id: "name", component: "Text", text: { "@call": "formatString", args: { value: "# ${/user/first} ${/user/last}${/user/temp}" } } },
            { id: "tags", component: "Row", children: { componentId: "tag", path: "/tags" } },
            { id: "tag", component: "Text", text: { "@path": "" }, variant: "caption" },
            { id: "loop", component: "Card", child: "loop" }
          ]
        }
      },
      { version: V, updateDataModel: { surfaceId: "s", path: "/user/first", value: "Grace" } },
      { version: V, updateDataModel: { surfaceId: "s", path: "/user/temp", value: null } },
      { version: V, updateDataModel: { surfaceId: "s", path: "/tags/-", value: "b" } },
      { version: V, updateDataModel: { surfaceId: "s", path: "/tags/0", value: "A" } }
    ])
    expect(texts(widget.root)).toEqual(["Grace Lovelace", "A", "b"])
    expect(widget.title).toBe("Grace Lovelace")
    expect(warnings).toEqual(["Component \"loop\" contains itself; the cycle is cut"])
  })

  test("formatting functions", () => {
    const { widget } = decoded(surface([
      { id: "root", component: "Column", children: ["n", "c", "d", "p0", "p1", "esc", "lit"] },
      { id: "n", component: "Text", text: { "@call": "formatNumber", args: { value: { "@path": "/n" }, decimals: 1 } } },
      { id: "c", component: "Text", text: { "@call": "formatCurrency", args: { value: { "@path": "/n" }, currency: "EUR" } } },
      { id: "d", component: "Text", text: { "@call": "formatDate", args: { value: "2026-01-16T14:30:05Z", format: "EEEE, d MMMM yyyy 'at' HH:mm:ss" } } },
      { id: "p0", component: "Text", text: { "@call": "pluralize", args: { value: 0, zero: "none", one: "one", other: "many" } } },
      { id: "p1", component: "Text", text: { "@call": "pluralize", args: { value: 1, one: "one item", other: "items" } } },
      { id: "esc", component: "Text", text: { "@call": "formatString", args: { value: "\\${not} ${formatCurrency(value: ${/n}, currency: 'USD', decimals: 0)}" } } },
      { id: "lit", component: "Text", text: { path: "/n" } }
    ], { n: 12345.678 }))
    expect(texts(widget.root)).toEqual([
      "12,345.7",
      "€12,345.68",
      "Friday, 16 January 2026 at 14:30:05",
      "none",
      "one item",
      "${not} $12,346",
      "{\"path\":\"/n\"}" // in 1.0 a plain `path` object is a literal, not a binding
    ])
  })

  test("Markdown is reduced to plain text", () => {
    expect(stripMarkdown("**Bold** and *it* and _em_ with snake_case, `code`, [link](https://x) and \\*stars\\*"))
      .toBe("Bold and it and em with snake_case, code, link and *stars*")
  })

  test("media URLs follow the basic catalog's rules", () => {
    expect(safeMediaUrl(" https://x.org/a.png ")).toBe("https://x.org/a.png")
    expect(safeMediaUrl("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA")
    expect(safeMediaUrl("/img/a.png")).toBe("/img/a.png")
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "https:host", "//evil.com/a.png", "\\\\evil", "ht\ttps://x", "blob:x", ""]) {
      expect(safeMediaUrl(bad)).toBeUndefined()
    }
  })
})

describe("sources and surfaces", () => {
  const two = [
    { version: V, createSurface: { surfaceId: "empty" } },
    ...surface([{ id: "root", component: "Text", text: "First" }]),
    { version: V, createSurface: { surfaceId: "b", components: [{ id: "root", component: "Text", text: "Second" }] } }
  ]

  test("the first surface with a root is shown; surfaceId picks another", () => {
    expect(texts(decoded(two).widget.root)).toEqual(["First"])
    const b = decoded(two, { surfaceId: "b", id: "my-widget", title: "Mine", size: "small" }).widget
    expect([b.id, b.title, b.size, texts(b.root)]).toEqual(["my-widget", "Mine", "small", ["Second"]])
    expect(read(two, { surfaceId: "nope" })).toBeInstanceOf(Adapters.AdapterError)
    expect(read(two, { surfaceId: "empty" })).toBeInstanceOf(Adapters.AdapterError)
  })

  test("accepts an array, a { messages } wrapper, one message, JSON text and JSONL text", () => {
    const one = { version: V, createSurface: { surfaceId: "x", components: [{ id: "root", component: "Text", text: "Hi" }] } }
    for (const source of [[one], { messages: [one] }, one, JSON.stringify([one]), JSON.stringify(one), `${JSON.stringify(one)}\n`]) {
      expect(texts(decoded(source).widget.root)).toEqual(["Hi"])
    }
  })

  test("bad input fails; malformed messages are skipped with warnings", async () => {
    expect(read("{\"version\": \"1.0\", \"createSur")).toBeInstanceOf(Adapters.AdapterError)
    expect(read("")).toBeInstanceOf(Adapters.AdapterError)
    expect(read([])).toBeInstanceOf(Adapters.AdapterError)
    const r = decoded([...surface([{ id: "root", component: "Text", text: "ok" }, { component: "Text" }]), 42, { hello: 1 }, { version: V, updateComponents: { surfaceId: 1 } }])
    expect(r.warnings).toEqual([
      "Skipped a malformed component in surface \"s\"",
      "Message 3: not an object",
      "Message 4: not an A2UI message",
      "Message 5: malformed updateComponents"
    ])
    const w = await Effect.runPromise(A2uiInput.decode(JSON.stringify(two)))
    expect(texts(w.root)).toEqual(["First"])
    const bad = await Effect.runPromise(Effect.result(A2uiInput.decode("nope")))
    expect(bad._tag).toBe("Failure")
  })
})

describe("streaming", () => {
  test("every prefix of a JSONL stream decodes (partial) to a valid widget without warnings, and ends complete", async () => {
    const text = (await fixture("v1_0-contact-form.jsonl").text()).split("\n").filter((l) => !l.includes("deleteSurface")).join("\n")
    let seen = 0
    for (let i = 0; i <= text.length; i += 5) {
      const r = decoded(text.slice(0, i), { partial: true })
      expect(r.warnings).toEqual([])
      seen = Math.max(seen, texts(r.widget.root).length)
    }
    expect(texts(decoded(text, { partial: true }).widget.root)).toEqual(texts(decoded(text).widget.root))
    expect(seen).toBeGreaterThan(5)
  })

  test("every prefix of a pretty-printed message array decodes (partial)", async () => {
    const text = JSON.stringify(await example("v1_0-recipe-card.json"), null, 2)
    for (let i = 0; i <= text.length; i += 23) {
      decoded(text.slice(0, i), { partial: true })
    }
    expect(decoded(text, { partial: true }).widget.state?.length).toBe(1)
  })
})
