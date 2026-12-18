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

describe("web-only settings and remote MCP", () => {
  it("hides the desktop-only settings categories on the web only", async () => {
    const { visibleSettingsCategories } = await import("./wiki-end-web")
    const all = [{ id: "general" }, { id: "llm" }, { id: "network" }, { id: "scheduled-import" }, { id: "source-watch" }, { id: "about" }]
    expect(visibleSettingsCategories(all, true).map((c) => c.id)).toEqual(["llm", "source-watch", "about"])
    expect(visibleSettingsCategories(all, false)).toEqual(all)
  })

  it("builds the remote MCP address and the Claude Code and Codex commands (for every folder on the machine) from the site origin", async () => {
    const { remoteMcpInfo } = await import("./wiki-end-web")
    expect(remoteMcpInfo("https://wiki.example.test")).toEqual({
      url: "https://wiki.example.test/mcp",
      claudeCodeCommand: "claude mcp add --scope user --transport http wiki-end https://wiki.example.test/mcp",
      codexCommand: "codex mcp add wiki-end --url https://wiki.example.test/mcp",
      codexLoginCommand: "codex mcp login wiki-end",
      geminiCommand: "gemini mcp add --transport http --scope user wiki-end https://wiki.example.test/mcp",
      genericConfig: '{ "mcpServers": { "wiki-end": { "url": "https://wiki.example.test/mcp" } } }',
    })
    expect(remoteMcpInfo("https://wiki.example.test/").url).toBe("https://wiki.example.test/mcp")
  })
})

describe("AI providers that run local programs", () => {
  it("drops the Claude Code and Codex CLI providers on the web only", async () => {
    const { webUsableProviders } = await import("./wiki-end-web")
    const presets = [{ provider: "anthropic" }, { provider: "claude-code" }, { provider: "codex-cli" }, { provider: "custom" }]
    expect(webUsableProviders(presets, true).map((p) => p.provider)).toEqual(["anthropic", "custom"])
    expect(webUsableProviders(presets, false)).toEqual(presets)
  })
})
