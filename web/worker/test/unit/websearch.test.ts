// web_search (src-tauri/src/commands/external_search.rs + agent/tools.rs
// run_web_search, lines ~1281-1327 and 1723-2186). Every provider runs against
// a fake fetch, so these tests never touch the network.
import { describe, expect, it } from "vitest"
import {
  MAX_RESPONSE_BYTES,
  parseWebSearchArgs,
  webSearch,
  type FetchFn,
  type WebSearchConfig,
} from "../../src/websearch"

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  redirect: string | undefined
  signal: AbortSignal | undefined
}

type Reply = Response | ((call: Call) => Response | Promise<Response>)

/** A fetch that records each request and answers from a queue. */
function fakeFetch(...replies: Reply[]): FetchFn & { calls: Call[] } {
  const calls: Call[] = []
  const fn = (async (url: string, init: RequestInit = {}) => {
    const headers: Record<string, string> = {}
    new Headers(init.headers).forEach((v, k) => (headers[k] = v))
    const raw = init.body
    const call: Call = {
      url,
      method: init.method ?? "GET",
      headers,
      body: typeof raw === "string" ? JSON.parse(raw) : raw ?? null,
      redirect: init.redirect,
      signal: init.signal ?? undefined,
    }
    calls.push(call)
    const next = replies.shift()
    if (!next) throw new Error("unexpected extra request")
    return typeof next === "function" ? next(call) : next
  }) as FetchFn & { calls: Call[] }
  fn.calls = calls
  return fn
}

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } })
const text = (body: string, status = 200) => new Response(body, { status })
const cfg = (c: Partial<WebSearchConfig> & { provider: string }): WebSearchConfig => ({ apiKey: "", ...c })

async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    expect(typeof e).toBe("string")
    return e as string
  }
  throw new Error("expected the search to fail")
}

describe("run_web_search top level (tools.rs:1281-1320)", () => {
  it("returns [] for an empty or blank query without any request", async () => {
    const f = fakeFetch()
    expect(await webSearch("", cfg({ provider: "tavily", apiKey: "k" }), 10, f)).toEqual([])
    expect(await webSearch("   \n", cfg({ provider: "tavily", apiKey: "k" }), 10, f)).toEqual([])
    expect(f.calls).toHaveLength(0)
  })

  it("refuses provider none or blank", async () => {
    const f = fakeFetch()
    for (const provider of ["none", "", "  NONE "]) {
      expect(await failure(webSearch("q", cfg({ provider }), 10, f))).toBe("Web search provider is not configured.")
    }
    expect(f.calls).toHaveLength(0)
  })

  it("refuses unknown providers with the lowercased name", async () => {
    expect(await failure(webSearch("q", cfg({ provider: " Google " }), 10, fakeFetch()))).toBe(
      "Web search provider 'google' is not supported by the Rust Agent yet",
    )
  })

  it("matches the provider name case-insensitively and trims the query it sends", async () => {
    const f = fakeFetch(json({ results: [] }))
    await webSearch("  hello world  ", cfg({ provider: " TaVily ", apiKey: "tv-key" }), 5, f)
    expect((f.calls[0].body as { query: string }).query).toBe("hello world")
  })
})

