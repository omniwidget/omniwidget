/**
 * The widget sources widgetd can run: every widget that ships with omniwidget
 * (`@omniwidget/widgets`; add new ones there). Instances refer to them by
 * `WidgetSource.id`; saved declarative widgets are looked up separately.
 */
import { Context, Layer } from "effect"
import type { Source } from "@omniwidget/core"
import { widgets } from "@omniwidget/widgets"

// oxlint-disable-next-line no-explicit-any
export type AnySource = Source.WidgetSource<any, any>

export const sources: ReadonlyArray<AnySource> = widgets

export class Sources extends Context.Service<Sources, {
  readonly get: (id: string) => AnySource | undefined
  readonly all: ReadonlyArray<AnySource>
}>()("@omniwidget/daemon/Sources") {
  static readonly make = (list: ReadonlyArray<AnySource>) => {
    const byId = new Map(list.map((s) => [s.id, s]))
    return Sources.of({ get: (id) => byId.get(id), all: list })
  }
  static readonly layerWith = (list: ReadonlyArray<AnySource>) => Layer.succeed(Sources, Sources.make(list))
  static readonly layer = Sources.layerWith(sources)
}
