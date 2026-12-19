# Architecture

omniwidget is adapter-first: nothing talks to anything directly. Every format
and every surface meets in one place — the IR — and everything else is an
adapter around it.

## The pipeline

```
               ┌─────────────── input adapters ───────────────┐
 widget source │ HTML dialect · MCP Apps · Adaptive Cards ·    │
 agent output  │ A2UI · Übersicht* · Raycast import*           │
               └──────────────────────┬───────────────────────┘
                                      ▼
                         IR  (packages/core/src/Ir.ts)
                                      │
                           Fidelity.lower(caps)
                                      ▼
               ┌─────────────── output adapters ──────────────┐
               │ web · SwiftUI · Raycast · WidgetKit ·         │
               │ Adaptive Cards · menu bar* · Glance*          │
               └──────────────────────────────────────────────┘
       data providers (shell · HTTP · MCP tool call) feed `load`
                                                     * = planned
```

## The four adapter axes

They are separate on purpose: a new chat protocol shouldn't touch renderers,
and a new surface shouldn't touch parsers.

1. **Agent/host protocols** — how agents create and talk to widgets (MCP Apps,
   A2UI, OpenAI Apps SDK). They sit above the core and use input adapters.
2. **Input adapters** (`InputAdapter`) — a foreign format into the IR.
   `decode(source, { partial })` must accept *partial* input so widgets can
   render while an agent is still writing them.
3. **Output adapters** (`OutputAdapter`) — the IR onto a surface. Each declares
   `capabilities`: the set of node kinds it can draw.
4. **Data providers** (`DataProvider`) — where live values come from. Kept apart
   from views so any widget can use any source.

All three adapter kinds are registered in the `Adapters` service
(`packages/core/src/Adapters.ts`), an Effect `Context.Service`, so a host
composes exactly the adapters it needs as Layers and tests can swap in fakes.

## The IR

The IR is a tree of typed nodes defined with Effect Schema. One definition gives
us three things: TypeScript types, runtime validation of anything an adapter
produces, and JSON Schema for agent tool inputs (`Schema.toJsonSchemaDocument`).
See the [IR reference](ir.md).

## Fidelity levels

Every node sits at one of three levels:

| Level | Nodes | Drawn by |
|---|---|---|
| 1. Template | Stack, Text, Stat, Gauge, Chart, List, Range, Image, Badge, Button, Vector | native components everywhere (Vector: a safe SVG subset drawn as native paths; charts use Swift Charts) |
| 2. Web | Html | a web view (companion app, chat, docs) |
| 3. Image | Raster | a PNG snapshot of the node it wraps |

`Fidelity.lower(node, capabilities)` walks the tree and wraps every node the
surface can't draw in `Raster`. A host then snapshots those nodes (in a web
view) and swaps in the image. If the surface can't show images either, the node
is dropped. So **every widget reaches every surface** — only fidelity changes.

## Widget sources

A widget is written once as a `WidgetSource` (`packages/core/src/Source.ts`):

- `config` — a Schema for the user's settings (rendered as toggles and fields)
- `defaults` — the starting settings
- `load(config)` — an Effect that fetches live data
- `view(data, size)` — returns semantic HTML for one size
- `sizes`, `refresh` — which sizes exist and how often to reload

`Source.build(source, size, settings?)` validates the settings, loads, renders
the view, parses the HTML dialect and returns a validated `Widget`.

## Why semantic HTML as the authoring format

- **Agents already write it well**, and it streams: a half-written document
  still parses (htmlparser2 closes open tags), so every chunk produces a valid,
  growing IR. A test checks every prefix of a sample widget.
- **It carries meaning**, not just looks. `<meter>`, `<dl>`, `<ul>`, `<h2>` and
  `<mark>` already say what they are; we read that meaning and hand it to native
  components.
- **It degrades instead of failing.** Unknown markup stays as web content.

The alternative — making agents write JSON trees directly — is supported too
(any input adapter can produce the IR), but JSON streams badly and models make
more mistakes in it.

## Why Effect

Schema gives the IR, validation and JSON Schema from one definition; services
and Layers give the adapter registry; Stream and Schedule cover streaming input
and refresh cycles; and Effect 4 has a small, dependency-free core with long-term
support. Swift stays Swift: the native side mirrors the IR as a `Decodable` enum.