describe("Tavily (tools.rs:1830-1858)", () => {
  it("POSTs the exact body and maps results", async () => {
    const f = fakeFetch(
      json({
        results: [
          { title: "One", url: "https://www.example.com/a", content: "first" },
          { title: "Two", url: "https://docs.example.org/b", content: "   " },
        ],
      }),
    )
    const out = await webSearch("rust async", cfg({ provider: "tavily", apiKey: "  tv-secret  " }), 7, f)
    expect(f.calls).toHaveLength(1)
    const c = f.calls[0]
    expect(c.url).toBe("https://api.tavily.com/search")
    expect(c.method).toBe("POST")
    expect(c.headers["content-type"]).toBe("application/json")
    expect(c.headers.accept).toBeUndefined()
    expect(c.body).toEqual({
      api_key: "tv-secret",
      query: "rust async",
      max_results: 7,
      search_depth: "advanced",
      include_answer: false,
    })
    expect(out).toEqual([
      { title: "One", url: "https://www.example.com/a", snippet: "first", source: "example.com" },
      { title: "Two", url: "https://docs.example.org/b", snippet: "", source: "docs.example.org" },
    ])
  })

  it("needs an API key", async () => {
    const f = fakeFetch()
    expect(await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "  " }), 10, f))).toBe(
      "Tavily web.search requires an API key in Settings.",
    )
    expect(f.calls).toHaveLength(0)
  })

  it("clamps the result count to 1-20", async () => {
    const f = fakeFetch(json({ results: [] }), json({ results: [] }))
    await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 0, f)
    await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 500, f)
    expect((f.calls[0].body as { max_results: number }).max_results).toBe(1)
    expect((f.calls[1].body as { max_results: number }).max_results).toBe(20)
  })

  it("reports HTTP errors with the status text and 300 characters of the body", async () => {
    const long = "x".repeat(400)
    const msg = await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 10, fakeFetch(text(long, 401))))
    expect(msg).toBe(`Tavily search failed (401 Unauthorized): ${"x".repeat(300)}...`)
  })

  it("reports invalid JSON and an error field", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 10, fakeFetch(text("<html>"))))).toBe(
      "Tavily returned invalid JSON: <html>",
    )
    expect(
      await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 10, fakeFetch(json({ error: "quota used" })))),
    ).toBe("Tavily search failed: quota used")
  })

  it("does not treat a message field as an error (tools.rs non_brave_message test)", async () => {
    expect(await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 10, fakeFetch(json({ message: "FYI", results: [] })))).toEqual(
      [],
    )
  })

  it("uses an unknown-status label like the http crate", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 10, fakeFetch(text("", 599))))).toBe(
      "Tavily search failed (599 <unknown status code>): ",
    )
  })
})

describe("SerpApi (tools.rs:1984-2018)", () => {
  it("GETs with the engine, + for spaces and the encoded key", async () => {
    const f = fakeFetch(json({ organic_results: [{ title: "T", link: "https://serp.example/x", snippet: "s" }] }))
    const out = await webSearch("煤矿 safety", cfg({ provider: "serpapi", apiKey: "a/b+c", serpApiEngine: "google_news" }), 3, f)
    expect(f.calls[0].url).toBe(
      "https://serpapi.com/search?engine=google_news&q=%E7%85%A4%E7%9F%BF+safety&api_key=a%2Fb%2Bc&num=3",
    )
    expect(f.calls[0].method).toBe("GET")
    expect(f.calls[0].headers.accept).toBe("application/json")
    expect(out).toEqual([{ title: "T", url: "https://serp.example/x", snippet: "s", source: "serp.example" }])
  })

  it("defaults the engine to google and takes the first result list present", async () => {
    const f = fakeFetch(
      json({
        news_results: [{ title: "News", link: "https://n.example/1" }],
        images_results: [{ title: "Img", original: "https://i.example/1" }],
      }),
      json({ videos_results: [{ title: "Vid", thumbnail: "https://v.example/t.jpg" }] }),
      json({ shopping_results: "not a list" }),
    )
    const first = await webSearch("q", cfg({ provider: "serpapi", apiKey: "k" }), 10, f)
    expect(f.calls[0].url).toContain("engine=google&")
    expect(first.map((r) => r.title)).toEqual(["News"])
    const second = await webSearch("q", cfg({ provider: "serpapi", apiKey: "k" }), 10, f)
    expect(second).toEqual([{ title: "Vid", url: "https://v.example/t.jpg", snippet: "", source: "v.example" }])
    expect(await webSearch("q", cfg({ provider: "serpapi", apiKey: "k" }), 10, f)).toEqual([])
  })

  it("never puts the API key into an error message", async () => {
    const key = "serp-SECRET-123456"
    const f = fakeFetch(text(`Invalid API key: ${key}. See https://serpapi.com/manage-api-key?api_key=${key}`, 401))
    const msg = await failure(webSearch("q", cfg({ provider: "serpapi", apiKey: key }), 10, f))
    expect(msg.startsWith("SerpApi search failed (401 Unauthorized): Invalid API key: ")).toBe(true)
    expect(msg).not.toContain(key)
    expect(msg).toContain("[hidden]")
  })
})

