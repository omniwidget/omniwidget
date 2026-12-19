/**
 * The standalone widgetd embedded in Omniwidget.app (`bun build --compile`,
 * apps/macos/embed-helpers.sh): it must pick its platform without lazy
 * imports, use OMNIWIDGET_DATA_DIR, and keep one daemon per data dir.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ALREADY_RUNNING_EXIT, daemonLockPath } from "../src/index.ts"

const MAIN = new URL("../src/main.ts", import.meta.url).pathname
let root = ""
let binary = ""

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "widgetd-compiled-"))
  binary = join(root, "widgetd")
  const build = Bun.spawnSync([
    process.execPath, "build", "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
    MAIN, "--outfile", binary
  ], { stdout: "pipe", stderr: "pipe" })
  if (build.exitCode !== 0) throw new Error(`bun build --compile failed:\n${build.stderr.toString()}`)
}, 60_000)
afterAll(() => rm(root, { recursive: true, force: true }))

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 15_000) => {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await check()) return true
    await Bun.sleep(100)
  }
  return false
}

const start = (dataDir: string, env: Record<string, string> = {}) =>
  Bun.spawn([binary], {
    env: { ...process.env, OMNIWIDGET_DATA_DIR: dataDir, ...env },
    stdout: "pipe",
    stderr: "pipe"
  })

test("the compiled widgetd builds the default instances in OMNIWIDGET_DATA_DIR and holds its lock", async () => {
  const dataDir = join(root, "data")
  const daemon = start(dataDir)
  try {
    expect(await waitFor(() =>
      existsSync(join(dataDir, "instances", "sun-small.small.json")) &&
      existsSync(join(dataDir, "instances", "sun-small.json"))
    )).toBe(true)
    const doc = JSON.parse(await readFile(join(dataDir, "instances", "sun-small.json"), "utf8"))
    expect(doc.size).toBe("small")
    expect((await readFile(daemonLockPath(dataDir), "utf8")).trim()).toBe(String(daemon.pid))

    // A second daemon for the same data dir leaves with 75 and touches nothing.
    const second = start(dataDir)
    expect(await second.exited).toBe(ALREADY_RUNNING_EXIT)
    expect(await new Response(second.stderr).text()).toContain("already running")
    expect(daemon.exitCode).toBeNull()
  } finally {
    daemon.kill("SIGTERM")
    expect(await daemon.exited).toBe(0)
  }

  // The kernel dropped the lock with the process: a new daemon gets it.
  const third = start(dataDir)
  try {
    expect(await waitFor(async () => (await readFile(daemonLockPath(dataDir), "utf8")).trim() === String(third.pid)))
      .toBe(true)
  } finally {
    third.kill("SIGTERM")
    await third.exited
  }
}, 60_000)

test("with OMNIWIDGET_PARENT_PID it exits once that parent is gone", async () => {
  const dataDir = join(root, "orphan")
  // A shell parent that starts widgetd in the background, outlives its first
  // checks, then exits.
  const shell = Bun.spawn(["/bin/sh", "-c", `OMNIWIDGET_PARENT_PID=$$ "${binary}" >/dev/null 2>&1 & echo $!; sleep 3`], {
    env: { ...process.env, OMNIWIDGET_DATA_DIR: dataDir },
    stdout: "pipe"
  })
  const pid = Number((await new Response(shell.stdout).text()).trim())
  await shell.exited
  expect(pid).toBeGreaterThan(1)
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  try {
    expect(await waitFor(() => !alive(), 15_000)).toBe(true)
  } finally {
    if (alive()) process.kill(pid, "SIGKILL")
  }
}, 30_000)
