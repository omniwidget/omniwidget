/**
 * Adaptive Cards Templating output: `{ template, data }` for hosts that bind
 * data into a template themselves — Windows 11 widget providers
 * (`WidgetUpdateRequestOptions.Template` / `.Data`) and PWA manifest widgets
 * (`ms_ac_template` + `data`, `self.widgets.updateByTag(tag, { template, data })`).
 *
 * Every text, URL and number that comes from the data is replaced by a
 * `${key}` binding and moved into `data`; the layout stays in the template.
 * With more than one size, each size is a Container shown with
 * `$when: ${$host.widgetSize == '<size>'}` (the Widgets Board supplies
 * `$host.widgetSize`) and scoped to its own slice of the data with `$data`.
 * So the template stays the same while the data changes, as long as the
 * view's structure does (same number of list rows, range segments…).
 */
import { type Ir, Source } from "@omniwidget/core"
import { type AdaptiveCard, type Element, SCHEMA_URL } from "./Card.ts"
import { body, collecting, type Options } from "./Output.ts"

/** Sizes the Windows Widgets Board knows (`$host.widgetSize`). */
export const WINDOWS_SIZES = ["small", "medium", "large"] as const
export type WindowsSize = (typeof WINDOWS_SIZES)[number]

export interface TemplateOptions extends Options {
  /** Sizes to include. Default: the source's sizes that the Widgets Board has. */
  readonly sizes?: ReadonlyArray<Ir.Size>
}

export interface TemplateAndData {
  readonly template: AdaptiveCard
  readonly data: Record<string, unknown>
}

/** One widget (already built) as a template + data. */
export const widgetTemplate = (widget: Ir.Widget, options: Options = {}): TemplateAndData => {
  const binder = collecting()
  const { body: items, props } = body(widget, options, binder)
  return {
    template: card(items, props, widget.title, options),
    data: binder.data
  }
}

/**
 * A widget source + data → one template for every size, and the data for it.
 * Defaults to Action.Execute for prompts, which is what widget hosts forward.
 */
export const sourceTemplate = <Config, Data>(
  source: Source.WidgetSource<Config, Data>,
  data: Data,
  options: TemplateOptions = {}
): TemplateAndData => {
  const opts: TemplateOptions = { prompt: "execute", ...options }
  const sizes = opts.sizes ?? source.sizes.filter((s) => (WINDOWS_SIZES as ReadonlyArray<string>).includes(s))
  if (sizes.length === 1) return widgetTemplate(Source.render(source, data, sizes[0]!), opts)
  const ids = new Map<string, number>()
  const bound: Record<string, unknown> = {}
  const containers = sizes.map((size): Element => {
    const widget = Source.render(source, data, size)
    const binder = collecting()
    const { body: items, props } = body(widget, opts, binder, ids)
    bound[size] = binder.data
    return {
      type: "Container",
      $when: `\${$host.widgetSize == '${size}'}`,
      $data: `\${${size}}`,
      height: "stretch",
      ...(props.verticalContentAlignment ? { verticalContentAlignment: props.verticalContentAlignment } : {}),
      items
    }
  })
  return { template: card(containers, {}, source.title, opts), data: bound }
}

const card = (items: Array<Element>, props: Record<string, unknown>, title: string, options: Options): AdaptiveCard => ({
  type: "AdaptiveCard",
  $schema: SCHEMA_URL,
  version: options.version ?? "1.5",
  ...(title ? { fallbackText: title } : {}),
  ...props,
  body: items
})

/**
 * An entry for the web app manifest's `widgets` member (Microsoft Edge PWA
 * widgets on the Windows 11 Widgets Board). `screenshots` is required there.
 */
export const manifestWidget = <Config, Data>(
  source: Source.WidgetSource<Config, Data>,
  urls: {
    readonly template: string
    readonly data: string
    readonly screenshots: ReadonlyArray<{ readonly src: string; readonly sizes: string; readonly label?: string }>
    readonly description?: string
    readonly icons?: ReadonlyArray<{ readonly src: string; readonly sizes: string }>
  }
) => ({
  name: source.title,
  description: urls.description ?? source.title,
  tag: source.id,
  template: source.id,
  ms_ac_template: urls.template,
  data: urls.data,
  type: "application/json",
  screenshots: urls.screenshots,
  ...(urls.icons ? { icons: urls.icons } : {}),
  auth: false,
  ...(source.refresh !== undefined ? { update: source.refresh } : {})
})