describe("SearXNG (tools.rs:1776-1828, 2161-2175)", () => {
  it("adds https://, appends /search and encodes categories", async () => {
    const f = fakeFetch(json({ results: [{ title: "S", url: "https://s.example/1", content: "c" }] }))
    const out = await webSearch(
      "a&b c",
      cfg({ provider: "searxng", searXngUrl: "  searx.example.org/  ", searXngCategories: ["general", "social media"] }),
      10,
      f,
    )
    expect(f.calls[0].url).toBe("https://searx.example.org/search?q=a%26b+c&format=json&categories=general%2Csocial+media")
    expect(f.calls[0].method).toBe("GET")
    expect(f.calls[0].headers.accept).toBe("application/json")
    expect(f.calls[0].headers.authorization).toBeUndefined()
    expect(out).toEqual([{ title: "S", url: "https://s.example/1", snippet: "c", source: "s.example" }])
  })

  it("keeps http://, does not double /search, defaults categories to general", async () => {
    const f = fakeFetch(json({ results: [] }))
    await webSearch("q", cfg({ provider: "searxng", searXngUrl: "http://searx.example/search" }), 10, f)
    expect(f.calls[0].url).toBe("http://searx.example/search?q=q&format=json&categories=general")
  })

  it("takes the provider override (resolved())", async () => {
    const f = fakeFetch(json({ results: [] }))
    await webSearch(
      "q",
      cfg({ provider: "searxng", searXngUrl: "https://old.example", providerConfigs: { searxng: { searXngUrl: "https://search.example.com" } } }),
      10,
      f,
    )
    expect(f.calls[0].url.startsWith("https://search.example.com/search?")).toBe(true)
  })

  it("needs a URL", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "searxng", searXngUrl: "  " }), 10, fakeFetch()))).toBe(
      "SearXNG URL is required for web.search",
    )
    expect(await failure(webSearch("q", cfg({ provider: "searxng" }), 10, fakeFetch()))).toBe("SearXNG URL is required for web.search")
  })

  it("takes at most the clamped count and reports HTTP errors", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ title: `r${i}`, url: `https://e.example/${i}` }))
    expect(await webSearch("q", cfg({ provider: "searxng", searXngUrl: "https://s.example" }), 3, fakeFetch(json({ results: many })))).toHaveLength(3)
    expect(
      await failure(webSearch("q", cfg({ provider: "searxng", searXngUrl: "https://s.example" }), 3, fakeFetch(text("rate limited", 429)))),
    ).toBe("SearXNG search failed (429 Too Many Requests): rate limited")
    expect(
      await failure(webSearch("q", cfg({ provider: "searxng", searXngUrl: "https://s.example" }), 3, fakeFetch(text("nope")))),
    ).toBe("SearXNG returned invalid JSON: nope")
  })
})

describe("Ollama Web Search (tools.rs:1860-1897)", () => {
  it("POSTs to ollama.com with a Bearer key by default", async () => {
    const f = fakeFetch(json({ results: [{ title: "O", url: "https://o.example/", content: "body" }] }))
    const out = await webSearch("q", cfg({ provider: "ollama", apiKey: " ol-key " }), 4, f)
    expect(f.calls[0].url).toBe("https://ollama.com/api/web_search")
    expect(f.calls[0].method).toBe("POST")
    expect(f.calls[0].headers.authorization).toBe("Bearer ol-key")
    expect(f.calls[0].headers.accept).toBe("application/json")
    expect(f.calls[0].body).toEqual({ query: "q", max_results: 4 })
    expect(out).toEqual([{ title: "O", url: "https://o.example/", snippet: "body", source: "o.example" }])
  })

  it("uses a custom URL without trailing slashes", async () => {
    const f = fakeFetch(json({ results: [] }))
    await webSearch("q", cfg({ provider: "ollama", apiKey: "k", ollamaUrl: "  https://my-ollama.example.net/// " }), 4, f)
    expect(f.calls[0].url).toBe("https://my-ollama.example.net/api/web_search")
  })

  it("needs a key", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "ollama" }), 4, fakeFetch()))).toBe(
      "Ollama web.search requires an API key in Settings.",
    )
  })

  it("reports errors under its display name", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "ollama", apiKey: "k" }), 4, fakeFetch(text("bad", 500))))).toBe(
      "Ollama Web Search search failed (500 Internal Server Error): bad",
    )
  })
})

