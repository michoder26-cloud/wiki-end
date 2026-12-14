/**
 * Picks up wiki changes made outside this tab (for example a page Claude wrote
 * over MCP). The desktop app learns about those from its file watcher; the web
 * build asks the server's change journal instead (`get_external_changes`).
 *
 * It checks every 30 s while the tab is visible, and at once when the tab
 * becomes visible or gets focus; a hidden tab makes no requests. What changed
 * goes to `refresh`, which reloads the file tree and the open page (see
 * remote-changes-app.ts). A gap (the journal was trimmed while the tab was
 * away) asks for a full refresh.
 */
export interface RemoteChange {
  path: string
  kind: string
  at: number
}

export interface RemoteRefresh {
  projectId: string
  projectPath: string
  /** Project-relative paths that changed, each once, in journal order. */
  paths: string[]
  /** True when changes may be missing from `paths`: refresh everything. */
  full: boolean
}

interface Env {
  isVisible: () => boolean
  on: (event: "visibilitychange" | "focus", fn: () => void) => () => void
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (id: unknown) => void
  now: () => number
}

interface Options {
  invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>
  refresh: (r: RemoteRefresh) => Promise<void>
  env?: Env
  intervalMs?: number
  /** Shortest gap between two checks (focus and visibility fire together). */
  minGapMs?: number
  /** A check that takes longer than this is given up, so it cannot block the next. */
  timeoutMs?: number
}

interface Answer {
  seq: number
  gap?: boolean
  changes: RemoteChange[]
}

export const POLL_INTERVAL_MS = 30_000

function browserEnv(): Env {
  return {
    isVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
    on: (event, fn) => {
      const target: EventTarget = event === "focus" ? window : document
      target.addEventListener(event, fn)
      return () => target.removeEventListener(event, fn)
    },
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
    now: () => Date.now(),
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${ms} ms`)), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

export function createRemoteChangeWatcher(opts: Options) {
  const env = opts.env ?? browserEnv()
  const minGap = opts.minGapMs ?? 3_000
  const timeoutMs = opts.timeoutMs ?? 20_000
  // Everything about one watched project; replaced as a whole on start/stop,
  // so an answer that arrives late can only touch its own (stale) run.
  let run: { projectId: string; projectPath: string; cursor: number; busy: boolean } | null = null
  let timer: unknown = null
  let offs: Array<() => void> = []
  let lastPoll = 0

  async function poll(): Promise<void> {
    const current = run
    if (!current || current.busy) return
    current.busy = true
    lastPoll = env.now()
    try {
      const r = (await withTimeout(
        opts.invoke("get_external_changes", { projectPath: current.projectPath, since: current.cursor }),
        timeoutMs,
      )) as Answer
      if (run !== current) return
      current.cursor = r.seq
      const paths = [...new Set(r.changes.map((c) => c.path))]
      if (paths.length === 0 && !r.gap) return
      await opts.refresh({ projectId: current.projectId, projectPath: current.projectPath, paths, full: r.gap === true })
    } catch (err) {
      console.warn("[wiki-end] could not check for outside changes:", err)
    } finally {
      current.busy = false
    }
  }

  const soon = () => {
    if (env.isVisible() && env.now() - lastPoll >= minGap) void poll()
  }

  function stop(): void {
    run = null
    if (timer !== null) env.clearInterval(timer)
    timer = null
    offs.forEach((off) => off())
    offs = []
  }

  async function start(projectId: string, projectPath: string): Promise<void> {
    stop()
    const pending = { projectId, projectPath, cursor: 0, busy: true }
    run = pending
    try {
      const r = (await withTimeout(opts.invoke("get_external_changes", { projectPath, since: null }), timeoutMs)) as Answer
      if (run !== pending) return
      pending.cursor = r.seq
    } catch (err) {
      if (run === pending) run = null
      console.warn("[wiki-end] outside-change checks are off for this visit:", err)
      return
    } finally {
      pending.busy = false
    }
    timer = env.setInterval(() => {
      if (env.isVisible()) void poll()
    }, opts.intervalMs ?? POLL_INTERVAL_MS)
    offs = [env.on("visibilitychange", soon), env.on("focus", soon)]
  }

  return { start, stop, poll }
}
