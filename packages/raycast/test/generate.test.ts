import { beforeAll, expect, test } from "bun:test"
import * as Path from "node:path"
import { rm } from "node:fs/promises"
import { generate, interval, REPO_ROOT, widgetName, WIDGETS } from "../src/generate.ts"

// Inside the package so the generated extension resolves @raycast/api, react and
// their types from packages/raycast/node_modules without an npm install.
const OUT = Path.join(import.meta.dir, "../.test-out/generate-test")
let result: Awaited<ReturnType<typeof generate>>

beforeAll(async () => {
  await rm(OUT, { recursive: true, force: true })
  result = await generate(OUT, WIDGETS, { author: "someone" })
})

test("intervals use the manifest's format and Raycast's 10s floor", () => {
  expect(interval(60)).toBe("1m")
  expect(interval(90)).toBe("90s")
  expect(interval(3)).toBe("10s")
  expect(interval(7200)).toBe("2h")
  expect(interval(86_400)).toBe("1d")
  expect(widgetName("Sunrise & Sunset")).toMatch(/^[a-z0-9-~][a-zA-Z0-9-._~]*$/)
})

test("writes a manifest declaring one widget per source", async () => {
  const pkg = await Bun.file(Path.join(OUT, "package.json")).json()
  expect(pkg).toMatchObject({ name: "omniwidget", icon: "icon.png", author: "someone", license: "MIT" })
  expect(pkg.dependencies["@raycast/api"]).toBe("^2.17.0")
  expect(pkg.widgets).toContainEqual({
    name: "sunrise-sunset",
    title: "Sunrise & Sunset",
    description: "Next sunrise or sunset, today's daylight and how far through the day you are",
    interval: "1m"
  })
  expect(pkg.widgets).toHaveLength(WIDGETS.length)
  for (const w of pkg.widgets) {
    // Raycast maps a widget's name to src/widgets/<name>.tsx.
    expect(await Bun.file(Path.join(OUT, "src/widgets", `${w.name}.tsx`)).exists()).toBe(true)
    expect(w.description.length).toBeGreaterThanOrEqual(12)
  }
  const png = new Uint8Array(await Bun.file(Path.join(OUT, "assets/icon.png")).arrayBuffer())
  expect([...png.slice(1, 4)]).toEqual([80, 78, 71]) // "PNG"
  expect(new DataView(png.buffer).getUint32(16)).toBe(512)
})

test("widget files import the source and the renderer from the repo", async () => {
  const tsx = await Bun.file(Path.join(OUT, "src/widgets/sunrise-sunset.tsx")).text()
  expect(tsx).toContain(`import { SunWidget } from "`)
  expect(tsx).toContain(`<OmniWidget source={SunWidget} size="medium" />`)
  const renderer = await Bun.file(Path.join(OUT, "src/omniwidget.tsx")).text()
  expect(renderer).not.toContain(`"@omniwidget/`)
  expect(result.files).toContain(".prettierrc")
})

test("the generated extension type-checks against the real @raycast/api types", () => {
  const tsc = Bun.spawnSync([Path.join(REPO_ROOT, "node_modules/.bin/tsc"), "-p", OUT], { stdout: "pipe", stderr: "pipe" })
  const output = tsc.stdout.toString() + tsc.stderr.toString()
  expect(output).toBe("")
  expect(tsc.exitCode).toBe(0)
}, 60_000)
