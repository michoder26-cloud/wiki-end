// search_project with vectors, and the embedding_fetch commands, inside the
// real Durable Object. The outbound fetch is replaced by a stub, so no test
// touches the network.
import { env } from "cloudflare:workers"
import { runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { Fetcher } from "../src/embedding"
import type { WikiStore } from "../src/store"

type Stub = DurableObjectStub<WikiStore>
const fresh = () => env.WIKI.getByName(`vs-${crypto.randomUUID()}`) as unknown as Stub
async function call<T = unknown>(s: Stub, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await s.invoke(cmd, args)) as { ok: true; result: T } | { ok: false; error: string }
  if (!r.ok) throw new Error(r.error)
  return r.result
}
async function fails(s: Stub, cmd: string, args: Record<string, unknown>): Promise<string> {
  const r = (await s.invoke(cmd, args)) as { ok: boolean; error?: string }
  expect(r.ok).toBe(false)
  return r.error as string
}

type Seen = { url: string; headers: Headers; body: unknown }
/** Installs a fake network in the object; returns what it was asked. */
async function fakeNetwork(s: Stub, answer: (body: { input: unknown }) => Response): Promise<Seen[]> {
  const seen: Seen[] = []
  const fetcher: Fetcher = async (url, init) => {
    const body = JSON.parse(String(init.body))
    seen.push({ url, headers: new Headers(init.headers), body })
    return answer(body)
  }
  await runInDurableObject(s, (o: WikiStore) => {
    o.outboundFetch = fetcher
  })
  return seen
}
const vector = (v: number[]) => new Response(JSON.stringify({ data: [{ index: 0, embedding: v }] }), { status: 200 })

const P = "/projects/wiki"
const CFG = { enabled: true, endpoint: "https://embed.example.com/v1/embeddings", apiKey: "sk-live-KEY", model: "emb-1", concurrency: 2, batchSize: 4 }

async function seed(s: Stub) {
  await call(s, "create_project", { name: "wiki", path: "/projects" })
  const pages: Record<string, string> = {
    "concepts/retrieval": "# Retrieval\nRetrieval augmented generation.\n",
    "concepts/embeddings": "---\ntitle: Embeddings\n---\n# Embeddings\nDense vectors capture meaning.\n",
    "concepts/cooking": "# Cooking\nPasta and sauce.\n",
  }
  for (const [id, text] of Object.entries(pages)) await call(s, "write_file", { path: `${P}/wiki/${id}.md`, contents: text })
  const put = (pageId: string, embedding: number[], chunk_text: string, heading_path = "") =>
    call(s, "vector_upsert_chunks", { projectPath: P, pageId, chunks: [{ chunk_index: 0, chunk_text, heading_path, embedding }] })
  await put("concepts/embeddings", [1, 0, 0], "Dense vectors capture meaning.", "Embeddings")
  await put("concepts/retrieval", [0.8, 0.6, 0], "Retrieval augmented generation.")
  await put("concepts/cooking", [0, 0, 1], "Pasta and sauce.")
}

type Result = { path: string; title: string; snippet: string; score: number; vectorScore?: number }
type Response_ = { mode: string; results: Result[]; tokenHits: number; vectorHits: number; graphHits: number }
const searchArgs = (embeddingConfig: unknown, extra: Record<string, unknown> = {}) => ({
  projectPath: P,
  query: "retrieval",
  topK: 20,
  includeContent: false,
  queryEmbedding: null,
  embeddingConfig,
  ...extra,
})

