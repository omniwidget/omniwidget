/**
 * Widget-local state on the web: hidden radios + CSS, no scripts. The markup
 * checks run everywhere; clicking through pages and tabs runs in headless
 * Chrome (skipped without it).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { HtmlDialect } from "@omniwidget/core"
import { type Browser, hasChrome, launch } from "../../mcp/test/cdp.ts"
import { CSS, render } from "../src/index.ts"

const SOURCE = `<ow-widget title="t" size="large">
  <ow-state name="page" value="0"></ow-state>
  <ow-state name="tab" options="day,week" value="day"></ow-state>
  <ow-state name="more" value="false"></ow-state>
  <div data-direction="horizontal"><button data-set="page-1">prev</button><button data-set="page+1">next</button></div>
  <ul data-page="page" data-page-size="2"><li>a</li><li>b</li><li>c</li><li>d</li><li>e</li></ul>
  <div data-direction="horizontal"><button data-set="tab=day">Day</button><button data-set="tab=week">Week</button></div>
  <p data-show-if="tab == 'day'">Day view</p>
  <p data-show-if="tab == 'week'">Week view</p>
  <button data-set="!more">More</button>
  <small data-show-if="more">Details</small>
</ow-widget>`

test("renders radios, conditions and labels; no script", () => {
  const html = render(HtmlDialect.parse(SOURCE), { uid: "w" })
  expect(html).not.toContain("<script")
  // page: 0..2 (5 items, 2 per page), tab: 2 options, more: false/true
  expect(html.match(/type="radio"/g)?.length).toBe(3 + 2 + 2)
  expect(html).toContain(`id="w-page-0" checked`)
  expect(html).toContain(`<label class="ow-button" data-ow-if="w-page-0" for="w-page-1">next</label>`)
  // prev on the first page changes nothing: drawn disabled
  expect(html).toContain(`<span class="ow-button" data-ow-if="w-page-0" aria-disabled="true" data-ow-disabled>prev</span>`)
})

test("initial values come from options", () => {
  const html = render(HtmlDialect.parse(SOURCE), { uid: "w", state: { page: 2, tab: "week" } })
  expect(html).toContain(`id="w-page-2" checked`)
  expect(html).toContain(`id="w-tab-1" checked`)
})

test("each render gets its own ids", () => {
  const w = HtmlDialect.parse(SOURCE)
  const ids = (html: string) => /id="(ow-s\d+)-page-0"/.exec(html)?.[1]
  expect(ids(render(w))).not.toBe(ids(render(w)))
})

describe.skipIf(!hasChrome)("state in Chrome", () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await launch()
  }, 30_000)
  afterAll(async () => {
    await browser?.close()
  })

  const visible = (selector: string) =>
    browser.evaluate<Array<string>>(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.getClientRects().length > 0).map((e) => e.textContent.trim())`
    )
  const click = (text: string) =>
    browser.evaluate(
      `[...document.querySelectorAll("label.ow-button")].find((e) => e.getClientRects().length > 0 && e.textContent.trim() === ${JSON.stringify(text)}).click()`
    )

  test("buttons page the list, switch tabs and toggle sections", async () => {
    await browser.goto(`data:text/html;base64,${Buffer.from(`<!doctype html><style>${CSS}</style>${render(HtmlDialect.parse(SOURCE))}`).toString("base64")}`)
    const items = () => visible(".ow-item-title")
    const texts = () => visible(".ow-text")
    expect(await items()).toEqual(["a", "b"])
    expect(await texts()).toEqual(["Day view"])
    expect(await visible("[data-ow-disabled]")).toEqual(["prev"])
    await click("next")
    expect(await items()).toEqual(["c", "d"])
    await click("next")
    expect(await items()).toEqual(["e"])
    expect(await visible("[data-ow-disabled]")).toEqual(["next"])
    await click("prev")
    expect(await items()).toEqual(["c", "d"])
    await click("Week")
    expect(await texts()).toEqual(["Week view"])
    await click("More")
    expect(await texts()).toEqual(["Week view", "Details"])
    await click("More")
    expect(await texts()).toEqual(["Week view"])
  })
})
