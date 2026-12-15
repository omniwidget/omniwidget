#!/usr/bin/env bun
/**
 * Adds `count` instances named `<prefix>-<n>` to <dir>/instances.json, one
 * read-modify-write each, through the locked `showInstance`. For the
 * concurrent-writer test: `bun instances-writer.ts <dir> <prefix> <count>`.
 */
import { Effect } from "effect"
import { Files, showInstance } from "../../src/index.ts"

const [dir, prefix, count] = process.argv.slice(2)
await Effect.runPromise(
  Effect.gen(function*() {
    const files = yield* Files
    for (let n = 0; n < Number(count); n++) {
      yield* showInstance(files, dir!, `${prefix}-${n}`, "sunrise-sunset", { size: "small" })
    }
  }).pipe(Effect.provide(Files.layer))
)
