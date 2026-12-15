/**
 * The little file system widgetd needs: read, atomic write, remove, watch.
 * Behind a service so tests (and other hosts) can swap it.
 */
import { mkdirSync, watch as fsWatch } from "node:fs"
import { mkdir, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"
import { Cause, Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect"

export class FileError extends Schema.TaggedError<FileError>()("FileError", {
  path: Schema.String,
  op: Schema.String,
  cause: Schema.Defect()
}) {}

export class Files extends Context.Service<Files, {
  /** `None` when the file doesn't exist. */
  readonly read: (path: string) => Effect.Effect<Option.Option<string>, FileError>
  /** Writes a sibling temp file and renames it over `path`, so readers never see half a file. */
  readonly writeAtomic: (path: string, content: string) => Effect.Effect<void, FileError>
  readonly remove: (path: string) => Effect.Effect<void, FileError>
  /**
   * Emits whenever `file` in `dir` may have changed (including atomic
   * replaces); `file` may be a predicate on the name. Creates `dir` if needed.
   */
  readonly watch: (dir: string, file: string | ((name: string) => boolean)) => Stream.Stream<void, FileError>
}>()("@omniwidget/daemon/Files") {
  static readonly layer = Layer.succeed(Files, Files.of({
    read: (path) =>
      Effect.tryPromise({
        try: async () => {
          const f = Bun.file(path)
          return (await f.exists()) ? Option.some(await f.text()) : Option.none()
        },
        catch: (cause) => new FileError({ path, op: "read", cause })
      }),
    writeAtomic: (path, content) =>
      Effect.tryPromise({
        try: async () => {
          await mkdir(dirname(path), { recursive: true })
          const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
          await Bun.write(tmp, content)
          await rename(tmp, path)
        },
        catch: (cause) => new FileError({ path, op: "write", cause })
      }),
    remove: (path) =>
      Effect.tryPromise({
        try: () => rm(path, { force: true }),
        catch: (cause) => new FileError({ path, op: "remove", cause })
      }),
    watch: (dir, file) =>
      Stream.callback<void, FileError>((queue) =>
        Effect.acquireRelease(
          Effect.try({
            try: () => {
              mkdirSync(dir, { recursive: true })
              const matches = typeof file === "string" ? (name: string) => name === file : file
              const w = fsWatch(dir, (_event, name) => {
                if (name === null || matches(name)) Queue.offerUnsafe(queue, undefined)
              })
              w.on("error", (cause) => Queue.failCauseUnsafe(queue, Cause.fail(new FileError({ path: dir, op: "watch", cause }))))
              return w
            },
            catch: (cause) => new FileError({ path: dir, op: "watch", cause })
          }),
          (w) => Effect.sync(() => w.close())
        )
      )
  }))
}
