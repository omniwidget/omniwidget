/**
 * The site's live demo. It runs the real omniwidget pipeline in the browser:
 * widget source → HTML dialect → IR → web output adapter.
 */
import { Effect, Schema } from "effect"
import { Ir, Platform, Source } from "@omniwidget/core"
import { widgets } from "@omniwidget/widgets"
import { SunWidget } from "@omniwidget/widget-sun"
import { CSS, render } from "@omniwidget/web"

const places = [
  { place: "Toronto", latitude: 43.6532, longitude: -79.3832, timeZone: "America/Toronto" },
  { place: "Madrid", latitude: 40.4168, longitude: -3.7038, timeZone: "Europe/Madrid" },
  { place: "Reykjavík", latitude: 64.1466, longitude: -21.9426, timeZone: "Atlantic/Reykjavik" },
  { place: "Tokyo", latitude: 35.6762, longitude: 139.6503, timeZone: "Asia/Tokyo" },
  { place: "Sydney", latitude: -33.8688, longitude: 151.2093, timeZone: "Australia/Sydney" },
  { place: "Nairobi", latitude: -1.2921, longitude: 36.8219, timeZone: "Africa/Nairobi" }
]

const $ = (id: string) => document.getElementById(id)!
let current = places[0]!
let inspected: Ir.Size = "small"

const style = document.createElement("style")
style.textContent = CSS
document.head.append(style)

const draw = () => {
  const settings = { ...current, exactLocation: false }
  Effect.runPromise(Effect.forEach(SunWidget.sizes, (size) => Source.build(SunWidget, size, settings)).pipe(Effect.provide(Platform.browser))).then(
    (widgets) => {
      for (const w of widgets) {
        const slot = $(`w-${w.size}`)
        slot.innerHTML = render(w)
      }
      const shown = widgets.find((w) => w.size === inspected) ?? widgets[0]!
      Effect.runPromise(SunWidget.load(settings).pipe(Effect.provide(Platform.browser))).then((data) => {
        $("src").textContent = SunWidget.view(data, shown.size).replace(/\n\s+/g, "\n  ").trim()
      })
      $("ir").textContent = JSON.stringify(Schema.encodeSync(Ir.Widget)(shown), null, 2)
    },
    (e) => {
      $("w-small").textContent = `Could not build the widget: ${e}`
    }
  )
}

const chips = $("places")
chips.innerHTML = places.map((p, i) =>
  `<button type="button" class="chip" data-i="${i}" aria-pressed="${i === 0}">${p.place}</button>`
).join("")
chips.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-i]")
  if (!b) return
  current = places[Number(b.dataset.i)]!
  for (const c of chips.querySelectorAll("button")) c.setAttribute("aria-pressed", String(c === b))
  draw()
})

$("sizes").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-size]")
  if (!b) return
  inspected = b.dataset.size as Ir.Size
  for (const c of $("sizes").querySelectorAll("button")) c.setAttribute("aria-pressed", String(c === b))
  draw()
})

for (const btn of document.querySelectorAll<HTMLButtonElement>("button[data-copy]")) {
  btn.addEventListener("click", () => {
    const text = $(btn.dataset.copy!).textContent ?? ""
    navigator.clipboard.writeText(text).then(
      () => { btn.textContent = "Copied" ; setTimeout(() => (btn.textContent = "Copy"), 1500) },
      () => { btn.textContent = "Select and copy" }
    )
  })
}

/** Pure loaders run live in the page; the rest need a shell, files or a network this page can't reach. */
const LIVE = new Set(["sunrise-sunset", "world-clocks", "countdown"])

const gallery = () => {
  const root = document.getElementById("gallery")
  if (!root) return
  Effect.runPromise(Effect.forEach(widgets, (source) => {
    const size: Ir.Size = source.sizes.includes("medium") ? "medium" : source.sizes[0]!
    const live = LIVE.has(source.id)
    const built = live || source.sample === undefined
      ? Source.build(source, size)
      : Effect.succeed(Source.render(source, source.sample, size))
    return built.pipe(
      Effect.map((w) => ({ source, live, html: render(w) })),
      Effect.catch(() => Effect.succeed(undefined))
    )
  }).pipe(Effect.provide(Platform.browser))).then((items) => {
    root.innerHTML = items.filter((i) => i !== undefined).map((i) =>
      `<figure class="tile"><div class="slot">${i.html}</div><figcaption><b>${i.source.title}</b> · ${i.live ? "live in this page" : "sample data"}</figcaption></figure>`
    ).join("")
  })
}

draw()
gallery()
setInterval(() => { draw(); gallery() }, 60_000)
