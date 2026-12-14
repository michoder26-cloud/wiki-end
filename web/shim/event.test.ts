import { beforeEach, describe, expect, it, vi } from "vitest"
import { emit, emitTo, listen, once, __resetEventShimForTests } from "./event"

describe("event shim (in-memory bus)", () => {
  beforeEach(() => {
    __resetEventShimForTests()
  })

  it("listen() resolves an unlisten function and delivers {event, id, payload}", async () => {
    const cb = vi.fn()
    const unlisten = await listen<{ n: number }>("file-sync://changed", cb)
    expect(typeof unlisten).toBe("function")
    await emit("file-sync://changed", { n: 1 })
    expect(cb).toHaveBeenCalledTimes(1)
    const evt = cb.mock.calls[0][0]
    expect(evt.event).toBe("file-sync://changed")
    expect(evt.payload).toEqual({ n: 1 })
    expect(typeof evt.id).toBe("number")
  })

  it("only delivers to listeners of the same event name", async () => {
    const a = vi.fn()
    const b = vi.fn()
    await listen("a", a)
    await listen("b", b)
    await emit("a", 1)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
  })

  it("unlisten stops delivery and is safe to call twice", async () => {
    const cb = vi.fn()
    const unlisten = await listen("x", cb)
    unlisten()
    unlisten()
    await emit("x", 1)
    expect(cb).not.toHaveBeenCalled()
  })

  it("gives every listener its own id", async () => {
    const ids: number[] = []
    await listen("x", (e) => ids.push(e.id))
    await listen("x", (e) => ids.push(e.id))
    await emit("x")
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })

  it("once() fires a single time", async () => {
    const cb = vi.fn()
    await once("x", cb)
    await emit("x", 1)
    await emit("x", 2)
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb.mock.calls[0][0].payload).toBe(1)
  })

  it("a throwing listener does not stop the others", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    const ok = vi.fn()
    await listen("x", () => {
      throw new Error("boom")
    })
    await listen("x", ok)
    await expect(emit("x", 1)).resolves.toBeUndefined()
    expect(ok).toHaveBeenCalledTimes(1)
    err.mockRestore()
  })

  it("a listener that unlistens itself during emit does not break the loop", async () => {
    const second = vi.fn()
    let un: () => void = () => {}
    un = await listen("x", () => un())
    await listen("x", second)
    await emit("x")
    await emit("x")
    expect(second).toHaveBeenCalledTimes(2)
  })

  it("emitTo() delivers like emit()", async () => {
    const cb = vi.fn()
    await listen("x", cb)
    await emitTo("main", "x", 7)
    expect(cb.mock.calls[0][0].payload).toBe(7)
  })
})
