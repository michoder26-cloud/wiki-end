// Ports of the embedding #[test]s in src-tauri/src/commands/search.rs plus the
// web-only rules (no local addresses, key never echoed, capped body, timeout).
// The network is a stub: every test passes its own fetcher.
import { describe, expect, it } from "vitest"
import {
  buildEmbeddingBatchRequest,
  buildEmbeddingRequest,
  cloudUnreachableHost,
  f32Json,
  fetchEmbeddingBatch,
  fetchEmbeddingWithRetry,
  googleEmbeddingBody,
  googleEmbeddingEndpoint,
  halveTextOnCharBoundary,
  isReservedExtraHeaderName,
  isSafeExtraHeaderName,
  looksLikeOversizeError,
  parseEmbeddingBatchValues,
  parseEmbeddingConfig,
  parseEmbeddingValues,
  statusLine,
  volcengineEmbeddingEndpoint,
  type EmbeddingConfig,
  type Fetcher,
} from "../../src/embedding"

const cfg = (over: Partial<EmbeddingConfig> = {}): EmbeddingConfig => ({
  enabled: true,
  endpoint: "https://api.openai.com/v1/embeddings",
  apiKey: "sk-test-SECRET-123",
  model: "text-embedding-3-small",
  outputDimensionality: null,
  extraHeaders: null,
  maxChunkChars: null,
  overlapChunkChars: null,
  ...over,
})

type Call = { url: string; init: RequestInit }
function stub(responses: Array<Response | (() => Response | Promise<Response>) | Error>): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = []
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, init })
    const next = responses.shift()
    if (next === undefined) throw new Error("no more stub responses")
    if (next instanceof Error) throw next
    return typeof next === "function" ? next() : next
  }
  return { fetcher, calls }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const headersOf = (c: Call) => new Headers(c.init.headers)
const bodyOf = (c: Call) => JSON.parse(String(c.init.body))

describe("parseEmbeddingConfig (serde SearchEmbeddingConfig)", () => {
  it("reads the app's settings object and ignores unknown fields", () => {
    const parsed = parseEmbeddingConfig(
      { enabled: true, endpoint: "https://x.test/v1", apiKey: "k", model: "m", concurrency: 4, batchSize: 8, maxChunkChars: 1000 },
      "cfg",
      "embedding_fetch",
    )
    expect(parsed).toEqual({
      enabled: true,
      endpoint: "https://x.test/v1",
      apiKey: "k",
      model: "m",
      outputDimensionality: null,
      extraHeaders: null,
      maxChunkChars: 1000,
      overlapChunkChars: null,
    })
  })
  it("rejects a missing or mistyped field like Tauri does", () => {
    expect(() => parseEmbeddingConfig({ endpoint: "", apiKey: "", model: "" }, "cfg", "embedding_fetch")).toThrow(
      "invalid args `cfg` for command `embedding_fetch`: missing field `enabled`",
    )
    expect(() => parseEmbeddingConfig(null, "cfg", "embedding_fetch")).toThrow("invalid args `cfg` for command `embedding_fetch`")
    expect(() =>
      parseEmbeddingConfig({ enabled: true, endpoint: "", apiKey: "", model: "", extraHeaders: { a: 1 } }, "cfg", "x"),
    ).toThrow("invalid args `cfg` for command `x`")
    expect(() =>
      parseEmbeddingConfig({ enabled: true, endpoint: "", apiKey: "", model: "", maxChunkChars: 1.5 }, "cfg", "x"),
    ).toThrow("invalid args `cfg` for command `x`")
  })
})

