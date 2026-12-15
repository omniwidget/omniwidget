/**
 * The adapter axes:
 *  - Input:  a foreign widget format → IR (MCP Apps, A2UI, Adaptive Cards, HTML dialect…)
 *  - Output: IR → a surface (companion app, Raycast, WidgetKit, Adaptive Cards…)
 *  - Data:   where a widget's live values come from (shell, HTTP, MCP tool call…)
 * Agent protocols (MCP Apps host, OpenAI Apps SDK…) sit above these and are
 * defined in their own packages.
 */
import { Context, Effect, Layer, Schema } from "effect"
import type { Capabilities } from "./Fidelity.ts"
import type { Widget } from "./Ir.ts"

export class AdapterError extends Schema.TaggedError<AdapterError>()("AdapterError", {
  adapter: Schema.String,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

export interface InputAdapter {
  readonly name: string
  /** Decodes complete or partial (still streaming) source into a widget. */
  readonly decode: (source: unknown, options?: { readonly partial?: boolean }) => Effect.Effect<Widget, AdapterError>
}

export interface OutputAdapter<Out = unknown> {
  readonly name: string
  readonly capabilities: Capabilities
  readonly render: (widget: Widget) => Effect.Effect<Out, AdapterError>
}

export interface DataProvider {
  readonly name: string
  readonly fetch: (config: unknown) => Effect.Effect<unknown, AdapterError>
}

export class Adapters extends Context.Service<Adapters, {
  readonly input: (name: string) => Effect.Effect<InputAdapter, AdapterError>
  readonly output: (name: string) => Effect.Effect<OutputAdapter, AdapterError>
  readonly data: (name: string) => Effect.Effect<DataProvider, AdapterError>
  readonly list: Effect.Effect<{ readonly input: ReadonlyArray<string>; readonly output: ReadonlyArray<string>; readonly data: ReadonlyArray<string> }>
}>()("@omniwidget/core/Adapters") {
  static readonly make = (adapters: {
    readonly input?: ReadonlyArray<InputAdapter>
    readonly output?: ReadonlyArray<OutputAdapter>
    readonly data?: ReadonlyArray<DataProvider>
  }) => {
    const lookup = <A extends { readonly name: string }>(kind: string, all: ReadonlyArray<A> = []) => {
      const byName = new Map(all.map((a) => [a.name, a]))
      return (name: string) => {
        const found = byName.get(name)
        return found === undefined
          ? Effect.fail(new AdapterError({ adapter: name, message: `No ${kind} adapter named "${name}"` }))
          : Effect.succeed(found)
      }
    }
    return Layer.succeed(Adapters, Adapters.of({
      input: lookup("input", adapters.input),
      output: lookup("output", adapters.output),
      data: lookup("data", adapters.data),
      list: Effect.succeed({
        input: (adapters.input ?? []).map((a) => a.name),
        output: (adapters.output ?? []).map((a) => a.name),
        data: (adapters.data ?? []).map((a) => a.name)
      })
    }))
  }
}
