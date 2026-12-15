/**
 * `<dataDir>/sources.json`: every widget an instance can use, for hosts that
 * show settings (the companion app's Settings window).
 *
 *   { "updatedAt", "sources": [{ id, title, kind, sizes, refresh?, settings, defaults }] }
 *
 * `settings` is the source's `config` as a JSON Schema document
 * (`Schema.toJsonSchemaDocument`: `{ dialect, schema, definitions }`) and
 * `defaults` its defaults, encoded with that schema. `kind` is `builtin` for
 * registered sources and `declarative` for widgets saved in `widgets/` (which
 * have no settings). widgetd rewrites it on every reconcile when it changed.
 */
import { join } from "node:path"
import { Effect, Option, Schema } from "effect"
import type { Ir } from "@omniwidget/core"
import type { Files } from "./Files.ts"
import { libraryDir, readSaved } from "./Library.ts"
import type { AnySource } from "./Registry.ts"

export const sourcesPath = (dataDir: string) => join(dataDir, "sources.json")

export interface CatalogEntry {
  readonly id: string
  readonly title: string
  readonly kind: "builtin" | "declarative"
  readonly sizes: ReadonlyArray<Ir.Size>
  readonly refresh?: number
  readonly settings: unknown
  readonly defaults: unknown
}

const ALL_SIZES: ReadonlyArray<Ir.Size> = ["small", "medium", "large", "wide"]
const noSettings = Schema.toJsonSchemaDocument(Schema.Struct({}))

const builtin = (source: AnySource): CatalogEntry => ({
  id: source.id,
  title: source.title,
  kind: "builtin",
  sizes: source.sizes,
  ...(source.refresh !== undefined ? { refresh: source.refresh } : {}),
  settings: Schema.toJsonSchemaDocument(source.config),
  defaults: Schema.encodeUnknownOption(source.config)(source.defaults).pipe(Option.getOrElse(() => source.defaults))
})

/** Registered sources, then saved declarative widgets not shadowed by one. */
export const catalog = Effect.fnUntraced(function*(
  files: Files["Service"],
  dataDir: string,
  sources: ReadonlyArray<AnySource>
) {
  const entries = sources.map(builtin)
  const known = new Set(entries.map((e) => e.id))
  const names = yield* files.list(libraryDir(dataDir)).pipe(Effect.orElseSucceed(() => []))
  for (const name of [...names].sort()) {
    if (!name.endsWith(".json")) continue
    const saved = yield* readSaved(files, dataDir, name.slice(0, -5))
    if (Option.isNone(saved) || known.has(saved.value.id)) continue
    entries.push({
      id: saved.value.id,
      title: saved.value.widget.title,
      kind: "declarative",
      sizes: ALL_SIZES,
      settings: noSettings,
      defaults: {}
    })
  }
  return entries
})