describe("provider endpoints and bodies (search.rs:1514-1716)", () => {
  // google_embedding_endpoint_strips_key_and_normalizes_batch_endpoint
  it("Google: strips ?key=, turns batchEmbedContents into embedContent, keeps other params", () => {
    const c = cfg({
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents?key=URL_KEY&alt=json",
      apiKey: "HEADER_KEY",
      model: "gemini-embedding-001",
      outputDimensionality: 768,
    })
    const endpoint = googleEmbeddingEndpoint(c)
    expect(endpoint).toContain(":embedContent")
    expect(endpoint).not.toContain(":batchEmbedContents")
    expect(endpoint).not.toContain("URL_KEY")
    expect(endpoint).toContain("alt=json")
    const body = googleEmbeddingBody("gemini-embedding-001", "hello", 768)
    expect(body.model).toBe("models/gemini-embedding-001")
    expect(body.output_dimensionality).toBe(768)
  })
  it("Google: adds /models/<m>:embedContent to a bare base URL", () => {
    expect(googleEmbeddingEndpoint(cfg({ endpoint: "https://generativelanguage.googleapis.com/v1beta/", model: "models/text-embedding-004" }))).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent",
    )
    expect(googleEmbeddingEndpoint(cfg({ endpoint: "https://generativelanguage.googleapis.com/v1beta/models/e5?key=K", model: "x" }))).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/e5:embedContent",
    )
  })
  // google_embedding_body_floors_positive_dimensions_and_omits_invalid_values
  it("Google body floors positive dimensions and omits invalid ones", () => {
    expect(googleEmbeddingBody("gemini-embedding-001", "hello", 1.9).output_dimensionality).toBe(1)
    expect("output_dimensionality" in googleEmbeddingBody("g", "hello", 0)).toBe(false)
    expect("output_dimensionality" in googleEmbeddingBody("g", "hello", -4)).toBe(false)
    expect("output_dimensionality" in googleEmbeddingBody("g", "hello", null)).toBe(false)
  })
  // volcengine_embedding_endpoint_only_appends_for_volcengine_hosts
  it("Volcengine: appends /embeddings only for volcengine hosts", () => {
    const c = cfg({ endpoint: "https://ark.cn-beijing.volces.com/api/v3", model: "doubao-embedding-text-240715" })
    expect(volcengineEmbeddingEndpoint(c)).toBe("https://ark.cn-beijing.volces.com/api/v3/embeddings")
    const custom = { ...c, endpoint: "https://gateway.example.com/proxy/volcengine?upstream=volces.com" }
    expect(volcengineEmbeddingEndpoint(custom)).toBe("https://gateway.example.com/proxy/volcengine?upstream=volces.com")
  })
  // doubao_multimodal_endpoint_and_body_use_vision_shape
  it("Doubao vision: /embeddings/multimodal, keeps the query, vision body", () => {
    const c = cfg({ endpoint: "https://ark.cn-beijing.volces.com/api/v3/embeddings?trace=1", model: "doubao-embedding-vision" })
    expect(volcengineEmbeddingEndpoint(c)).toBe("https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal?trace=1")
    const req = buildEmbeddingRequest("hello", c)
    expect(JSON.parse(req.body)).toEqual({ encoding_format: "float", input: [{ text: "hello", type: "text" }], model: "doubao-embedding-vision" })
  })
  // volcengine_embedding_endpoint_does_not_duplicate_existing_suffixes
  it("Volcengine: does not duplicate suffixes, lowercases the host", () => {
    const c = cfg({ endpoint: "https://ARK.cn-beijing.volces.com/api/v3/embeddings", model: "doubao-embedding-text-240715" })
    expect(volcengineEmbeddingEndpoint(c)).toBe("https://ark.cn-beijing.volces.com/api/v3/embeddings")
    const vision = { ...c, endpoint: "https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal", model: "doubao-embedding-vision" }
    expect(volcengineEmbeddingEndpoint(vision)).toBe("https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal")
    expect(volcengineEmbeddingEndpoint({ ...vision, model: "doubao-embedding-text-240715" })).toBe(
      "https://ark.cn-beijing.volces.com/api/v3/embeddings",
    )
  })
  // doubao_multimodal_detection_is_model_driven_for_custom_gateways
  it("Doubao vision detection follows the model on custom gateways", () => {
    const c = cfg({ endpoint: "https://gateway.example.com/ark/embeddings/multimodal", model: "doubao-embedding-vision" })
    expect(volcengineEmbeddingEndpoint(c)).toBe("https://gateway.example.com/ark/embeddings/multimodal")
    expect(JSON.parse(buildEmbeddingRequest("hello", c).body).input[0]).toEqual({ text: "hello", type: "text" })
  })
  it("OpenAI-compatible: endpoint as is, {input, model}, Bearer key, JSON content type", () => {
    const req = buildEmbeddingRequest("hello", cfg({ endpoint: "  https://api.openai.com/v1/embeddings  " }))
    expect(req.url).toBe("https://api.openai.com/v1/embeddings")
    expect(req.body).toBe('{"input":"hello","model":"text-embedding-3-small"}')
    const h = new Headers(req.headers)
    expect(h.get("content-type")).toBe("application/json")
    expect(h.get("authorization")).toBe("Bearer sk-test-SECRET-123")
    expect(h.get("origin")).toBeNull()
  })
  it("Google uses x-goog-api-key instead of Bearer; an empty key sends no auth header", () => {
    const g = new Headers(buildEmbeddingRequest("hi", cfg({ endpoint: "https://generativelanguage.googleapis.com/v1beta", model: "m" })).headers)
    expect(g.get("x-goog-api-key")).toBe("sk-test-SECRET-123")
    expect(g.get("authorization")).toBeNull()
    const none = new Headers(buildEmbeddingRequest("hi", cfg({ apiKey: "   " })).headers)
    expect(none.get("authorization")).toBeNull()
  })
  // extra_embedding_header_names_are_validated_and_reserved_names_are_skipped
  it("extra headers: only valid token names, reserved names skipped, values trimmed", () => {
    expect(isSafeExtraHeaderName("X-Model-Provider-Id")).toBe(true)
    expect(isSafeExtraHeaderName("x_trace.id")).toBe(true)
    expect(isSafeExtraHeaderName("")).toBe(false)
    expect(isSafeExtraHeaderName("Bad Header")).toBe(false)
    expect(isSafeExtraHeaderName("中文")).toBe(false)
    expect(isReservedExtraHeaderName("Authorization")).toBe(true)
    expect(isReservedExtraHeaderName("content-type")).toBe(true)
    expect(isReservedExtraHeaderName("Origin")).toBe(true)
    expect(isReservedExtraHeaderName("X-Goog-Api-Key")).toBe(true)
    expect(isReservedExtraHeaderName("X-Model-Provider-Id")).toBe(false)
    const req = buildEmbeddingRequest(
      "hi",
      cfg({
        extraHeaders: {
          " X-Model-Provider-Id ": " siliconflow ",
          Authorization: "Bearer stolen",
          Host: "evil.test",
          "Bad Header": "x",
          "X-Empty": "  ",
        },
      }),
    )
    const h = new Headers(req.headers)
    expect(h.get("x-model-provider-id")).toBe("siliconflow")
    expect(h.get("authorization")).toBe("Bearer sk-test-SECRET-123")
    expect(h.get("host")).toBeNull()
    expect(h.get("x-empty")).toBeNull()
    expect([...h.keys()].sort()).toEqual(["authorization", "content-type", "x-model-provider-id"])
  })
  it("batch request: {input: [..], model}", () => {
    const req = buildEmbeddingBatchRequest(["a", "b"], cfg())
    expect(req.body).toBe('{"input":["a","b"],"model":"text-embedding-3-small"}')
  })
})

