import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LazyStore, Store, getStore, load, __resetStoreShimForTests } from "./store"

class MemoryStorage {
  data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, String(value))
  }
  removeItem(key: string): void {
    this.data.delete(key)
  }
  clear(): void {
    this.data.clear()
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null
  }
  get length(): number {
    return this.data.size
  }
}

describe("store shim (localStorage-backed plugin-store)", () => {
  let storage: MemoryStorage

  beforeEach(() => {
    __resetStoreShimForTests()
    storage = new MemoryStorage()
    vi.stubGlobal("localStorage", storage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("persists set() under the namespaced key wiki-end:<name> as JSON", async () => {
    const store = await load("app-state.json", { autoSave: true, defaults: {} })
    await store.set("lastProject", { id: "", name: "wiki", path: "/projects/wiki" })
    expect(JSON.parse(storage.getItem("wiki-end:app-state.json")!)).toEqual({
      lastProject: { id: "", name: "wiki", path: "/projects/wiki" },
    })
  })

  it("get() resolves undefined for a missing key", async () => {
    const store = await load("app-state.json", { defaults: {} })
    await expect(store.get("nope")).resolves.toBeUndefined()
  })

  it("round-trips through JSON (no shared references, Dates become strings)", async () => {
    const store = await load("app-state.json", { defaults: {} })
    const value = { list: [1, 2], when: new Date("2026-12-14T00:00:00.000Z") }
    await store.set("k", value)
    value.list.push(3)
    const got = await store.get<{ list: number[]; when: string }>("k")
    expect(got).toEqual({ list: [1, 2], when: "2026-12-14T00:00:00.000Z" })
    got!.list.push(99)
    expect(await store.get("k")).toEqual({ list: [1, 2], when: "2026-12-14T00:00:00.000Z" })
  })

  it("reads what a previous page load saved", async () => {
    storage.setItem("wiki-end:app-state.json", JSON.stringify({ language: "de" }))
    const store = await load("app-state.json", { defaults: {} })
    await expect(store.get("language")).resolves.toBe("de")
  })

  it("honours defaults for keys that were never saved, saved values win", async () => {
    storage.setItem("wiki-end:s.json", JSON.stringify({ a: "saved" }))
    const store = await load("s.json", { defaults: { a: "default", b: 2 } })
    await expect(store.get("a")).resolves.toBe("saved")
    await expect(store.get("b")).resolves.toBe(2)
  })

  it("has/delete/keys/values/entries/length/clear behave like the plugin", async () => {
    const store = await load("s.json", { defaults: {} })
    await store.set("a", 1)
    await store.set("b", "two")
    expect(await store.has("a")).toBe(true)
    expect(await store.has("zzz")).toBe(false)
    expect(await store.keys()).toEqual(["a", "b"])
    expect(await store.values()).toEqual([1, "two"])
    expect(await store.entries()).toEqual([["a", 1], ["b", "two"]])
    expect(await store.length()).toBe(2)
    expect(await store.delete("a")).toBe(true)
    expect(await store.delete("a")).toBe(false)
    expect(await store.keys()).toEqual(["b"])
    expect(JSON.parse(storage.getItem("wiki-end:s.json")!)).toEqual({ b: "two" })
    await store.clear()
    expect(await store.length()).toBe(0)
    expect(JSON.parse(storage.getItem("wiki-end:s.json")!)).toEqual({})
  })

  it("reset() goes back to the defaults", async () => {
    const store = await load("s.json", { defaults: { a: 1 } })
    await store.set("a", 5)
    await store.set("b", 6)
    await store.reset()
    expect(await store.entries()).toEqual([["a", 1]])
  })

  it("returns the same store for repeated load() calls of one name", async () => {
    const a = await load("app-state.json", { autoSave: true, defaults: {} })
    const b = await load("app-state.json", { autoSave: true, defaults: {} })
    await a.set("x", 1)
    await expect(b.get("x")).resolves.toBe(1)
    await expect(getStore("app-state.json")).resolves.toBe(a)
    await expect(getStore("other.json")).resolves.toBeNull()
  })

  it("keeps stores with different names apart", async () => {
    const a = await load("a.json", { defaults: {} })
    const b = await load("b.json", { defaults: {} })
    await a.set("k", "A")
    await expect(b.get("k")).resolves.toBeUndefined()
  })

  it("autoSave:false writes only on save(); reload() re-reads storage", async () => {
    const store = await load("manual.json", { autoSave: false, defaults: {} })
    await store.set("k", 1)
    expect(storage.getItem("wiki-end:manual.json")).toBeNull()
    await store.save()
    expect(JSON.parse(storage.getItem("wiki-end:manual.json")!)).toEqual({ k: 1 })
    storage.setItem("wiki-end:manual.json", JSON.stringify({ k: 2 }))
    await store.reload()
    await expect(store.get("k")).resolves.toBe(2)
  })

  it("treats corrupt saved JSON as empty instead of throwing", async () => {
    storage.setItem("wiki-end:bad.json", "{not json")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const store = await load("bad.json", { defaults: { a: 1 } })
    await expect(store.get("a")).resolves.toBe(1)
    warn.mockRestore()
  })

  it("still works in memory when localStorage is unavailable", async () => {
    vi.stubGlobal("localStorage", undefined)
    const store = await load("mem.json", { defaults: {} })
    await store.set("k", "v")
    await expect(store.get("k")).resolves.toBe("v")
  })

  it("rejects with a string when the browser refuses to save (quota)", async () => {
    const store = await load("q.json", { defaults: {} })
    storage.setItem = () => {
      throw new Error("QuotaExceededError")
    }
    const err = await store.set("big", "x").catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toContain("QuotaExceededError")
  })

  it("onKeyChange / onChange fire on change and can be unlistened", async () => {
    const store = await load("c.json", { defaults: {} })
    const keyCb = vi.fn()
    const anyCb = vi.fn()
    const unKey = await store.onKeyChange("a", keyCb)
    await store.onChange(anyCb)
    await store.set("a", 1)
    await store.set("b", 2)
    unKey()
    await store.set("a", 3)
    expect(keyCb).toHaveBeenCalledTimes(1)
    expect(keyCb).toHaveBeenCalledWith(1)
    expect(anyCb).toHaveBeenCalledWith("a", 1)
    expect(anyCb).toHaveBeenCalledWith("b", 2)
    expect(anyCb).toHaveBeenCalledWith("a", 3)
  })

  it("exports Store.load / Store.get and a LazyStore that loads on first use", async () => {
    const s = await Store.load("x.json")
    await s.set("k", 1)
    await expect(Store.get("x.json")).resolves.toBe(s)
    const lazy = new LazyStore("x.json")
    await expect(lazy.get("k")).resolves.toBe(1)
    await lazy.set("k", 2)
    await expect(s.get("k")).resolves.toBe(2)
  })
})
