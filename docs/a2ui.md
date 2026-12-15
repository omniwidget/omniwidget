# A2UI

[A2UI](https://a2ui.org) ("agent-to-UI") is an open protocol, started by Google, in which an
agent describes a UI as a stream of JSON messages: surfaces, a flat list of components that refer
to each other by id, and a data model the components bind to. `@omniwidget/a2ui` is an input
adapter: it reads such a stream and turns one surface into an omniwidget [IR](ir.md) widget, which
then reaches every surface (web, SwiftUI, WidgetKit, Raycast, Adaptive Cards).

| API | What it does |
|---|---|
| `A2uiInput` | the `InputAdapter` named `a2ui` (`decode(source, { partial })`) |
| `read(source, options)` | `{ widget, warnings, surfaceId }`, or an `AdapterError` |
| `decode(source, options)` | an Effect; warnings are logged with `Effect.logWarning` |

```ts
import { Effect } from "effect"
import { A2uiInput, read } from "@omniwidget/a2ui"

const widget = await Effect.runPromise(A2uiInput.decode(jsonlText))
const { widget: w, warnings } = read(messages, { surfaceId: "booking", size: "large", partial: true })
```

## Version

**Pinned: A2UI v1.0** (the stable spec, "previously known as 0.10"), from
[a2ui-project/a2ui](https://github.com/a2ui-project/a2ui) (formerly `google/A2UI`) at commit
`02da109ace10e40f8914c24580cc5dfa54a631f1` (2026-12-15), with the basic catalog
`catalogs/basic/v1/catalog.json`. The older wire formats are read too:

| Version | Messages | Components |
|---|---|---|
| 1.0 (and 0.9) | `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface` | flat: `{ "id", "component": "Text", "text": … }` |
| 0.8 (deprecated) | `surfaceUpdate`, `dataModelUpdate` (`contents` adjacency list), `beginRendering` (`root`), `deleteSurface` | wrapped: `{ "id", "component": { "Text": { … } } }` |

A message's `version` picks the dialect (no version: 1.0; an unknown version is read as 1.0 with
a warning). Bindings differ: 1.0 writes `{ "@path": "/a" }` and `{ "@call": "formatString", … }`,
0.9 `path` and `call`, 0.8 `{ "literalString": …, "path": … }`.

## Sources

`read` takes an array of messages, a `{ "messages": [...] }` wrapper (the format of the official
examples), one message, or text: JSON, or JSONL with one message per line.

Several surfaces can be in one stream. The widget shows `options.surfaceId`, or else the first
surface (in creation order) that has its root component (`root` in 1.0/0.9, `beginRendering.root`
in 0.8). A surface removed by `deleteSurface` is gone; a stream whose surfaces were all deleted is
an error. Widget fields: `id` is `options.id` or the surface id, `title` is `options.title` or the
first heading, `size` is `options.size` or `medium`.

## Mapping

| A2UI (basic catalog) | IR | Notes |
|---|---|---|
| `Text` | `Text` | `variant` (0.8 `usageHint`) h1/h2 → `title`, h3–h5 → `headline`, caption → `caption`, else `body`. A leading Markdown heading (`## …`) wins. Inline Markdown (emphasis, code, links, escapes) is reduced to plain text. |
| `Row` / `Column` | horizontal / vertical `Stack` | `justify` start/center → default, end → `end`, spaceBetween/Around/Evenly → `between`; `align` start/center/end → `align` (stretch → default). One child collapses into it. |
| `List` | `List`, if every item is a simple row (a text; two stacked texts → title + subtitle; text + text spread apart → title + accessory; an image before a row → its icon; a button → a tappable row); otherwise a `Stack` of the items | `children` as an id list, or a template `{ componentId, path }` repeated over a data-model array or map |
| `Card` | its child | cards have no frame in the IR |
| `Image` | `Image` | only `http(s)://host…`, `data:` and relative URLs, as the catalog requires; others are dropped with a warning |
| `Icon` | a one-glyph `Text` (`mail` → ✉, `star` → ★, …; `ICON_GLYPHS`) | icons without a glyph, and custom SVG paths, are dropped with a warning |
| `Divider` | nothing | |
| `Button` | `Button`, labelled with its child's text | `action.event` → `Prompt` (below); `functionCall` `openUrl` → `OpenUrl`; other renderer functions → dropped with a warning |
| `Tabs` | a number [state](ir.md#state) variable `tab_<id>` (0…n−1), a row of `SetState set` buttons (the tab titles), one `when` stack per tab | at most 64 tabs |
| `Modal` | a boolean state variable `modal_<id>`: the trigger becomes a `SetState toggle` button, the content a `when` stack | shown inline under the button, since widgets have no overlays |
| `TextField`, `CheckBox`, `ChoicePicker`, `Slider`, `DateTimeInput` (0.8 `MultipleChoice`) | dropped, with a warning | the IR has no inputs |
| `Video`, `AudioPlayer` | dropped, with a warning | no media players |
| anything else (custom catalogs) | dropped, with a warning | |

### Actions

A2UI buttons send a named event back to the agent (`{ "event": { "name", "context",
"userMessage"? } }`; 0.8 `{ "name", "context": [{ key, value }] }`). The IR's equivalent is
`Prompt`: text the host sends to the agent as if the user typed it. The text is the event's
`userMessage` when it has one, otherwise `name` followed by its resolved context as JSON
(`book_now {"restaurantName":"The Golden Fork"}`). Pass `prompt: (event) => string` to choose
another wording. This keeps the meaning (the agent learns which button was pressed, with which
context) without an A2UI-specific action in the IR; an agent that wants exact events should be
told the format.

### Data binding

Everything is resolved when the stream is decoded, so the widget holds concrete values:

- `@path` (0.9 `path`, 0.8 `path`) reads the surface data model with JSON Pointer; paths without
  a leading `/` are relative to the current template item. 0.8 `literalString` is the default for
  a missing path.
- `updateDataModel` upserts at a path (`null`/absent value deletes); 0.8 `dataModelUpdate`
  `contents` (`valueString`/`valueNumber`/`valueBoolean`/`valueMap`) is converted to JSON.
- The basic catalog's display functions are evaluated: `formatString` (with `${…}` paths and
  nested calls), `formatNumber`, `formatCurrency`, `formatDate`, `pluralize`, `and`, `or`, `not`,
  and `@index` inside templates. Numbers and dates use `Intl` with `options.locale` (default
  `en-US`) and `options.timeZone` (default `UTC`), so one stream decodes the same everywhere.
- Validation functions (`required`, `regex`, `length`, `numeric`, `email`) only apply to inputs,
  which are dropped.

Because values are resolved, a later `updateDataModel` means decoding the stream again (which is
cheap): a host that keeps an A2UI stream open re-decodes on each message.

### Limits

A reference cycle is cut (with a warning), nesting is cut at 48 levels, and template expansion
stops at 2,000 components.

## Streaming

With `partial: true`, any prefix of a stream decodes to a valid widget, without warnings:

- In JSONL, complete lines are read as they are; the last, incomplete line is closed at its last
  complete value (the same `closeJson` as the Adaptive Cards adapter). A pretty-printed JSON
  document cut off anywhere is closed the same way.
- A message still being streamed never creates a surface (its `surfaceId` may be cut off) and
  never deletes one.
- Components referenced before they're defined are skipped silently until they arrive.

The tests decode every 5th prefix of the official v1.0 contact-form JSONL and every 23rd prefix of
the pretty-printed recipe card, and check each against the IR schema.

## What's lost

- **Inputs and two-way binding** (forms, checkboxes, sliders, pickers): the IR is display-only.
  A form decodes to its labels and its submit button.
- **Renderer-side functions** other than `openUrl`, and validation (`checks`).
- **Media** (`Video`, `AudioPlayer`), icons without a glyph, and `Divider`.
- **Styling hints**: `weight` (flex), image `fit`/`variant`, card framing, the surface theme.
- **Live data model updates** after decoding, and `sendDataModel` (the agent never gets the data
  model back, since there are no inputs to change it).
- **Exact events**: buttons become prompts (above).
- **Modals** are shown inline under their trigger, not as overlays.

## Tests

`packages/a2ui/test` runs the official examples, vendored unchanged with their source paths,
commit and license in `test/fixtures/README.md`: the v1.0 basic-catalog examples (recipe card with
Tabs, incremental scaffold, modal, flight status with `formatDate`, child-list template), the v1.0
and v0.9 contact-form JSONL conformance streams, and the v0.8 track list. Every decoded widget is
checked against the IR schema.

## Sources

- Repository: https://github.com/a2ui-project/a2ui (commit `02da109a`), Apache-2.0
- v1.0 protocol: https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md
- v0.9 → v1.0 changes: https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/evolution_guide.md
- Message schemas: https://github.com/a2ui-project/a2ui/tree/main/specification/v1_0/json
- Basic catalog (components and functions): https://github.com/a2ui-project/a2ui/blob/main/catalogs/basic/v1/catalog.json
- v0.8: https://github.com/a2ui-project/a2ui/tree/main/specification/v0_8
- Site: https://a2ui.org
