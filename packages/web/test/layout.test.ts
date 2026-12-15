/**
 * Layout checks for the web renderer in headless Chrome (skipped without it):
 * measures rendered boxes for the row cases that have regressed before.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { HtmlDialect } from "@omniwidget/core"
import { type Browser, hasChrome, launch } from "../../mcp/test/cdp.ts"
import { CSS, render } from "../src/index.ts"

const widget = (body: string, size = "medium") =>
  render(HtmlDialect.parse(`<ow-widget title="t" size="${size}">${body}</ow-widget>`, "t"))

type Box = { top: number; bottom: number; left: number; right: number; height: number; width: number }

describe.skipIf(!hasChrome)("web layout in Chrome", () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await launch()
  }, 30_000)
  afterAll(async () => {
    await browser?.close()
  })

  /** Loads the widgets and returns the boxes of every element matching each selector. */
  const measure = async (html: string, selectors: ReadonlyArray<string>) => {
    await browser.goto(`data:text/html;base64,${Buffer.from(`<!doctype html><style>${CSS}</style>${html}`).toString("base64")}`)
    return browser.evaluate<Record<string, Array<Box>>>(`(() => {
      const out = {}
      for (const s of ${JSON.stringify(selectors)}) out[s] = [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect().toJSON())
      return out
    })()`)
  }

  test("badges, buttons and rings in a row keep their natural height and sit at the top", async () => {
    const boxes = await measure(
      widget(`<div data-direction="horizontal"><h2>Deploys</h2><mark>OK</mark><button data-prompt="x">Rerun</button><meter value="0.4" data-variant="ring"></meter></div>`),
      [".ow-widget", ".ow-badge", ".ow-button", ".ow-ring", ".ow-text"]
    )
    const card = boxes[".ow-widget"]![0]!
    expect(boxes[".ow-badge"]![0]!.height).toBeLessThan(24)
    expect(boxes[".ow-button"]![0]!.height).toBeLessThan(36)
    expect(boxes[".ow-ring"]![0]!.height).toBeLessThanOrEqual(44)
    // The row hugs its height at the top of the widget, as in SwiftUI.
    expect(boxes[".ow-ring"]![0]!.top - card.top).toBeLessThan(24)
    // Children are centred on each other.
    const mid = (b: Box) => (b.top + b.bottom) / 2
    expect(Math.abs(mid(boxes[".ow-badge"]![0]!) - mid(boxes[".ow-text"]![0]!))).toBeLessThan(2)
  })

  test("a stat next to a badge doesn't stretch the badge", async () => {
    const boxes = await measure(
      widget(`<div data-direction="horizontal"><dl><dt>Visitors</dt><dd data-delta="+4%">1,204</dd></dl><mark>Peak</mark></div>`),
      [".ow-badge"]
    )
    expect(boxes[".ow-badge"]![0]!.height).toBeLessThan(24)
  })

  test("text in an end-aligned column truncates instead of overflowing its neighbour", async () => {
    const boxes = await measure(
      widget(
        `<div data-direction="horizontal" data-justify="between" data-align="center" data-gap="6">
          <div data-direction="horizontal" data-align="baseline" data-gap="3"><h2>7:13</h2><small>AM</small></div>
          <div data-align="end" data-gap="0"><small>San Francisco, California</small><small>Today</small></div>
        </div>`,
        "small"
      ),
      [".ow-row.ow-align-baseline", ".ow-col.ow-align-end", ".ow-col.ow-align-end > .ow-text"]
    )
    const left = boxes[".ow-row.ow-align-baseline"]![0]!
    const right = boxes[".ow-col.ow-align-end"]![0]!
    expect(right.left).toBeGreaterThanOrEqual(left.right)
    for (const t of boxes[".ow-col.ow-align-end > .ow-text"]!) expect(t.left).toBeGreaterThanOrEqual(right.left - 0.5)
  })

  test("charts and bar gauges in a row take the remaining width", async () => {
    const boxes = await measure(
      widget(`<div data-direction="horizontal"><h3>Traffic</h3><div data-chart="line" data-points="3,5,4,8"></div><progress value="0.5" max="1"></progress></div>`),
      [".ow-widget", ".ow-chart", ".ow-gauge"]
    )
    expect(boxes[".ow-chart"]![0]!.width).toBeGreaterThan(100)
    expect(boxes[".ow-gauge"]![0]!.width).toBeGreaterThan(100)
    expect(boxes[".ow-gauge"]![0]!.right).toBeLessThanOrEqual(boxes[".ow-widget"]![0]!.right - 15)
  })
})
