/**
 * A widget source: what an agent (or person) writes once.
 *
 *   config  – user settings, validated by a Schema (shown as toggles/fields)
 *   load    – fetches live data from the settings
 *   view    – data + size → semantic HTML (the dialect in HtmlDialect.ts)
 *
 * `build` turns a source into the IR for one size; output adapters take it
 * from there.
 */
import { Effect, Schema } from "effect"
import { AdapterError } from "./Adapters.ts"
import { parse } from "./HtmlDialect.ts"
import { type Size, Widget } from "./Ir.ts"

export interface WidgetSource<Config, Data> {
  readonly id: string
  readonly title: string
  readonly sizes: ReadonlyArray<Size>
  /** Seconds between refreshes. */
  readonly refresh?: number
  readonly config: Schema.Codec<Config, any>
  readonly defaults: Config
  readonly load: (config: Config) => Effect.Effect<Data, AdapterError>
  readonly view: (data: Data, size: Size) => string
}

export const build = Effect.fnUntraced(function*<Config, Data>(
  source: WidgetSource<Config, Data>,
  size: Size,
  config: unknown = source.defaults
) {
  const settings = yield* Schema.decodeUnknownEffect(source.config)(config).pipe(
    Effect.mapError((cause) => new AdapterError({ adapter: source.id, message: "Invalid settings", cause }))
  )
  const data = yield* source.load(settings)
  const parsed = parse(source.view(data, size), source.id)
  return new Widget({
    ...parsed,
    id: source.id,
    title: parsed.title || source.title,
    size,
    ...(source.refresh !== undefined ? { refresh: source.refresh } : {})
  })
})