describe("Brave (tools.rs:1899-1929, 2061-2066)", () => {
  it("GETs with the subscription token header", async () => {
    const f = fakeFetch(json({ web: { results: [{ title: "B", url: "https://b.example/x", description: "d" }] } }))
    const out = await webSearch("two words", cfg({ provider: "brave", apiKey: "br-key" }), 12, f)
    expect(f.calls[0].url).toBe("https://api.search.brave.com/res/v1/web/search?q=two+words&count=12")
    expect(f.calls[0].headers["x-subscription-token"]).toBe("br-key")
    expect(f.calls[0].headers.accept).toBe("application/json")
    expect(out).toEqual([{ title: "B", url: "https://b.example/x", snippet: "d", source: "b.example" }])
  })

  it("treats a message without web as an error, but not when web is present", async () => {
    expect(
      await failure(webSearch("q", cfg({ provider: "brave", apiKey: "k" }), 5, fakeFetch(json({ message: "invalid subscription token" })))),
    ).toBe("Brave Search search failed: invalid subscription token")
    expect(await webSearch("q", cfg({ provider: "brave", apiKey: "k" }), 5, fakeFetch(json({ message: "x", web: null })))).toEqual([])
    expect(await webSearch("q", cfg({ provider: "brave", apiKey: "k" }), 5, fakeFetch(json({})))).toEqual([])
  })
})

describe("Bocha (tools.rs:1931-1982, 2045-2060)", () => {
  it("POSTs the exact body and prefers summary over snippet", async () => {
    const f = fakeFetch(
      json({
        code: 200,
        data: {
          webPages: {
            value: [
              { name: "Summary result", url: "https://example.com/summary", snippet: "short", summary: "long summary" },
              { name: "Snippet result", url: "https://example.com/snippet", summary: null, snippet: "fallback snippet" },
              { url: "https://example.com/untitled" },
            ],
          },
        },
      }),
    )
    const out = await webSearch("q", cfg({ provider: "bocha", apiKey: "bc" }), 10, f)
    expect(f.calls[0].url).toBe("https://api.bocha.cn/v1/web-search")
    expect(f.calls[0].headers.authorization).toBe("Bearer bc")
    expect(f.calls[0].body).toEqual({ query: "q", freshness: "noLimit", summary: true, count: 10 })
    expect(out.map((r) => [r.title, r.snippet])).toEqual([
      ["Summary result", "long summary"],
      ["Snippet result", "fallback snippet"],
      ["Untitled", ""],
    ])
  })

  it("allows up to 50 results", async () => {
    const f = fakeFetch(json({ code: 200, data: {} }), json({ code: 200, data: {} }))
    await webSearch("q", cfg({ provider: "bocha", apiKey: "bc" }), 100, f)
    await webSearch("q", cfg({ provider: "bocha", apiKey: "bc" }), 0, f)
    expect((f.calls[0].body as { count: number }).count).toBe(50)
    expect((f.calls[1].body as { count: number }).count).toBe(1)
  })

  it("needs code 200", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "bocha", apiKey: "bc" }), 5, fakeFetch(json({ code: 401, msg: "invalid api key" }))))).toBe(
      "Bocha Search failed (code 401): invalid api key",
    )
    expect(await failure(webSearch("q", cfg({ provider: "bocha", apiKey: "bc" }), 5, fakeFetch(json({ msg: "  " }))))).toBe(
      "Bocha Search failed (code 0): unknown API error",
    )
  })
})

