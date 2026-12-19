# Dogfood log: Sunrise & Sunset

The first real widget built with omniwidget: the next sunrise or sunset, a day
bar, daylight length and the coming days, in small, medium and large. The goal
was to match a reference design exactly from one source, natively.

## Result

- One source (`widgets/sun/src/widget.ts`), three sizes, two renderers.
- The web and SwiftUI output match each other and the reference.
- For Toronto on 15 December 2026 the widget shows sunset 4:42 PM, sunrise
  7:45 AM, 8h 57m of daylight and −32s against the day before — the same
  figures as the reference, which a test now pins.

## Gaps the widget exposed, and what we added

| The design needed | The IR had | We added |
|---|---|---|
| A day bar: track, twilight band, daylight band, a "now" dot, labels under the band edges | nothing close | **Range** node and `<ow-range>`, `<ow-span>`, `<ow-label>` |
| Left and right columns in one row, a right-aligned column | stacks without alignment | Stack `align` (incl. `baseline`) and `justify` (`between`) |
| A huge "4:42" with a small "PM" on one baseline | title as the largest style | `display` text style, `data-style` override, `<strong>` as headline |
| A sky-blue card with navy text | one default look | Widget `appearance` (`background`, `foreground`) |
| Small, medium and large from one widget | one `view` per widget | `WidgetSource` with per-size views and `Source.build` |
| Settings like "Exact location" | nothing | `config` Schema + `defaults` |

## Problems found along the way

- **Name clashes in Swift.** `Widget` collides with WidgetKit's protocol and
  `Span` with Swift's standard-library `Span`; renamed to `WidgetDocument` and
  `RangeSpan` before WidgetKit work starts.
- **"in 5 hrs, 0 mins".** The countdown now drops a zero minutes part.
- **Bun workspace resolution.** Scripts at the repo root need the workspace
  packages as root dependencies.

> **Note:** This page records the original first-widget dogfood log. Widget-local
> state/paging (`<ow-state>` / `SetState`), WidgetKit (macOS & iOS), Raycast,
> and the companion app have all shipped since; Settings UI generation from
> `config` Schema remains open.

## Still missing

- **Paging** the "Next 2 weeks" list (the reference has ‹ › buttons). Needs a
  widget-local state model — an IR decision, not a quick patch.
- **Location.** Settings take coordinates; "Update when you move" needs
  CoreLocation in the companion app and a location data provider.
- **Settings UI.** The Schema is there; no host renders it as toggles yet.
- **Native surfaces beyond SwiftUI images**: WidgetKit, Raycast and the
  companion app are next.
