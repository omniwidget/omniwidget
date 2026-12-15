/**
 * `<dataDir>/settings.json`: preferences the user (or a host's settings UI)
 * writes. omniwidget's TypeScript side reads these keys and ignores the rest:
 *
 *   {
 *     "shareDataWithAgent": false,              // default: redact shell/mcp data in what agents see
 *     "imageDomains": ["https://images.example.com"]   // remote image hosts the chat preview may load
 *   }
 *
 * A missing or invalid file means the defaults. Nothing on the MCP server
 * writes it: these are the user's decisions.
 */
import { join } from "node:path"
import { Effect, Option, Schema } from "effect"
import type { Files } from "./Files.ts"

/** An origin the chat preview may load images from: `https://host[:port]`, optionally `*.` for subdomains. */
export const ImageDomain = Schema.String.check(Schema.isPattern(/^https:\/\/(\*\.)?[A-Za-z0-9.-]+(:\d+)?$/))

export const UserSettings = Schema.Struct({
  shareDataWithAgent: Schema.optionalKey(Schema.Boolean),
  imageDomains: Schema.optionalKey(Schema.Array(Schema.String))
})
export type UserSettings = typeof UserSettings.Type

const SettingsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeLoose = Schema.decodeUnknownOption(UserSettings)
const isDomain = Schema.is(ImageDomain)

export const settingsPath = (dataDir: string) => join(dataDir, "settings.json")

export interface ResolvedSettings {
  /** Default false: agents see shell/mcp data redacted. */
  readonly shareDataWithAgent: boolean
  /** Valid entries of `imageDomains` (invalid ones are dropped). */
  readonly imageDomains: ReadonlyArray<string>
}

export const defaultSettings: ResolvedSettings = { shareDataWithAgent: false, imageDomains: [] }

/** Reads settings.json; fails closed to the defaults. */
export const readSettings = (files: Files["Service"], dataDir: string): Effect.Effect<ResolvedSettings> =>
  files.read(settingsPath(dataDir)).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed(defaultSettings),
      onSome: (text) =>
        Schema.decodeUnknownEffect(SettingsJson)(text).pipe(
          Effect.map((raw): ResolvedSettings => {
            // Key by key, so one bad value doesn't discard the others.
            const share = decodeLoose({ shareDataWithAgent: raw.shareDataWithAgent })
            const domains = Array.isArray(raw.imageDomains) ? raw.imageDomains.filter(isDomain) : []
            return {
              shareDataWithAgent: Option.isSome(share) && share.value.shareDataWithAgent === true,
              imageDomains: domains
            }
          })
        )
    })),
    Effect.tapError((e) => Effect.logWarning(`ignoring ${settingsPath(dataDir)}: ${e.message}`)),
    Effect.orElseSucceed(() => defaultSettings)
  )
