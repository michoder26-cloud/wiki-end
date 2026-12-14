// web_search is registered in the Durable Object's command table and checks
// its arguments (external_search.rs:20-24). Nothing here reaches the network:
// every case fails or returns before a request is made.
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

type Stub = DurableObjectStub<import("../src/store").WikiStore>
const fresh = () => env.WIKI.getByName(`ws-${crypto.randomUUID()}`) as unknown as Stub

type Result = { ok: true; result: unknown } | { ok: false; error: string }
const run = (s: Stub, args: Record<string, unknown>) => s.invoke("web_search", args) as Promise<Result>

describe("web_search in the Durable Object", () => {
  it("is a known command and answers provider none with the Rust error", async () => {
    const r = await run(fresh(), { query: "rust", config: { provider: "none", apiKey: "" }, maxResults: 5 })
    expect(r).toEqual({ ok: false, error: "Web search provider is not configured." })
  })

  it("returns [] for a blank query", async () => {
    expect(await run(fresh(), { query: "   ", config: { provider: "tavily", apiKey: "k" } })).toEqual({ ok: true, result: [] })
  })

  it("rejects bad arguments with the invalid-args message", async () => {
    const s = fresh()
    const err = async (args: Record<string, unknown>) => {
      const r = await run(s, args)
      expect(r.ok).toBe(false)
      return (r as { error: string }).error
    }
    expect(await err({ config: { provider: "tavily" } })).toMatch(/^invalid args `query` for command `web_search`/)
    expect(await err({ query: "q" })).toMatch(/^invalid args `config` for command `web_search`/)
    expect(await err({ query: "q", config: { provider: "tavily", apiKey: "k" }, maxResults: -3 })).toMatch(
      /^invalid args `maxResults` for command `web_search`/,
    )
  })

  it("explains that Cloudflare cannot reach a SearXNG on the owner's own network", async () => {
    const r = await run(fresh(), { query: "q", config: { provider: "searxng", apiKey: "", searXngUrl: "http://192.168.1.20:8888" } })
    expect(r.ok).toBe(false)
    expect((r as { error: string }).error).toMatch(/^Network error reaching SearXNG: 192\.168\.1\.20 is on your own computer or home network/)
  })

  it("needs an API key for keyed providers", async () => {
    expect(await run(fresh(), { query: "q", config: { provider: "brave", apiKey: "" } })).toEqual({
      ok: false,
      error: "Brave web.search requires an API key in Settings.",
    })
  })
})