describe("addresses the cloud cannot reach", () => {
  const host = (u: string) => cloudUnreachableHost(new URL(u))
  it("flags the owner's own computer and private networks", () => {
    for (const u of [
      "http://localhost:1234/v1/embeddings",
      "http://LOCALHOST/v1",
      "http://my-pc.localhost/v1",
      "http://127.0.0.1:1234/v1/embeddings",
      "http://127.8.9.10/",
      "http://0.0.0.0:11434/",
      "http://10.1.2.3/v1",
      "http://172.16.0.5/v1/embeddings",
      "http://172.31.255.1/",
      "http://192.168.1.20:11434/v1/embeddings",
      "http://169.254.169.254/latest",
      "http://100.64.0.1/",
      "http://[::1]:1234/",
      "http://[fd12:3456::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:192.168.0.1]/",
      "http://2130706433/",
      "http://ollama:11434/api/embed",
      "http://nas.local/v1",
      "http://box.internal/v1",
      "http://router.home.arpa/",
    ]) {
      expect(host(u), u).toBe(true)
    }
  })
  it("lets public addresses through", () => {
    for (const u of ["https://api.openai.com/v1/embeddings", "https://8.8.8.8/", "https://172.32.0.1/", "https://[2606:4700::1111]/", "https://ark.cn-beijing.volces.com/api/v3"]) {
      expect(host(u), u).toBe(false)
    }
  })
})

