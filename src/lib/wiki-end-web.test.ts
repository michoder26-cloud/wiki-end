import { afterEach, describe, expect, it, vi } from "vitest"
import { IS_WIKI_END_WEB, networkErrorHint, signOut } from "./wiki-end-web"

describe("wiki-end web flag", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is off outside the web build (desktop and tests)", () => {
    expect(IS_WIKI_END_WEB).toBe(false)
  })

  it("signOut posts /logout from this page, then goes to the sign-in page", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    expect(await signOut()).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith("/logout", { method: "POST", credentials: "same-origin", redirect: "manual" })
    expect(assign).toHaveBeenCalledWith("/login")
  })

  it("reports a failure and stays on the page (the session would still be valid)", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))))
    expect(await signOut()).toBe(false)
    vi.stubGlobal("fetch", vi.fn(async () => new Response("refused", { status: 403 })))
    expect(await signOut()).toBe(false)
    expect(assign).not.toHaveBeenCalled()
  })

  it("adds a browser (CORS) hint to network errors only in the web build", () => {
    expect(networkErrorHint(false)).toBe("")
    const hint = networkErrorHint(true)
    expect(hint).toMatch(/^ /)
    expect(hint).toContain("CORS")
    expect(networkErrorHint()).toBe("")
  })
})
