import { describe, expect, test } from "bun:test"
import { HtmlDialect, Template } from "../src/index.ts"

const r = (html: string, data: unknown, options: Template.Options = {}) =>
  Template.renderTemplate(html, data, { timeZone: "UTC", ...options })

describe("interpolation", () => {
  test("paths, nested values, array indices", () => {
    expect(r("<p>{{a.b}} {{list.1}} {{ a.n }}</p>", { a: { b: "x", n: 3 }, list: ["p", "q"] })).toBe("<p>x q 3</p>")
  })

  test("escapes text and attributes; never emits raw HTML", () => {
    const evil = `<img src=x onerror="alert(1)">&"'`
    const out = r(`<p title="{{v}}">{{v}}</p>`, { v: evil })
    expect(out).not.toContain("<img")
    expect(out).toContain("&lt;img")
    expect(out).toContain('title="&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&quot;')
    // Parsing the result gives the literal text back, not elements.
    expect(HtmlDialect.parse(out).root).toEqual({ _tag: "Text", text: evil, style: "body" })
  })

  test("data that looks like a template is not evaluated again", () => {
    expect(r("<p>{{a}}</p>", { a: "{{b}}", b: "secret" })).toBe("<p>{{b}}</p>")
  })

  test("missing paths render empty and never throw", () => {
    expect(r("<p>[{{nope.deep.path}}]</p><p>{{a.b.c}}</p>", { a: 1 })).toBe("<p>[]</p><p></p>")
    expect(r("<p>{{x}}</p>", undefined)).toBe("<p></p>")
    expect(r("<p>{{obj}}</p>", { obj: { a: 1 } })).toBe("<p></p>")
  })

  test("an unfinished expression at the end (streaming) renders as nothing", () => {
    expect(r("<p>Temp {{wx.tem", { wx: { temp: 1 } })).toBe("<p>Temp </p>")
    expect(r("<p>Temp {{wx.temp}", { wx: { temp: 1 } })).toBe("<p>Temp </p>")
  })

  test("never interpolates scripts, styles, data-run or handlers", () => {
    const out = r(
      `<script>var x = "{{v}}"</script><button data-run="echo {{v}}" onclick="{{v}}" style="color:{{v}}" data-prompt="Ask {{v}}">Go</button>`,
      { v: "pwn" }
    )
    expect(out).toContain(`var x = "{{v}}"`)
    expect(out).not.toContain("data-run")
    expect(out).not.toContain("onclick")
    expect(out).not.toContain("style=")
    expect(out).toContain(`data-prompt="Ask pwn"`)
  })

  test("URL attributes take a whole http(s) value from data, never a splice", () => {
    const data = { url: "https://ok.example/a?b=1&c=2", bad: "javascript:alert(1)", secret: "s3cret" }
    expect(r(`<a href="{{url}}">x</a>`, data)).toBe(`<a href="https://ok.example/a?b=1&amp;c=2">x</a>`)
    expect(r(`<a href="{{bad}}">x</a>`, data)).toBe("<a>x</a>")
    expect(r(`<img src="https://evil.example/?q={{secret}}">`, data)).toBe("<img>")
    expect(r(`<li data-href="{{ url }}">x</li>`, data)).toContain(`data-href="https://ok.example/a?b=1&amp;c=2"`)
    expect(r(`<a href="https://static.example">x</a>`, data)).toBe(`<a href="https://static.example">x</a>`)
  })
})

describe("data-each and data-if", () => {
  const data = {
    events: [{ title: "Standup", url: "https://a.example" }, { title: "Review" }, { title: "1:1" }],
    tags: ["a", "b"],
    empty: [],
    title: "outer"
  }

  test("repeats per item, looks in the item first, then outwards", () => {
    expect(r(`<ul><li data-each="events">{{title}}</li></ul>`, data)).toBe("<ul><li>Standup</li><li>Review</li><li>1:1</li></ul>")
    expect(r(`<p data-each="tags">{{this}}{{@index}} {{title}}</p>`, data)).toBe("<p>a0 outer</p><p>b1 outer</p>")
  })

  test("data-limit caps the repetitions; missing or non-arrays repeat zero times", () => {
    expect(r(`<li data-each="events" data-limit="2">{{title}}</li>`, data)).toBe("<li>Standup</li><li>Review</li>")
    expect(r(`<li data-each="nothing">x</li><li data-each="title">y</li><li data-each="empty">z</li>`, data)).toBe("")
  })

  test("nested each", () => {
    const html = `<div data-each="groups"><h3>{{name}}</h3><p data-each="items">{{name}}:{{this}}</p></div>`
    expect(r(html, { groups: [{ name: "g", items: [1, 2] }] })).toBe("<div><h3>g</h3><p>g:1</p><p>g:2</p></div>")
  })

  test("data-if and negation", () => {
    const html = `<p data-if="events">has</p><p data-if="!events">none</p><p data-if="empty">e</p><p data-if="!missing">m</p>`
    expect(r(html, data)).toBe("<p>has</p><p>m</p>")
    expect(r(`<li data-each="events"><small data-if="url">link</small>{{title}}</li>`, data)).toBe(
      "<li><small>link</small>Standup</li><li>Review</li><li>1:1</li>"
    )
  })

  test("a rendered list parses to a List node with actions", () => {
    const html = `<ul><li data-each="events" data-href="{{url}}">{{title}}<small>{{title | upper}}</small></li></ul>`
    const widget = HtmlDialect.parse(r(html, data))
    expect(widget.root).toEqual({
      _tag: "List",
      items: [
        { title: "Standup", subtitle: "STANDUP", action: { _tag: "OpenUrl", url: "https://a.example" } },
        { title: "Review", subtitle: "REVIEW" },
        { title: "1:1", subtitle: "1:1" }
      ]
    })
  })

  test("removes <ow-data> elements", () => {
    expect(r(`<ow-widget><ow-data name="a" source="http" url="https://x"></ow-data><p>{{a}}</p></ow-widget>`, { a: 1 }))
      .toBe("<ow-widget><p>1</p></ow-widget>")
  })
})

