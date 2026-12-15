/**
 * A small Chrome DevTools Protocol driver for tests: starts headless Chrome
 * with a throwaway profile, opens one page, and evaluates code in it or in
 * its cross-origin iframes (which run as separate, auto-attached targets).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export const hasChrome = existsSync(CHROME)

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void }

interface Target {
  readonly sessionId: string
  readonly url: string
  readonly type: string
}

export interface Browser {
  /** Navigates the page and waits for its load event. */
  readonly goto: (url: string) => Promise<void>
  /** Evaluates an expression in the page (awaiting promises) and returns its JSON value. */
  readonly evaluate: <A = unknown>(expression: string) => Promise<A>
  /** Evaluates in the first attached iframe target whose URL starts with `urlPrefix`. */
  readonly evaluateInFrame: <A = unknown>(urlPrefix: string, expression: string) => Promise<A>
  /** Sets the page's viewport size. */
  readonly viewport: (width: number, height: number) => Promise<void>
  /** A PNG of the page as composited, including cross-origin iframes. */
  readonly screenshot: () => Promise<Uint8Array>
  /** Console messages and exceptions from every target. */
  readonly logs: Array<string>
  readonly close: () => Promise<void>
}

const waitFor = async (check: () => boolean, ms: number, what: string) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await Bun.sleep(25)
  }
}

export const launch = async (): Promise<Browser> => {
  const dir = mkdtempSync(join(tmpdir(), "omniwidget-cdp-"))
  const chrome = Bun.spawn([
    CHROME,
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    // Retina-like output. (Emulating the scale factor over CDP instead
    // shrinks the viewport of cross-origin iframes by that factor.)
    "--force-device-scale-factor=2",
    "--remote-debugging-port=0",
    `--user-data-dir=${dir}`,
    "about:blank"
  ], { stdout: "ignore", stderr: "ignore" })
  const portFile = join(dir, "DevToolsActivePort")
  await waitFor(() => existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n"), 15_000, "Chrome to start")
  const [port, path] = readFileSync(portFile, "utf8").trim().split("\n")
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error("Could not connect to Chrome"))
  })

  let nextId = 1
  const pending = new Map<number, Pending>()
  const targets = new Map<string, Target>()
  const listeners = new Set<(m: any) => void>()
  const logs: Array<string> = []

  const send = (method: string, params: object = {}, sessionId?: string): Promise<any> => {
    const id = nextId++
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  }

  const setUpSession = async (sessionId: string) => {
    await send("Runtime.enable", {}, sessionId)
    await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId)
  }

  ws.onmessage = (event) => {
    const m = JSON.parse(String(event.data))
    if (m.id !== undefined) {
      const p = pending.get(m.id)
      if (!p) return
      pending.delete(m.id)
      if (m.error) p.reject(new Error(`${m.error.message}${m.error.data ? `: ${m.error.data}` : ""}`))
      else p.resolve(m.result)
      return
    }
    if (m.method === "Target.attachedToTarget") {
      const { sessionId, targetInfo } = m.params
      targets.set(targetInfo.targetId, { sessionId, url: targetInfo.url, type: targetInfo.type })
      void setUpSession(sessionId).catch(() => {})
    } else if (m.method === "Target.targetInfoChanged") {
      const t = targets.get(m.params.targetInfo.targetId)
      if (t) targets.set(m.params.targetInfo.targetId, { ...t, url: m.params.targetInfo.url })
    } else if (m.method === "Runtime.consoleAPICalled") {
      logs.push(`[${m.params.type}] ${m.params.args.map((a: any) => a.value ?? a.description ?? "").join(" ")}`)
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails
      logs.push(`[exception] ${d.exception?.description ?? d.text}`)
    }
    for (const l of listeners) l(m)
  }

  await send("Target.setDiscoverTargets", { discover: true })
  const { targetId } = await send("Target.createTarget", { url: "about:blank" })
  const { sessionId: page } = await send("Target.attachToTarget", { targetId, flatten: true })
  await send("Page.enable", {}, page)
  await setUpSession(page)

  const unwrap = (r: any) => {
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    }
    return r.result.value
  }
  const evaluateIn = async (sessionId: string, expression: string) =>
    unwrap(await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId))

  return {
    logs,
    goto: async (url) => {
      const loaded = new Promise<void>((resolve) => {
        const l = (m: any) => {
          if (m.method === "Page.loadEventFired" && m.sessionId === page) {
            listeners.delete(l)
            resolve()
          }
        }
        listeners.add(l)
      })
      await send("Page.navigate", { url }, page)
      await loaded
    },
    evaluate: (expression) => evaluateIn(page, expression),
    evaluateInFrame: async (urlPrefix, expression) => {
      let target: Target | undefined
      await waitFor(() => {
        target = [...targets.values()].find((t) => t.type === "iframe" && t.url.startsWith(urlPrefix))
        return target !== undefined
      }, 10_000, `an iframe at ${urlPrefix}`)
      return evaluateIn(target!.sessionId, expression)
    },
    viewport: async (width, height) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false }, page)
    },
    screenshot: async () => {
      const { data } = await send("Page.captureScreenshot", { format: "png" }, page)
      return Buffer.from(data, "base64")
    },
    close: async () => {
      ws.close()
      chrome.kill()
      await chrome.exited
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