describe("response parsing (search.rs:1280-1329, 1444-1479)", () => {
  // doubao_multimodal_response_shape_is_distinct_from_openai_shape
  it("reads each provider's vector and rejects the wrong shape", () => {
    expect(parseEmbeddingValues({ data: { embedding: [0.1, 0.2] } }, false, true)).toEqual([Math.fround(0.1), Math.fround(0.2)])
    expect(() => parseEmbeddingValues({ data: [{ embedding: [0.1] }] }, false, true)).toThrow("Embedding response missing vector")
    expect(parseEmbeddingValues({ embedding: { values: [1, 2] } }, true, false)).toEqual([1, 2])
    expect(parseEmbeddingValues({ data: [{ embedding: [3] }, { embedding: [4] }] }, false, false)).toEqual([3])
  })
  it("rejects missing, empty and non-number vectors with Rust's texts", () => {
    expect(() => parseEmbeddingValues({}, false, false)).toThrow("Embedding response missing vector")
    expect(() => parseEmbeddingValues({ data: [{ embedding: [] }] }, false, false)).toThrow("Embedding response vector is empty")
    expect(() => parseEmbeddingValues({ data: [{ embedding: [1, "x"] }] }, false, false)).toThrow("Embedding response contains non-number values")
  })
  // parses_openai_batch_vectors_in_input_order
  it("batch: sorts by index", () => {
    expect(parseEmbeddingBatchValues({ data: [{ index: 1, embedding: [2.0, 2.5] }, { index: 0, embedding: [1.0, 1.5] }] }, 2)).toEqual([
      [1.0, 1.5],
      [2.0, 2.5],
    ])
  })
  // rejects_duplicate_openai_batch_indexes
  it("batch: rejects duplicates, out of range, wrong count, mixed dims, missing data", () => {
    expect(() => parseEmbeddingBatchValues({ data: [{ index: 0, embedding: [1] }, { index: 0, embedding: [2] }] }, 2)).toThrow(
      "Embedding batch response contains duplicate indexes",
    )
    expect(() => parseEmbeddingBatchValues({ data: [{ index: 5, embedding: [1] }] }, 1)).toThrow(
      "Embedding batch response contains an out-of-range index",
    )
    expect(() => parseEmbeddingBatchValues({ data: [{ embedding: [1] }] }, 2)).toThrow("Embedding batch returned 1 vectors for 2 inputs")
    expect(() => parseEmbeddingBatchValues({ data: [{ embedding: [1] }, { embedding: [1, 2] }] }, 2)).toThrow(
      "Embedding batch response contains inconsistent vector dimensions",
    )
    expect(() => parseEmbeddingBatchValues({}, 1)).toThrow("Embedding batch response missing data array")
    expect(() => parseEmbeddingBatchValues({ data: [{ index: 0 }] }, 1)).toThrow("Embedding batch response missing vector")
  })
})

describe("oversize detection and halving (search.rs:1331, 1429)", () => {
  it("413 or a 'too long'-style body counts as oversize", () => {
    expect(looksLikeOversizeError(413, "")).toBe(true)
    for (const body of ["Input is TOO LONG", "maximum context length", "max_tokens", "Max Tokens", "context length", "token limit", "exceeds", "input length"]) {
      expect(looksLikeOversizeError(400, body)).toBe(true)
    }
    expect(looksLikeOversizeError(401, "invalid api key")).toBe(false)
  })
  // embedding_halving_never_splits_cjk_codepoints
  it("halves on char boundaries", () => {
    expect(halveTextOnCharBoundary("默会知识库")).toBe("默会")
    expect(halveTextOnCharBoundary("😀😀😀")).toBe("😀")
    expect(halveTextOnCharBoundary("a")).toBeNull()
  })
})

describe("statusLine (reqwest StatusCode Display)", () => {
  it("prints the code and the canonical reason", () => {
    expect(statusLine(404)).toBe("404 Not Found")
    expect(statusLine(429)).toBe("429 Too Many Requests")
    expect(statusLine(413)).toBe("413 Payload Too Large")
    expect(statusLine(599)).toBe("599 <unknown status code>")
  })
})

describe("f32Json (serde_json f32 output)", () => {
  it("prints the shortest decimal that is the same f32", () => {
    expect(JSON.stringify([0.5, 1 / 3, 0.1, -2.75e-8, 0].map((v) => f32Json(Math.fround(v))))).toBe("[0.5,0.33333334,0.1,-2.75e-8,0]")
    expect(f32Json(Number.NaN)).toBeNull()
  })
})