describe("Firecrawl (tools.rs:1723-1774, 2125-2148, 2177-2186)", () => {
  it("POSTs keyless to the default base and reads nested data.web", async () => {
    const f = fakeFetch(
      json({
        success: true,
        data: { web: [{ metadata: { title: "Nested", sourceURL: "https://example.com/nested", description: "from metadata" } }] },
      }),
    )
    const out = await webSearch("q", cfg({ provider: "firecrawl", apiKey: "top-level-key-not-used" }), 6, f)
    expect(f.calls[0].url).toBe("https://api.firecrawl.dev/v2/search")
    expect(f.calls[0].method).toBe("POST")
    expect(f.calls[0].headers.authorization).toBeUndefined()
    expect(f.calls[0].headers.accept).toBe("application/json")
    expect(f.calls[0].body).toEqual({ query: "q", limit: 6 })
    expect(out).toEqual([{ title: "Nested", url: "https://example.com/nested", snippet: "from metadata", source: "example.com" }])
  })

  it("uses the firecrawl override for base and key", async () => {
    const f = fakeFetch(json({ results: [{ title: "R", url: "https://r.example/", markdown: "md" }] }))
    const out = await webSearch(
      "q",
      cfg({ provider: "firecrawl", providerConfigs: { firecrawl: { baseUrl: "https://fc.example.com/", apiKey: " fc-key " } } }),
      6,
      f,
    )
    expect(f.calls[0].url).toBe("https://fc.example.com/v2/search")
    expect(f.calls[0].headers.authorization).toBe("Bearer fc-key")
    expect(out[0].snippet).toBe("md")
  })

  it("checks JSON before status and explains errors", async () => {
    expect(await failure(webSearch("q", cfg({ provider: "firecrawl" }), 6, fakeFetch(text("oops", 500))))).toBe(
      "Firecrawl search returned invalid JSON: oops",
    )
    expect(await failure(webSearch("q", cfg({ provider: "firecrawl" }), 6, fakeFetch(json({ success: false }))))).toBe(
      "Firecrawl search failed (200 OK)",
    )
    expect(await failure(webSearch("q", cfg({ provider: "firecrawl" }), 6, fakeFetch(json({ error: "Bad thing" }, 402))))).toBe(
      "Firecrawl search failed: Bad thing",
    )
    expect(
      await failure(
        webSearch("q", cfg({ provider: "firecrawl" }), 6, fakeFetch(json({ success: false, error: "Your IP address looks suspicious" }, 403))),
      ),
    ).toBe(
      "Firecrawl Search rejected this IP for key-free access. Add a Firecrawl API key in Settings or choose another Web Search provider.",
    )
  })
})

describe("item normalisation and limits (tools.rs:2075-2123, external_search.rs:60-63)", () => {
  it("applies the limit before dropping empty URLs", async () => {
    const results = [
      { title: "Missing", url: "", content: "no url" },
      { title: "Valid", url: "https://example.com", content: "ok" },
    ]
    expect(await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 1, fakeFetch(json({ results })))).toEqual([])
    expect(await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 10, fakeFetch(json({ results })))).toEqual([
      { title: "Valid", url: "https://example.com", snippet: "ok", source: "example.com" },
    ])
  })

  it("follows the field fallbacks and stops at a present non-string field", async () => {
    const results = [
      { link: "https://a.example", description: "desc" },
      { title: null, metadata: { title: "Meta" }, url: "https://b.example", summary: "sum" },
      { url: null, link: "https://c.example" },
      { metadata: { url: "https://d.example" }, snippet: 5, content: "ignored" },
      "not an object",
      { url: "   " },
    ]
    const out = await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 20, fakeFetch(json({ results })))
    expect(out).toEqual([
      { title: "Untitled", url: "https://a.example", snippet: "desc", source: "a.example" },
      { title: "Untitled", url: "https://b.example", snippet: "sum", source: "b.example" },
      { title: "Untitled", url: "https://d.example", snippet: "", source: "d.example" },
    ])
  })

  it("labels the source by host without www., else web", async () => {
    const results = [
      { url: "https://www.Example.COM/x" },
      { url: "mailto:someone@example.com" },
      { url: "not a url" },
      { url: "https://www.www.example.com/" },
    ]
    const out = await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 20, fakeFetch(json({ results })))
    expect(out.map((r) => r.source)).toEqual(["example.com", "web", "web", "www.example.com"])
  })
})

