/**
 * Declarative widgets saved in the data dir, one JSON file each:
 *
 *   <dataDir>/widgets/<id>.json   { id, html, createdAt, updatedAt, widget: { title, size, … } }
 *
 * The omniwidget MCP server writes them when an agent calls create_widget
 * (the file also carries the IR the chat preview showed); widgetd reads the
 * `html` and runs it as a `Declarative.source`. Instances refer to them by id
 * in `instances.json`, just like built-in sources.
 */
import { join } from "node:path"
import { Effect, Option, Schema } from "effect"
import { Declarative, Ir } from "@omniwidget/core"
import type { Files } from "./Files.ts"

/** Lowercase letters, digits and dashes: safe as a file name. */
export const LibraryId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,79}$/))

/** What widgetd needs from a saved widget file (other keys are ignored). */
export const SavedWidget = Schema.Struct({
  id: LibraryId,
  html: Schema.String,
  updatedAt: Schema.String,
  widget: Schema.Struct({ title: Schema.String, size: Ir.Size })
})
export type SavedWidget = typeof SavedWidget.Type
const SavedWidgetJson = Schema.fromJsonString(SavedWidget)

export const libraryDir = (dataDir: string) => join(dataDir, "widgets")
export const libraryFile = (dataDir: string, id: string) => join(libraryDir(dataDir), `${id}.json`)

/** The saved widget `id`, or None when there's no such (valid) file. */
export const readSaved = (files: Files["Service"], dataDir: string, id: string) =>
  Schema.decodeUnknownOption(LibraryId)(id).pipe(
    Option.match({
      onNone: () => Effect.succeedNone,
      onSome: (safe) =>
        files.read(libraryFile(dataDir, safe)).pipe(
          Effect.flatMap(Option.match({
            onNone: () => Effect.succeedNone,
            onSome: (text) => Schema.decodeUnknownEffect(SavedWidgetJson)(text).pipe(Effect.map(Option.some))
          })),
          Effect.tapError((e) => Effect.logWarning(`can't read saved widget ${id}: ${e.message}`)),
          Effect.orElseSucceed(() => Option.none<SavedWidget>())
        )
    })
  )

/** The specs in a saved widget that need the user's approval. */
export const gatedSpecs = (saved: SavedWidget): ReadonlyArray<Declarative.GatedSpec> =>
  Declarative.define(saved.html).specs.filter(Declarative.requiresApproval)