describe("fetchEmbeddingWithRetry (search.rs:1176-1208, 1346-1427)", () => {
  it("returns the vector rounded to f32 and sends one POST", async () => {
    const s = stub([json({ data: [{ embedding: [0.1, 0.2, 0.3] }] })])
    const v = await fetchEmbeddingWithRetry("hello", cfg(), 3, { fetcher: s.fetcher })
    expect(v).toEqual([0.1, 0.2, 0.3].map(Math.fround))
    expect(s.calls).toHaveLength(1)
    expect(s.calls[0].init.method).toBe("POST")
    expect(bodyOf(s.calls[0])).toEqual({ input: "hello", model: "text-embedding-3-small" })
  })
  it("halves the text after an oversize answer and stops at maxRetries", async () => {
    const long = "x".repeat(400)
    const s = stub([
      json({ error: "input is too long" }, 400),
      json({ error: "input is too long" }, 400),
      json({ data: [{ embedding: [1] }] }),
    ])
    await expect(fetchEmbeddingWithRetry(long, cfg(), 3, { fetcher: s.fetcher })).resolves.toEqual([1])
    expect(s.calls.map((c) => bodyOf(c).input.length)).toEqual([400, 200, 100])

    const again = stub([json({ error: "too long" }, 413), json({ error: "too long" }, 413)])
    await expect(fetchEmbeddingWithRetry(long, cfg(), 1, { fetcher: again.fetcher })).rejects.toBe(
      'Endpoint rejected input even at 200 chars. Lower Settings -> Embedding -> Max Chunk Chars. Embedding API HTTP 413 Payload Too Large: {"error":"too long"}',
    )
  })
  it("does not halve at or below 64 bytes, nor with maxRetries 0", async () => {
    const s = stub([json({ error: "too long" }, 400)])
    await expect(fetchEmbeddingWithRetry("x".repeat(64), cfg(), 3, { fetcher: s.fetcher })).rejects.toMatch(
      /^Endpoint rejected input even at 64 chars\./,
    )
    const z = stub([json({ error: "too long" }, 400)])
    await expect(fetchEmbeddingWithRetry("x".repeat(500), cfg(), 0, { fetcher: z.fetcher })).rejects.toMatch(/^Endpoint rejected input even at 500 chars/)
    expect(z.calls).toHaveLength(1)
  })
  it("other HTTP errors: status line plus the first 200 chars, the key redacted", async () => {
    const body = `Incorrect API key provided: sk-test-SECRET-123. ${"y".repeat(400)}`
    const s = stub([new Response(body, { status: 401 })])
    const err = (await fetchEmbeddingWithRetry("hi", cfg(), 3, { fetcher: s.fetcher }).catch((e) => e)) as string
    expect(err.startsWith("Embedding API HTTP 401 Unauthorized: Incorrect API key provided: ")).toBe(true)
    expect(err).not.toContain("SECRET")
    expect(s.calls).toHaveLength(1)
  })
  it("parse failures quote the start of the body", async () => {
    const s = stub([new Response("<html>oops</html>", { status: 200 })])
    await expect(fetchEmbeddingWithRetry("hi", cfg(), 3, { fetcher: s.fetcher })).rejects.toMatch(
      /^Embedding response parse failed: .*: <html>oops<\/html>$/,
    )
  })
  it("network errors become 'Embedding request failed: …'", async () => {
    const s = stub([new Error("Network connection lost.")])
    await expect(fetchEmbeddingWithRetry("hi", cfg(), 3, { fetcher: s.fetcher })).rejects.toBe("Embedding request failed: Network connection lost.")
  })
  it("refuses local and private addresses before any request, in plain words", async () => {
    const s = stub([])
    const err = (await fetchEmbeddingWithRetry("hi", cfg({ endpoint: "http://127.0.0.1:1234/v1/embeddings" }), 3, { fetcher: s.fetcher }).catch(
      (e) => e,
    )) as string
    expect(s.calls).toHaveLength(0)
    expect(err.startsWith("Embedding request failed: ")).toBe(true)
    expect(err).toContain("127.0.0.1")
    expect(err).toContain("LM Studio")
    expect(err).toContain("Ollama")
  })
  it("only http and https", async () => {
    const s = stub([])
    await expect(fetchEmbeddingWithRetry("hi", cfg({ endpoint: "ftp://example.com/x" }), 3, { fetcher: s.fetcher })).rejects.toMatch(
      /^Embedding request failed: .*https/,
    )
    await expect(fetchEmbeddingWithRetry("hi", cfg({ endpoint: "not a url" }), 3, { fetcher: s.fetcher })).rejects.toMatch(/^Embedding request failed: /)
    expect(s.calls).toHaveLength(0)
  })
  it("times out after the deadline", async () => {
    const hang: Fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })
    await expect(fetchEmbeddingWithRetry("hi", cfg(), 3, { fetcher: hang, timeoutMs: 30 })).rejects.toBe(
      "Embedding request failed: operation timed out",
    )
  })
  it("stops reading a body that is too large", async () => {
    const big = new Response(new Uint8Array(2048), { status: 200 })
    await expect(fetchEmbeddingWithRetry("hi", cfg(), 3, { fetcher: stub([big]).fetcher, maxBodyBytes: 1024 })).rejects.toMatch(
      /^Embedding response read failed: the answer is larger than/,
    )
  })
  it("follows redirects on the same origin but drops the key on another origin", async () => {
    const s = stub([
      new Response(null, { status: 308, headers: { Location: "https://api.openai.com/v2/embeddings" } }),
      new Response(null, { status: 307, headers: { Location: "https://other.example.com/e" } }),
      json({ data: [{ embedding: [1] }] }),
    ])
    await expect(fetchEmbeddingWithRetry("hi", cfg({ extraHeaders: { "X-Tenant": "t1" } }), 3, { fetcher: s.fetcher })).resolves.toEqual([1])
    expect(s.calls.map((c) => c.url)).toEqual([
      "https://api.openai.com/v1/embeddings",
      "https://api.openai.com/v2/embeddings",
      "https://other.example.com/e",
    ])
    expect(headersOf(s.calls[1]).get("authorization")).toBe("Bearer sk-test-SECRET-123")
    expect(headersOf(s.calls[2]).get("authorization")).toBeNull()
    expect(headersOf(s.calls[2]).get("x-tenant")).toBeNull()
    expect(s.calls[2].init.method).toBe("POST")
  })
  it("never follows a redirect to a private address", async () => {
    const s = stub([new Response(null, { status: 302, headers: { Location: "http://192.168.0.10/e" } })])
    await expect(fetchEmbeddingWithRetry("hi", cfg(), 3, { fetcher: s.fetcher })).rejects.toContain("192.168.0.10")
    expect(s.calls).toHaveLength(1)
  })
})