describe("safety", () => {
  it("refuses addresses on the owner's own computer or network before any request", async () => {
    for (const url of [
      "http://localhost:8888",
      "http://127.0.0.1:8080",
      "searx.local",
      "http://192.168.1.20",
      "http://10.0.0.5",
      "http://172.20.1.1",
      "http://100.100.1.1",
      "http://169.254.169.254",
      "http://[::1]:8080",
      "http://[fd00::1]",
      "http://0x7f.1",
      "http://nas",
    ]) {
      const f = fakeFetch()
      const msg = await failure(webSearch("q", cfg({ provider: "searxng", searXngUrl: url }), 5, f))
      expect(msg, url).toMatch(/^Network error reaching SearXNG: .* is on your own computer or home network/)
      expect(msg, url).toContain("Cloudflare")
      expect(f.calls, url).toHaveLength(0)
    }
    const f = fakeFetch()
    const msg = await failure(webSearch("q", cfg({ provider: "ollama", apiKey: "k", ollamaUrl: "http://localhost:11434" }), 5, f))
    expect(msg).toMatch(/^Network error reaching Ollama Web Search: localhost is on your own computer/)
    expect(f.calls).toHaveLength(0)
  })

  it("only allows http and https addresses", async () => {
    for (const [provider, extra] of [
      ["ollama", { apiKey: "k", ollamaUrl: "file:///etc/passwd" }],
      ["ollama", { apiKey: "k", ollamaUrl: "ollama.example.com" }],
      ["firecrawl", { providerConfigs: { firecrawl: { baseUrl: "ftp://fc.example.com" } } }],
    ] as const) {
      const f = fakeFetch()
      const msg = await failure(webSearch("q", cfg({ provider, ...extra }), 5, f))
      expect(msg).toMatch(/^Network error reaching (Ollama Web Search|Firecrawl Search): the address must start with http:\/\/ or https:\/\//)
      expect(f.calls).toHaveLength(0)
    }
  })

  it("asks fetch not to follow redirects on its own and passes a timeout signal", async () => {
    const f = fakeFetch(json({ results: [] }))
    await webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 5, f)
    expect(f.calls[0].redirect).toBe("manual")
    expect(f.calls[0].signal).toBeInstanceOf(AbortSignal)
  })

  it("follows a same-site redirect but never sends a key to another site", async () => {
    const same = fakeFetch(
      new Response(null, { status: 301, headers: { location: "/v2/search?x=1" } }),
      json({ results: [{ title: "after", url: "https://e.example/" }] }),
    )
    const out = await webSearch(
      "q",
      cfg({ provider: "firecrawl", providerConfigs: { firecrawl: { baseUrl: "https://fc.example.com", apiKey: "fc" } } }),
      5,
      same,
    )
    expect(out.map((r) => r.title)).toEqual(["after"])
    expect(same.calls[1].url).toBe("https://fc.example.com/v2/search?x=1")
    expect(same.calls[1].method).toBe("GET")
    expect(same.calls[1].body).toBeNull()

    const keep = fakeFetch(new Response(null, { status: 308, headers: { location: "https://api.tavily.com/v2" } }), json({ results: [] }))
    await webSearch("q", cfg({ provider: "tavily", apiKey: "tv" }), 5, keep)
    expect(keep.calls[1].method).toBe("POST")
    expect((keep.calls[1].body as { api_key: string }).api_key).toBe("tv")

    const away = fakeFetch(new Response(null, { status: 307, headers: { location: "https://evil.example/steal" } }))
    const msg = await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "tv-secret-key" }), 5, away))
    expect(msg).toBe(
      "Network error reaching Tavily: it sent wiki-end to another site (evil.example). wiki-end did not follow, so your API key stays with Tavily.",
    )
    expect(away.calls).toHaveLength(1)

    const down = fakeFetch(new Response(null, { status: 302, headers: { location: "http://api.search.brave.com/res/v1/web/search" } }))
    expect(await failure(webSearch("q", cfg({ provider: "brave", apiKey: "br-key" }), 5, down))).toBe(
      "Network error reaching Brave Search: it tried to switch to an unencrypted http:// address. wiki-end did not follow, so your API key stays private.",
    )
    expect(down.calls).toHaveLength(1)
  })

  it("lets a keyless search follow a redirect to another public site but not to a private one", async () => {
    const f = fakeFetch(
      new Response(null, { status: 302, headers: { location: "https://www.searx.example/search?q=q" } }),
      json({ results: [] }),
    )
    expect(await webSearch("q", cfg({ provider: "searxng", searXngUrl: "https://searx.example" }), 5, f)).toEqual([])
    expect(f.calls[1].url).toBe("https://www.searx.example/search?q=q")

    const g = fakeFetch(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }))
    const msg = await failure(webSearch("q", cfg({ provider: "searxng", searXngUrl: "https://searx.example" }), 5, g))
    expect(msg).toMatch(/^Network error reaching SearXNG: 169\.254\.169\.254 is on your own computer or home network/)
    expect(g.calls).toHaveLength(1)
  })

  it("stops after too many redirects", async () => {
    const loops = Array.from({ length: 11 }, () => new Response(null, { status: 302, headers: { location: "/search" } }))
    const msg = await failure(webSearch("q", cfg({ provider: "searxng", searXngUrl: "https://searx.example" }), 5, fakeFetch(...loops)))
    expect(msg).toBe("Network error reaching SearXNG: too many redirects")
  })

  it("stops reading a response that is too large", async () => {
    const big = "a".repeat(MAX_RESPONSE_BYTES + 10)
    expect(await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 5, fakeFetch(text(big))))).toBe(
      "Failed to read Tavily response: it is larger than 2 MB",
    )
    const declared = new Response("{}", { headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) } })
    expect(await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 5, fakeFetch(declared)))).toBe(
      "Failed to read Tavily response: it is larger than 2 MB",
    )
  })

  it("times out", async () => {
    const hang = fakeFetch(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
    )
    const msg = await failure(webSearch("q", cfg({ provider: "tavily", apiKey: "k" }), 5, hang, { timeoutMs: 20 }))
    expect(msg).toBe("Network error reaching Tavily: no answer within 30 seconds")
  })

  it("turns network failures into the Rust message without the key or URL", async () => {
    const key = "brave-SECRET-987654"
    const f = fakeFetch(() => {
      throw new TypeError(`connect failed for https://api.search.brave.com/?token=${key}`)
    })
    const msg = await failure(webSearch("q", cfg({ provider: "brave", apiKey: key }), 5, f))
    expect(msg.startsWith("Network error reaching Brave Search: ")).toBe(true)
    expect(msg).not.toContain(key)
  })
})

