import { expect, test } from "bun:test"
import { HtmlDialect } from "@omniwidget/core"
import { render } from "../src/index.ts"

test("sanitizeRawHtml strips scripts, dangerous elements, on* handlers, and javascript: URLs in Html nodes", () => {
  const w = HtmlDialect.parse(`
    <ow-widget title="Sanitize">
      <svg viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10" onload="x()"/></svg>
      <table><tr><td><a href="javascript:alert(1)" onclick="steal()">x</a></td></tr></table>
      <iframe src="https://evil.example"></iframe>
    </ow-widget>
  `)
  const html = render(w)
  expect(html).not.toContain("<script")
  expect(html).not.toContain("alert(1)")
  expect(html).not.toContain("onload")
  expect(html).not.toContain("onclick")
  expect(html).not.toContain("javascript:")
  expect(html).not.toContain("<iframe")
  expect(html).toContain("<svg")
  expect(html).toContain("<rect")
  expect(html).toContain("<table>")
})
