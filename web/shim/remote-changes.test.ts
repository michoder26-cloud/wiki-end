import { describe, expect, it, vi } from "vitest"
import { createRemoteChangeWatcher, type RemoteRefresh } from "./remote-changes"

type Answer = { seq: number; gap?: boolean; changes: Array<{ path: string; kind: string; at: number }> }

function setup(responses: Array<Answer | Promise<Answer>>) {
  const invoke = vi.fn(async (_cmd: string, _args: Record<string, unknown>) => (await (responses.shift() ?? { seq: 99, changes: [] })) as Answer)
  const refresh = vi.fn(async (_r: RemoteRefresh) => {})
  let visible = true
  const listeners: Record<string, Array<() => void>> = {}
  let tick: () => void = () => {}
  const env = {
    isVisible: () => visible,
    on: (name: string, fn: () => void) => {
      ;(listeners[name] ??= []).push(fn)
      return () => {
        listeners[name] = (listeners[name] ?? []).filter((f) => f !== fn)
      }
    },
    setInterval: (fn: () => void) => {
      tick = fn
      return 1
    },
    clearInterval: vi.fn(),
    now: () => 1000,
  }
  const watcher = createRemoteChangeWatcher({ invoke, refresh, env, minGapMs: 0, timeoutMs: 50 })
  return { invoke, refresh, watcher, env, fire: (n: string) => listeners[n]?.forEach((f) => f()), tick: () => tick(), setVisible: (v: boolean) => (visible = v) }
}

describe("remote change watcher", () => {
  it("takes a cursor on start, then asks the app to refresh the changed pages", async () => {
    const t = setup([{ seq: 5, changes: [] }, { seq: 7, changes: [{ path: "wiki/a.md", kind: "created", at: 10 }, { path: "wiki/a.md", kind: "modified", at: 11 }, { path: "wiki/b.md", kind: "modified", at: 12 }] }])
    await t.watcher.start("proj-1", "/projects/wiki")
    expect(t.invoke).toHaveBeenLastCalledWith("get_external_changes", { projectPath: "/projects/wiki", since: null })
    await t.watcher.poll()
    expect(t.invoke).toHaveBeenLastCalledWith("get_external_changes", { projectPath: "/projects/wiki", since: 5 })
    expect(t.refresh).toHaveBeenCalledWith({ projectId: "proj-1", projectPath: "/projects/wiki", paths: ["wiki/a.md", "wiki/b.md"], full: false })
    await t.watcher.poll()
    expect(t.invoke).toHaveBeenLastCalledWith("get_external_changes", { projectPath: "/projects/wiki", since: 7 })
    expect(t.refresh).toHaveBeenCalledTimes(1)
  })
  it("a gap asks for a full refresh", async () => {
    const t = setup([{ seq: 1, changes: [] }, { seq: 900, gap: true, changes: [] }])
    await t.watcher.start("p", "/projects/wiki")
    await t.watcher.poll()
    expect(t.refresh).toHaveBeenCalledWith({ projectId: "p", projectPath: "/projects/wiki", paths: [], full: true })
  })
  it("polls on the timer only while the tab is visible, and right away when it comes back", async () => {
    const t = setup([{ seq: 1, changes: [] }])
    await t.watcher.start("p", "/projects/wiki")
    const calls = t.invoke.mock.calls.length
    t.setVisible(false)
    t.tick()
    await Promise.resolve()
    expect(t.invoke.mock.calls.length).toBe(calls)
    t.setVisible(true)
    t.fire("visibilitychange")
    await vi.waitFor(() => expect(t.invoke.mock.calls.length).toBe(calls + 1))
  })
  it("stop ends polling and ignores late answers", async () => {
    const t = setup([{ seq: 1, changes: [] }])
    await t.watcher.start("p", "/projects/wiki")
    t.watcher.stop()
    expect(t.env.clearInterval).toHaveBeenCalled()
    await t.watcher.poll()
    expect(t.refresh).not.toHaveBeenCalled()
  })
  it("a check that never answers does not block later checks", async () => {
    const t = setup([{ seq: 1, changes: [] }, new Promise<Answer>(() => {}), { seq: 2, changes: [{ path: "wiki/x.md", kind: "created", at: 1 }] }])
    await t.watcher.start("p", "/projects/wiki")
    await t.watcher.poll()
    await t.watcher.poll()
    expect(t.refresh).toHaveBeenCalledTimes(1)
  })
  it("a restart while a check is running starts clean", async () => {
    let release: (a: Answer) => void = () => {}
    const t = setup([{ seq: 1, changes: [] }, new Promise<Answer>((r) => (release = r)), { seq: 10, changes: [] }, { seq: 11, changes: [{ path: "wiki/n.md", kind: "created", at: 1 }] }])
    await t.watcher.start("p", "/projects/wiki")
    const hung = t.watcher.poll()
    await t.watcher.start("q", "/projects/other")
    await t.watcher.poll()
    release({ seq: 3, changes: [{ path: "wiki/old.md", kind: "created", at: 1 }] })
    await hung
    expect(t.refresh).toHaveBeenCalledTimes(1)
    expect(t.refresh).toHaveBeenCalledWith(expect.objectContaining({ projectId: "q", paths: ["wiki/n.md"] }))
  })
  it("a failed check is not fatal", async () => {
    const t = setup([{ seq: 1, changes: [] }])
    await t.watcher.start("p", "/projects/wiki")
    t.invoke.mockRejectedValueOnce("Network error")
    await expect(t.watcher.poll()).resolves.toBeUndefined()
  })
})