describe("search_project with an embedding config", () => {
  it("embeds the query, adds meaning matches and fuses the ranks (hybrid)", async () => {
    const s = fresh()
    await seed(s)
    const seen = await fakeNetwork(s, () => vector([1, 0, 0]))
    const r = await call<Response_>(s, "search_project", searchArgs(CFG))
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe("https://embed.example.com/v1/embeddings")
    expect(seen[0].body).toEqual({ input: "retrieval", model: "emb-1" })
    expect(seen[0].headers.get("authorization")).toBe("Bearer sk-live-KEY")
    expect(r.mode).toBe("hybrid")
    expect(r.tokenHits).toBe(1)
    expect(r.vectorHits).toBe(3)
    expect(r.results.map((x) => x.path)).toEqual(["wiki/concepts/retrieval.md", "wiki/concepts/embeddings.md", "wiki/concepts/cooking.md"])
    const [retrieval, embeddings, cooking] = r.results
    expect(retrieval.score).toBeCloseTo(1 / 61 + 1 / 62, 12)
    expect(embeddings.score).toBeCloseTo(1 / 61, 12)
    expect(cooking.score).toBeCloseTo(1 / 63, 12)
    expect(embeddings.vectorScore).toBe(1)
    // squared L2 of the f32 inputs (0.8 and 0.6 are not exact in f32), so about 1/1.4
    const d = Math.fround((Math.fround(0.8) - 1) ** 2 + Math.fround(0.6) ** 2)
    expect(Math.fround(retrieval.vectorScore!)).toBe(Math.fround(1 / (1 + d)))
    expect(retrieval.vectorScore!).toBeCloseTo(1 / 1.4, 6)
    expect(embeddings.title).toBe("Embeddings")
    expect(embeddings.snippet).toBe("Embeddings: Dense vectors capture meaning.")
  })

  it("a failing embedding call quietly falls back to the keyword results", async () => {
    const s = fresh()
    await seed(s)
    const keywordOnly = await call<Response_>(s, "search_project", searchArgs(null))
    const seen = await fakeNetwork(s, () => new Response("upstream down", { status: 500 }))
    const r = await call<Response_>(s, "search_project", searchArgs(CFG))
    expect(seen).toHaveLength(1)
    expect(r).toEqual(keywordOnly)
    expect(r.vectorHits).toBe(0)
    expect(r.mode).toBe("keyword")
  })

  it("disabled, empty or local configs never call out", async () => {
    const s = fresh()
    await seed(s)
    const seen = await fakeNetwork(s, () => vector([1, 0, 0]))
    const keywordOnly = await call<Response_>(s, "search_project", searchArgs(null))
    for (const cfg of [
      { ...CFG, enabled: false },
      { ...CFG, endpoint: "  " },
      { ...CFG, model: "" },
      { ...CFG, endpoint: "http://127.0.0.1:1234/v1/embeddings" },
    ]) {
      expect(await call<Response_>(s, "search_project", searchArgs(cfg))).toEqual(keywordOnly)
    }
    expect(seen).toHaveLength(0)
  })

  it("a query vector of another dimension is skipped quietly", async () => {
    const s = fresh()
    await seed(s)
    await fakeNetwork(s, () => vector([1, 0]))
    const r = await call<Response_>(s, "search_project", searchArgs(CFG))
    expect(r.vectorHits).toBe(0)
    expect(r.results.map((x) => x.path)).toEqual(["wiki/concepts/retrieval.md"])
  })

  it("an explicit queryEmbedding is used without a request, and is validated", async () => {
    const s = fresh()
    await seed(s)
    const seen = await fakeNetwork(s, () => vector([1, 0, 0]))
    const r = await call<Response_>(s, "search_project", searchArgs(CFG, { queryEmbedding: [0, 0, 1], query: "pasta" }))
    expect(seen).toHaveLength(0)
    expect(r.results[0].path).toBe("wiki/concepts/cooking.md")
    expect(r.vectorHits).toBe(3)
    expect(await fails(s, "search_project", searchArgs(null, { queryEmbedding: [] }))).toBe("queryEmbedding must not be empty")
  })

  it("rejects a malformed embeddingConfig like Tauri", async () => {
    const s = fresh()
    await seed(s)
    expect(await fails(s, "search_project", searchArgs({ enabled: true }))).toMatch(/^invalid args `embeddingConfig` for command `search_project`/)
  })
})

describe("embedding_fetch / embedding_fetch_batch commands", () => {
  it("embedding_fetch returns the vector as f32 numbers", async () => {
    const s = fresh()
    const seen = await fakeNetwork(s, () => vector([0.1, 0.5, 1 / 3]))
    const v = await call<number[]>(s, "embedding_fetch", { text: "hello", cfg: CFG, maxRetries: 3 })
    expect(v).toEqual([0.1, 0.5, 0.33333334])
    expect(seen[0].body).toEqual({ input: "hello", model: "emb-1" })
  })
  it("embedding_fetch passes Rust's error text through, without the key", async () => {
    const s = fresh()
    await fakeNetwork(s, () => new Response("bad key sk-live-KEY", { status: 401 }))
    const err = await fails(s, "embedding_fetch", { text: "hello", cfg: CFG })
    expect(err).toBe("Embedding API HTTP 401 Unauthorized: bad key [hidden]")
  })
  it("embedding_fetch explains why a local server cannot work", async () => {
    const s = fresh()
    const seen = await fakeNetwork(s, () => vector([1]))
    const err = await fails(s, "embedding_fetch", { text: "hello", cfg: { ...CFG, endpoint: "http://localhost:1234/v1/embeddings" } })
    expect(err).toMatch(/^Embedding request failed: localhost .*LM Studio.*Ollama/s)
    expect(seen).toHaveLength(0)
  })
  it("embedding_fetch_batch returns vectors in input order", async () => {
    const s = fresh()
    const seen = await fakeNetwork(
      s,
      (body) =>
        new Response(
          JSON.stringify({ data: (body.input as string[]).map((_, i, all) => ({ index: all.length - 1 - i, embedding: [all.length - 1 - i] })).reverse() }),
          { status: 200 },
        ),
    )
    expect(await call<number[][]>(s, "embedding_fetch_batch", { texts: ["a", "b", "c"], cfg: CFG })).toEqual([[0], [1], [2]])
    expect(seen[0].body).toEqual({ input: ["a", "b", "c"], model: "emb-1" })
    expect(await fails(s, "embedding_fetch_batch", { texts: [], cfg: CFG })).toBe("Embedding batch must contain between 1 and 64 inputs")
    expect(await fails(s, "embedding_fetch_batch", { texts: "a", cfg: CFG })).toMatch(/^invalid args `texts`/)
  })
})
