// The chat agent's wiki.search uses meaning-based search when the browser
// sends the embedding settings, as the desktop agent does (tools.rs:942 reads
// them from app-state). The outbound fetch is a stub: no network.
import { env } from "cloudflare:workers"
import { runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { Fetcher } from "../src/embedding"
import type { WikiStore } from "../src/store"

type Stub = DurableObjectStub<WikiStore>
const fresh = () => env.WIKI.getByName(`av-${crypto.randomUUID()}`) as unknown as Stub
async function call<T = unknown>(s: Stub, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await s.invoke(cmd, args)) as { ok: true; result: T } | { ok: false; error: string }
  if (!r.ok) throw new Error(r.error)
  return r.result
}

async function fakeNetwork(s: Stub, embedding: number[]): Promise<string[]> {
  const seen: string[] = []
  const fetcher: Fetcher = async (url) => {
    seen.push(url)
    return new Response(JSON.stringify({ data: [{ index: 0, embedding }] }), { status: 200 })
  }
  await runInDurableObject(s, (o: WikiStore) => {
    o.outboundFetch = fetcher
  })
  return seen
}

const P = "/projects/wiki"
const CFG = { enabled: true, endpoint: "https://embed.example.com/v1/embeddings", apiKey: "k-test", model: "emb-1" }

async function seed(s: Stub) {
  await call(s, "create_project", { name: "wiki", path: "/projects" })
  const pages: Record<string, string> = {
    "concepts/retrieval": "# Retrieval\nRetrieval augmented generation.\n",
    "concepts/embeddings": "# Embeddings\nDense vectors capture meaning.\n",
  }
  for (const [id, text] of Object.entries(pages)) await call(s, "write_file", { path: `${P}/wiki/${id}.md`, contents: text })
  const put = (pageId: string, embedding: number[], chunk_text: string) =>
    call(s, "vector_upsert_chunks", { projectPath: P, pageId, chunks: [{ chunk_index: 0, chunk_text, heading_path: "", embedding }] })
  await put("concepts/embeddings", [1, 0, 0], "Dense vectors capture meaning.")
  await put("concepts/retrieval", [0, 1, 0], "Retrieval augmented generation.")
}

type ToolResult = { mode: string; vectorHits: number; references: Array<{ path: string; kind: string }> }

describe("agent_tool wiki.search with vectors", () => {
  it("embeds the query and adds meaning matches when embeddingConfig is sent", async () => {
    const s = fresh()
    await seed(s)
    const seen = await fakeNetwork(s, [1, 0, 0])
    const r = await call<ToolResult>(s, "agent_tool", {
      projectPath: P,
      tool: "wiki.search",
      input: { query: "retrieval" },
      embeddingConfig: CFG,
    })
    expect(seen).toHaveLength(1)
    expect(r.vectorHits).toBeGreaterThan(0)
    expect(r.mode).toBe("hybrid")
    // Found only by meaning: the word "retrieval" is not on this page.
    expect(r.references.map((x) => x.path)).toContain("wiki/concepts/embeddings.md")
  })

  it("stays keyword-only, with no network call, without embeddingConfig or when it is off", async () => {
    const s = fresh()
    await seed(s)
    const seen = await fakeNetwork(s, [1, 0, 0])
    for (const extra of [{}, { embeddingConfig: { ...CFG, enabled: false } }]) {
      const r = await call<ToolResult>(s, "agent_tool", { projectPath: P, tool: "wiki.search", input: { query: "retrieval" }, ...extra })
      expect(r.vectorHits).toBe(0)
      expect(r.references.map((x) => x.path)).not.toContain("wiki/concepts/embeddings.md")
    }
    expect(seen).toHaveLength(0)
  })

  it("falls back to keyword results when the embedding service fails", async () => {
    const s = fresh()
    await seed(s)
    await runInDurableObject(s, (o: WikiStore) => {
      o.outboundFetch = async () => new Response("down", { status: 503 })
    })
    const r = await call<ToolResult>(s, "agent_tool", {
      projectPath: P,
      tool: "wiki.search",
      input: { query: "retrieval" },
      embeddingConfig: CFG,
    })
    expect(r.vectorHits).toBe(0)
    expect(r.references.map((x) => x.path)).toContain("wiki/concepts/retrieval.md")
  })
})
