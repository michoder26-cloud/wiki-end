import { afterEach, describe, expect, it, vi } from "vitest"
import { fetch as shimFetch } from "./http"
import { openPath, openUrl, revealItemInDir } from "./opener"
import { disable, enable, isEnabled } from "./autostart"
import { getCurrentWindow } from "./window"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("http shim", () => {
  it("calls the browser fetch without Tauri-only options", async () => {
    const native = vi.fn().mockResolvedValue(new Response("ok"))
    vi.stubGlobal("fetch", native)
    const signal = new AbortController().signal
    await shimFetch("https://api.example.com/v1/chat", {
      method: "POST",
      headers: { authorization: "Bearer x" },
      body: "{}",
      signal,
      danger: { acceptInvalidCerts: true, acceptInvalidHostnames: false },
      proxy: { all: "http://proxy:8080" },
      connectTimeout: 5000,
      maxRedirections: 3,
    } as RequestInit)
    expect(native).toHaveBeenCalledTimes(1)
    const [url, init] = native.mock.calls[0]
    expect(url).toBe("https://api.example.com/v1/chat")
    expect(init).toEqual({ method: "POST", headers: { authorization: "Bearer x" }, body: "{}", signal })
  })

  it("works without init", async () => {
    const native = vi.fn().mockResolvedValue(new Response("ok"))
    vi.stubGlobal("fetch", native)
    await shimFetch("https://example.com")
    expect(native).toHaveBeenCalledWith("https://example.com", undefined)
  })
})

describe("opener shim", () => {
  it("openUrl opens a new tab without opener access", async () => {
    const open = vi.fn()
    vi.stubGlobal("open", open)
    await openUrl("https://github.com/nashsu/llm_wiki")
    expect(open).toHaveBeenCalledWith("https://github.com/nashsu/llm_wiki", "_blank", "noopener")
  })

  it("openUrl opens only web, mail and phone links, like Tauri's opener:default", async () => {
    const open = vi.fn()
    vi.stubGlobal("open", open)
    for (const ok of ["http://example.com/a", "https://example.com", "mailto:a@example.com", "tel:+431234"]) await openUrl(ok)
    expect(open).toHaveBeenCalledTimes(4)
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,<script>x</script>", "file:///etc/passwd", "vbscript:x", "/api/file?path=x", "not a url"]) {
      await expect(openUrl(bad), bad).rejects.toMatch(/not allowed/i)
    }
    expect(open).toHaveBeenCalledTimes(4)
  })

  it("openPath opens the file through /api/file", async () => {
    const open = vi.fn()
    vi.stubGlobal("open", open)
    await openPath("/projects/wiki/raw/sources/a.pdf")
    expect(open).toHaveBeenCalledWith(
      `/api/file?path=${encodeURIComponent("/projects/wiki/raw/sources/a.pdf")}`,
      "_blank",
      "noopener",
    )
  })

  it("revealItemInDir is a no-op", async () => {
    await expect(revealItemInDir("/projects/wiki")).resolves.toBeUndefined()
  })
})

describe("autostart shim", () => {
  it("is always off and enable/disable do nothing", async () => {
    await expect(enable()).resolves.toBeUndefined()
    await expect(disable()).resolves.toBeUndefined()
    await expect(isEnabled()).resolves.toBe(false)
  })
})

describe("window shim", () => {
  it("getCurrentWindow() returns a stub whose theme calls resolve", async () => {
    const win = getCurrentWindow()
    await expect(win.setTheme("dark")).resolves.toBeUndefined()
    await expect(win.setBackgroundColor("#27282b")).resolves.toBeUndefined()
    await expect(win.theme()).resolves.toBeNull()
    expect(getCurrentWindow()).toBe(win)
  })

  it("does not pretend to be Tauri", () => {
    expect("__TAURI_INTERNALS__" in globalThis).toBe(false)
  })
})