describe("formatters", () => {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0)
  const f = (expr: string, v: unknown) => r(`<p>{{v | ${expr}}}</p>`, { v }, { now }).replace(/^<p>|<\/p>$/g, "")

  test("time, date, datetime from ISO strings, ms and seconds", () => {
    expect(f("time", "2026-12-15T09:30:00Z")).toBe("9:30 AM")
    expect(f("time", Date.UTC(2026, 11, 15, 14, 5))).toBe("2:05 PM")
    expect(f("time", Date.UTC(2026, 11, 15, 14, 5) / 1000)).toBe("2:05 PM")
    expect(f("date", "2026-12-15T09:30:00Z")).toBe("Dec 15")
    expect(f("datetime", "2026-12-15T09:30:00Z")).toBe("Dec 15 at 9:30 AM")
    expect(r("<p>{{v | time}}</p>", { v: "2026-12-15T09:30:00Z" }, { timeZone: "Europe/Berlin" })).toBe("<p>10:30 AM</p>")
    expect(f("time", "not a date")).toBe("")
  })

  test("relative", () => {
    expect(f("relative", now + 5 * 60_000)).toBe("in 5 min.")
    expect(f("relative", now - 3 * 3600_000)).toBe("3 hr. ago")
    expect(f("relative", now + 10_000)).toBe("now")
    expect(f("relative", now + 86400_000)).toBe("tomorrow")
  })

  test("number, percent", () => {
    expect(f("number", 1234.567)).toBe("1,234.57")
    expect(f("number:0", 1234.567)).toBe("1,235")
    expect(f("number:1", "3")).toBe("3.0")
    expect(f("percent", 0.4234)).toBe("42%")
    expect(f("percent:1", 0.4234)).toBe("42.3%")
    expect(f("number", "abc")).toBe("")
  })

  test("upper, lower, length, truncate, default, chains", () => {
    expect(f("upper", "abc")).toBe("ABC")
    expect(f("lower", "ABC")).toBe("abc")
    expect(f("length", [1, 2, 3])).toBe("3")
    expect(f("truncate:5", "abcdefgh")).toBe("abcd…")
    expect(f(`default:"n/a"`, undefined)).toBe("n/a")
    expect(f("default:'a | b'", "")).toBe("a | b")
    expect(f("default:none", 0)).toBe("0")
    expect(f("default:none | upper", undefined)).toBe("NONE")
  })

  test("unknown formatters pass the value through, and check() flags them", () => {
    expect(f("shout", "x")).toBe("x")
    expect(Template.check("<p>{{wx.t | shout}}</p>", ["wx"]).join()).toContain(`Unknown formatter "shout"`)
  })
})

describe("check", () => {
  test("flags undefined names, unsafe attributes and spliced URLs", () => {
    const w = Template.check(
      `<p>{{nope.x}}</p><li data-each="items">{{title}}</li><button data-run="rm {{a}}">x</button><img src="https://x/{{a}}">`,
      ["a"]
    ).join("\n")
    expect(w).toContain(`"nope"`)
    expect(w).toContain(`data-each="items"`)
    expect(w).toContain("data-run")
    expect(w).toContain("splices data into a URL")
    expect(w).not.toContain(`"title"`)
  })
})

describe("relevance from data", () => {
  test("<ow-widget relevance> takes a template value; non-numbers drop it", () => {
    const html = `<ow-widget title="PRs" relevance="{{score}}"><p>{{n}}</p></ow-widget>`
    expect(HtmlDialect.parse(r(html, { score: 0.8, n: 3 })).relevance).toBe(0.8)
    expect(HtmlDialect.parse(r(html, { score: 4 })).relevance).toBe(1)
    expect(HtmlDialect.parse(r(html, {})).relevance).toBeUndefined()
  })
})