describe("fetchEmbeddingBatch (search.rs:1210-1274)", () => {
  it("checks the batch size and the provider first", async () => {
    const s = stub([])
    await expect(fetchEmbeddingBatch([], cfg(), { fetcher: s.fetcher })).rejects.toBe("Embedding batch must contain between 1 and 64 inputs")
    await expect(fetchEmbeddingBatch(Array(65).fill("a"), cfg(), { fetcher: s.fetcher })).rejects.toBe(
      "Embedding batch must contain between 1 and 64 inputs",
    )
    await expect(fetchEmbeddingBatch(["a"], cfg({ endpoint: "https://generativelanguage.googleapis.com/v1beta" }), { fetcher: s.fetcher })).rejects.toBe(
      "This embedding provider does not use the OpenAI-compatible batch format",
    )
    await expect(fetchEmbeddingBatch(["a"], cfg({ model: "doubao-embedding-vision" }), { fetcher: s.fetcher })).rejects.toBe(
      "This embedding provider does not use the OpenAI-compatible batch format",
    )
    expect(s.calls).toHaveLength(0)
  })
  it("returns vectors in input order; errors use the batch wording", async () => {
    const ok = stub([json({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] })])
    await expect(fetchEmbeddingBatch(["a", "b"], cfg(), { fetcher: ok.fetcher })).resolves.toEqual([[1], [2]])
    expect(bodyOf(ok.calls[0])).toEqual({ input: ["a", "b"], model: "text-embedding-3-small" })
    const bad = stub([new Response("slow down", { status: 429 })])
    await expect(fetchEmbeddingBatch(["a"], cfg(), { fetcher: bad.fetcher })).rejects.toBe("Embedding batch API HTTP 429 Too Many Requests: slow down")
    const net = stub([new Error("boom")])
    await expect(fetchEmbeddingBatch(["a"], cfg(), { fetcher: net.fetcher })).rejects.toBe("Embedding batch request failed: boom")
    const local = stub([])
    await expect(fetchEmbeddingBatch(["a"], cfg({ endpoint: "http://localhost:11434/v1/embeddings" }), { fetcher: local.fetcher })).rejects.toMatch(
      /^Embedding batch request failed: .*Ollama/,
    )
  })
})
