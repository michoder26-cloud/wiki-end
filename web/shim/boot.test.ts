import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { boot, DEFAULT_PROJECT } from "./boot"
import { load, __resetStoreShimForTests } from "./store"

class MemoryStorage {
  data = new Map<string, string>()
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, v)
  }
  removeItem(k: string) {
    this.data.delete(k)
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

describe("boot: first visit lands in /projects/wiki", () => {
  let invoke: ReturnType<typeof vi.fn>
  let fetchMock: ReturnType<typeof vi.fn>
  let assign: ReturnType<typeof vi.fn>

  beforeEach(() => {
    __resetStoreShimForTests()
    vi.stubGlobal("localStorage", new MemoryStorage())
    assign = vi.fn()
    vi.stubGlobal("location", { pathname: "/", search: "", hash: "", assign })
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ authenticated: true }))
    invoke = vi.fn()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function lastProject() {
    const store = await load("app-state.json", { autoSave: true, defaults: {} })
    return store.get("lastProject")
  }

  it("creates the default project when it does not exist, then sets lastProject", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "file_exists") return false
      if (cmd === "create_project") return { name: "wiki", path: "/projects/wiki" }
      throw new Error(`unexpected ${cmd}`)
    })
    await expect(boot({ invoke, fetch: fetchMock })).resolves.toBe("ready")
    expect(invoke).toHaveBeenNthCalledWith(1, "file_exists", { path: "/projects/wiki" })
    expect(invoke).toHaveBeenNthCalledWith(2, "create_project", { name: "wiki", path: "/projects" })
    expect(await lastProject()).toEqual({ id: "", name: "wiki", path: "/projects/wiki" })
    expect(DEFAULT_PROJECT).toEqual({ id: "", name: "wiki", path: "/projects/wiki" })
  })

  it("does not create the project when it already exists", async () => {
    invoke.mockResolvedValue(true)
    await boot({ invoke, fetch: fetchMock })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith("file_exists", { path: "/projects/wiki" })
    expect(await lastProject()).toEqual(DEFAULT_PROJECT)
  })

  it("leaves an existing lastProject alone and calls nothing", async () => {
    const store = await load("app-state.json", { autoSave: true, defaults: {} })
    await store.set("lastProject", { id: "u1", name: "notes", path: "/projects/notes" })
    await boot({ invoke, fetch: fetchMock })
    expect(invoke).not.toHaveBeenCalled()
    expect(await lastProject()).toEqual({ id: "u1", name: "notes", path: "/projects/notes" })
  })

  it("runs only on the first visit, so removing the project later is respected", async () => {
    invoke.mockResolvedValue(true)
    await boot({ invoke, fetch: fetchMock })
    const store = await load("app-state.json", { autoSave: true, defaults: {} })
    await store.delete("lastProject")
    invoke.mockClear()
    await boot({ invoke, fetch: fetchMock })
    expect(invoke).not.toHaveBeenCalled()
    expect(await lastProject()).toBeUndefined()
  })

  it("tries again on the next visit when creating the project failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "file_exists") return false
      throw "Directory already exists: '/projects/wiki'"
    })
    await expect(boot({ invoke, fetch: fetchMock })).resolves.toBe("ready")
    expect(await lastProject()).toBeUndefined()
    invoke.mockReset()
    invoke.mockImplementation(async (cmd: string) => (cmd === "file_exists" ? true : null))
    await boot({ invoke, fetch: fetchMock })
    expect(await lastProject()).toEqual(DEFAULT_PROJECT)
    warn.mockRestore()
  })

  it("sends a signed-out visitor to /login and does not start the app", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ authenticated: false }))
    await expect(boot({ invoke, fetch: fetchMock })).resolves.toBe("redirect")
    expect(assign).toHaveBeenCalledWith(`/login?next=${encodeURIComponent("/")}`)
    expect(invoke).not.toHaveBeenCalled()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/session")
    expect(new Headers(init.headers).get("x-wiki-end")).toBe("1")
  })

  it("stops when a command reports 'Not signed in'", async () => {
    invoke.mockRejectedValue("Not signed in")
    await expect(boot({ invoke, fetch: fetchMock })).resolves.toBe("redirect")
  })

  it("still starts the app when the session check cannot reach the server", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"))
    invoke.mockRejectedValue("Network error")
    await expect(boot({ invoke, fetch: fetchMock })).resolves.toBe("ready")
    warn.mockRestore()
  })
})