describe("parseWebSearchArgs (external_search.rs:20-24 serde shape)", () => {
  const base = { query: "q", config: { provider: "tavily", apiKey: "k" } }

  it("defaults maxResults to 10 and ignores extra config fields", () => {
    const parsed = parseWebSearchArgs({ ...base, config: { ...base.config, deepResearchSource: "web", anyTxt: { enabled: false } } })
    expect(parsed.maxResults).toBe(10)
    expect(parsed.query).toBe("q")
    expect(parsed.config.provider).toBe("tavily")
    expect(parseWebSearchArgs({ ...base, maxResults: null }).maxResults).toBe(10)
    expect(parseWebSearchArgs({ ...base, maxResults: 3 }).maxResults).toBe(3)
  })

  it("fills apiKey with an empty string and accepts null optional fields", () => {
    const parsed = parseWebSearchArgs({ query: "q", config: { provider: "searxng", searXngUrl: null, providerConfigs: null } })
    expect(parsed.config.apiKey).toBe("")
  })

  it("rejects wrong shapes with the Tauri message", () => {
    const bad = (args: Record<string, unknown>) => {
      try {
        parseWebSearchArgs(args)
      } catch (e) {
        return e as string
      }
      throw new Error("expected a rejection")
    }
    expect(bad({ config: base.config })).toMatch(/^invalid args `query` for command `web_search`/)
    expect(bad({ query: "q" })).toMatch(/^invalid args `config` for command `web_search`/)
    expect(bad({ query: "q", config: [] })).toMatch(/^invalid args `config` for command `web_search`/)
    expect(bad({ query: "q", config: { apiKey: "k" } })).toMatch(/^invalid args `config` for command `web_search`/)
    expect(bad({ query: "q", config: { provider: "tavily", apiKey: 5 } })).toMatch(/^invalid args `config`/)
    expect(bad({ query: "q", config: { provider: "searxng", searXngCategories: ["a", 1] } })).toMatch(/^invalid args `config`/)
    expect(bad({ query: "q", config: { provider: "x", providerConfigs: { x: { apiKey: 1 } } } })).toMatch(/^invalid args `config`/)
    expect(bad({ query: "q", config: { provider: "x", providerConfigs: { x: "nope" } } })).toMatch(/^invalid args `config`/)
    expect(bad({ ...base, maxResults: -1 })).toMatch(/^invalid args `maxResults` for command `web_search`/)
    expect(bad({ ...base, maxResults: 2.5 })).toMatch(/^invalid args `maxResults`/)
    expect(bad({ ...base, maxResults: "5" })).toMatch(/^invalid args `maxResults`/)
  })

  it("does not echo the config (which holds the key) in its errors", () => {
    try {
      parseWebSearchArgs({ query: "q", config: { provider: 1, apiKey: "secret-key-abcdef" } })
    } catch (e) {
      expect(String(e)).not.toContain("secret-key-abcdef")
      return
    }
    throw new Error("expected a rejection")
  })
})
