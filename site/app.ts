/**
 * The site's live demo. It runs the real omniwidget pipeline in the browser:
 * widget source → HTML dialect → IR → web output adapter.
 */
import { Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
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
  Effect.runPromise(Effect.forEach(SunWidget.sizes, (size) => Source.build(SunWidget, size, settings))).then(
    (widgets) => {
      for (const w of widgets) {
        const slot = $(`w-${w.size}`)
        slot.innerHTML = render(w)
      }
      const shown = widgets.find((w) => w.size === inspected) ?? widgets[0]!
      Effect.runPromise(SunWidget.load(settings)).then((data) => {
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

draw()
setInterval(draw, 60_000)
