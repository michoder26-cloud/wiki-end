// The vector store commands (vectorstore.rs v2) inside the real SQLite Durable
// Object: argument names, page_id rules, atomic page replace, dimensions,
// L2 scores, project isolation and the free-plan row cost.
import { env } from "cloudflare:workers"
import { runInDurableObject } from "cloudflare:test"
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import type { WikiStore } from "../src/store"

type Stub = DurableObjectStub<WikiStore>
const fresh = () => env.WIKI.getByName(`v-${crypto.randomUUID()}`) as unknown as Stub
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

const P = "/projects/alpha"
const Q = "/projects/beta"
/** Deterministic toy embedding (vectorstore.rs fake_embedding shape, any formula is fine). */
const emb = (seed: number, dim = 8) => Array.from({ length: dim }, (_, i) => Math.fround(Math.sin(seed * 7.3 + i)))
const chunks = (pageId: string, n: number, dim = 8, seed0 = 0) =>
  Array.from({ length: n }, (_, i) => ({
    chunk_index: i,
    chunk_text: `${pageId} chunk ${i}`,
    heading_path: `## Heading ${i}`,
    embedding: emb(seed0 + i, dim),
  }))
const upsert = (s: Stub, projectPath: string, pageId: string, cs: unknown[]) => call(s, "vector_upsert_chunks", { projectPath, pageId, chunks: cs })
const count = (s: Stub, projectPath: string) => call<number>(s, "vector_count_chunks", { projectPath })
type Hit = { chunk_id: string; page_id: string; chunk_index: number; chunk_text: string; heading_path: string; score: number }
const search = (s: Stub, projectPath: string, queryEmbedding: number[], topK = 10) =>
  call<Hit[]>(s, "vector_search_chunks", { projectPath, queryEmbedding, topK })

describe("vector_upsert_chunks / vector_count_chunks", () => {
  // v2_upsert_then_count, v2_different_pages_coexist
  it("stores chunks and counts them per project", async () => {
    const s = fresh()
    expect(await count(s, P)).toBe(0)
    expect(await upsert(s, P, "my-page", chunks("my-page", 3))).toBeNull()
    expect(await count(s, P)).toBe(3)
    await upsert(s, P, "page-b", chunks("page-b", 4))
    expect(await count(s, P)).toBe(7)
  })

  // v2_upsert_replaces_existing_chunks_for_page
  it("replaces a page's chunks: old chunks are gone", async () => {
    const s = fresh()
    await upsert(s, P, "page-a", chunks("page-a", 5))
    await upsert(s, P, "page-a", chunks("page-a", 2, 8, 100))
    expect(await count(s, P)).toBe(2)
    const hits = await search(s, P, emb(0), 50)
    expect(hits.map((h) => h.chunk_id).sort()).toEqual(["page-a#0", "page-a#1"])
    // the new texts and vectors, not the old ones
    const exact = await search(s, P, emb(100), 1)
    expect(exact[0]).toEqual({ chunk_id: "page-a#0", page_id: "page-a", chunk_index: 0, chunk_text: "page-a chunk 0", heading_path: "## Heading 0", score: 1 })
  })

  // v2_empty_upsert_is_a_noop_not_an_error
  it("an empty chunk list is a no-op and keeps the page", async () => {
    const s = fresh()
    await upsert(s, P, "page-a", chunks("page-a", 3))
    expect(await upsert(s, P, "page-a", [])).toBeNull()
    expect(await count(s, P)).toBe(3)
  })

  // v2_rejects_mismatched_embedding_dimensions
  it("dimension rules and their error texts", async () => {
    const s = fresh()
    const mixed = [
      { chunk_index: 0, chunk_text: "ok", heading_path: "", embedding: emb(0, 16) },
      { chunk_index: 1, chunk_text: "bad", heading_path: "", embedding: emb(1, 8) },
    ]
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "page-a", chunks: mixed })).toBe(
      "Chunk #1 has embedding dim 8 but batch dim is 16",
    )
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "page-a", chunks: [{ chunk_index: 4, chunk_text: "", heading_path: "", embedding: [] }] })).toBe(
      "Chunk #0 has empty embedding",
    )
    await upsert(s, P, "page-a", chunks("page-a", 2, 8))
    // the store keeps the first dimension until it is cleared
    const err = await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "page-b", chunks: chunks("page-b", 1, 4) })
    expect(err).toMatch(/^Atomic page upsert failed: .*dim 4.*8/)
    // a failed replace leaves the old chunks alone
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "page-a", chunks: chunks("page-a", 3, 4) })).toMatch(/^Atomic page upsert failed/)
    expect(await count(s, P)).toBe(2)
    expect(await search(s, P, emb(0, 8), 5)).toHaveLength(2)
    // a query of another dimension is an error, like LanceDB
    expect(await fails(s, "vector_search_chunks", { projectPath: P, queryEmbedding: emb(0, 4), topK: 5 })).toMatch(/^Execute search error: .*4.*8/)
    // after a clear any dimension is welcome again
    await call(s, "vector_clear_chunks", { projectPath: P })
    await upsert(s, P, "page-b", chunks("page-b", 1, 4))
    expect(await count(s, P)).toBe(1)
  })

  it("checks argument types like Tauri", async () => {
    const s = fresh()
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "a" })).toMatch(/^invalid args `chunks` for command `vector_upsert_chunks`/)
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "a", chunks: [{ chunk_index: -1, chunk_text: "", heading_path: "", embedding: [1] }] })).toMatch(
      /^invalid args `chunks`/,
    )
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "a", chunks: [{ chunk_index: 0, chunk_text: "", embedding: [1] }] })).toMatch(
      /missing field `heading_path`/,
    )
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "a", chunks: [{ chunk_index: 0, chunk_text: "", heading_path: "", embedding: [1, "x"] }] })).toMatch(
      /^invalid args `chunks`/,
    )
    expect(await fails(s, "vector_search_chunks", { projectPath: P, queryEmbedding: [1], topK: -2 })).toMatch(/^invalid args `topK`/)
    expect(await fails(s, "vector_count_chunks", {})).toMatch(/^invalid args `projectPath`/)
  })

  it("deletes the page's embedding revision file, if there is one", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: `${P}/.llm-wiki/embedding-revisions` })
    const key = createHash("sha256").update("concepts/rag").digest("hex")
    const file = `${P}/.llm-wiki/embedding-revisions/${key}.revision`
    await call(s, "write_file", { path: file, contents: "sha256:x" })
    await upsert(s, P, "concepts/rag", chunks("concepts/rag", 1))
    expect(await call(s, "file_exists", { path: file })).toBe(false)
    // and does not mind when it is missing
    await upsert(s, P, "concepts/rag", chunks("concepts/rag", 1))
  })
})

describe("page_id validation (vectorstore.rs:78-114)", () => {
  // page_id_validation_rejects_filter_and_path_footguns
  it("rejects quotes, backslashes, controls and invisible characters with Rust's text", async () => {
    const s = fresh()
    const cases: Array<[string, string]> = [
      ["bad'quote", "'\\''"],
      ['bad"quote', `'"'`],
      ["bad\\slash", "'\\\\'"],
      ["bad\nnewline", "'\\n'"],
      ["bad\ttab", "'\\t'"],
      ["bad\0nul", "'\\0'"],
      ["esc\u001bape", "'\\u{1b}'"],
      ["soft­hyphen", "'\\u{ad}'"],
      ["arabic؜mark", "'\\u{61c}'"],
      ["zero​width", "'\\u{200b}'"],
      ["line sep", "'\\u{2028}'"],
      ["para sep", "'\\u{2029}'"],
      ["bidi‮override", "'\\u{202e}'"],
      ["﻿bom", "'\\u{feff}'"],
      ["annotation￹mark", "'\\u{fff9}'"],
      ["tag\u{E0041}char", "'\\u{e0041}'"],
    ]
    for (const [id, shown] of cases) {
      for (const cmd of ["vector_upsert_chunks", "vector_delete_page"]) {
        const err = await fails(s, cmd, { projectPath: P, pageId: id, chunks: chunks("x", 1) })
        expect(err, `${cmd} ${JSON.stringify(id)}`).toBe(`Invalid page_id: contains disallowed character ${shown}: ${id}`)
      }
    }
    expect(await count(s, P)).toBe(0)
  })
  // page_id_validation_rejects_empty_and_overlong_ids, ..._allows_unicode_wiki_stems, ..._allows_hash
  it("length is counted in characters; Unicode stems and # are fine", async () => {
    const s = fresh()
    expect(await fails(s, "vector_upsert_chunks", { projectPath: P, pageId: "", chunks: [] })).toBe("Invalid page_id: empty or too long")
    expect(await fails(s, "vector_delete_page", { projectPath: P, pageId: "测".repeat(257) })).toBe("Invalid page_id: empty or too long")
    for (const id of ["a".repeat(256), "测".repeat(256), "concepts/反硝化除磷·A2O：DPAO + 50% & x（测试），v1.2", "source#section"]) {
      await upsert(s, P, id, chunks(id, 1))
    }
    expect(await count(s, P)).toBe(4)
    const hits = await search(s, P, emb(0), 10)
    expect(hits.map((h) => h.chunk_id)).toContain("source#section#0")
  })
})

describe("vector_search_chunks", () => {
  // v2_search_on_missing_table_returns_empty
  it("returns [] when nothing is stored", async () => {
    const s = fresh()
    expect(await search(s, P, emb(1), 10)).toEqual([])
  })
  // v2_search_returns_chunks_with_metadata
  it("nearest first, score = 1/(1+squared L2 distance), topK respected", async () => {
    const s = fresh()
    const cs = [
      { chunk_index: 0, chunk_text: "origin", heading_path: "", embedding: [0, 0] },
      { chunk_index: 1, chunk_text: "one", heading_path: "H", embedding: [1, 0] },
      { chunk_index: 2, chunk_text: "three", heading_path: "", embedding: [3, 4] },
    ]
    await upsert(s, P, "geo", cs)
    const hits = await search(s, P, [0, 0], 2)
    expect(hits).toEqual([
      { chunk_id: "geo#0", page_id: "geo", chunk_index: 0, chunk_text: "origin", heading_path: "", score: 1 },
      { chunk_id: "geo#1", page_id: "geo", chunk_index: 1, chunk_text: "one", heading_path: "H", score: 0.5 },
    ])
    // squared L2: (3,4) is 25 away, so 1/26 (LanceDB's default metric)
    const all = await search(s, P, [0, 0], 10)
    expect(Math.fround(all[2].score)).toBe(Math.fround(1 / 26))
    expect(String(all[2].score).length).toBeLessThanOrEqual(12) // printed as a short f32, like serde_json
  })
})

describe("vector_delete_page / vector_clear_chunks", () => {
  // v2_delete_page_removes_only_its_chunks, v2_delete_page_is_idempotent
  it("delete removes only that page and can be repeated", async () => {
    const s = fresh()
    expect(await call(s, "vector_delete_page", { projectPath: P, pageId: "never-existed" })).toBeNull()
    await upsert(s, P, "page-a", chunks("page-a", 3))
    await upsert(s, P, "page-b", chunks("page-b", 2))
    await call(s, "vector_delete_page", { projectPath: P, pageId: "page-a" })
    await call(s, "vector_delete_page", { projectPath: P, pageId: "page-a" })
    expect(await count(s, P)).toBe(2)
    expect((await search(s, P, emb(0), 10)).every((h) => h.page_id === "page-b")).toBe(true)
  })
  // v2_clear_chunks_drops_entire_chunk_table_and_is_idempotent
  it("clear drops everything and can be repeated", async () => {
    const s = fresh()
    await upsert(s, P, "page-a", chunks("page-a", 3))
    await upsert(s, P, "page-b", chunks("page-b", 4))
    expect(await call(s, "vector_clear_chunks", { projectPath: P })).toBeNull()
    expect(await count(s, P)).toBe(0)
    await call(s, "vector_clear_chunks", { projectPath: P })
    expect(await search(s, P, emb(0), 10)).toEqual([])
  })
})

describe("two projects never mix", () => {
  it("count, search, delete and clear stay inside one project", async () => {
    const s = fresh()
    await upsert(s, P, "shared-id", chunks("shared-id", 3))
    await upsert(s, Q, "shared-id", chunks("shared-id", 2, 4))
    await upsert(s, Q, "only-beta", chunks("only-beta", 1, 4))
    expect(await count(s, P)).toBe(3)
    expect(await count(s, Q)).toBe(3)
    expect((await search(s, P, emb(0), 50)).map((h) => h.page_id)).toEqual(["shared-id", "shared-id", "shared-id"])
    // beta has its own dimension (4) while alpha keeps 8
    expect(await search(s, Q, emb(0, 4), 50)).toHaveLength(3)
    // a third project with alpha's dimension: its chunks must not show up in alpha's search
    const R = "/projects/gamma"
    await upsert(s, R, "only-gamma", chunks("only-gamma", 2))
    expect((await search(s, P, emb(0), 50)).map((h) => h.page_id)).toEqual(["shared-id", "shared-id", "shared-id"])
    expect((await search(s, R, emb(0), 50)).map((h) => h.page_id)).toEqual(["only-gamma", "only-gamma"])
    await call(s, "vector_delete_page", { projectPath: P, pageId: "shared-id" })
    expect(await count(s, P)).toBe(0)
    expect(await count(s, Q)).toBe(3)
    await upsert(s, P, "x", chunks("x", 1))
    await call(s, "vector_clear_chunks", { projectPath: Q })
    expect(await count(s, P)).toBe(1)
    expect(await count(s, Q)).toBe(0)
  })
  it("a project path is normalised, and a prefix is not the same project", async () => {
    const s = fresh()
    await upsert(s, P, "a", chunks("a", 1))
    expect(await count(s, `${P}/`)).toBe(1)
    expect(await count(s, "/projects/alph")).toBe(0)
    expect(await count(s, `${P}-two`)).toBe(0)
  })
  it("deleting the project folder deletes its vectors (they lived inside it on the desktop)", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "alpha", path: "/projects" })
    await call(s, "create_project", { name: "alpha-two", path: "/projects" })
    await upsert(s, P, "a", chunks("a", 2))
    await upsert(s, `${P}-two`, "a", chunks("a", 1))
    await call(s, "delete_file", { path: P })
    expect(await count(s, P)).toBe(0)
    expect(await count(s, `${P}-two`)).toBe(1)
    // a new project at the same place starts empty and may use another dimension
    await call(s, "create_project", { name: "alpha", path: "/projects" })
    await upsert(s, P, "b", chunks("b", 1, 4))
    expect(await count(s, P)).toBe(1)
  })
})

describe("free-plan row cost", () => {
  type Cost = { rowsRead: number; rowsWritten: number }
  const cost = (s: Stub) => runInDurableObject(s, (o: WikiStore) => ({ ...(o.vectors.lastCost as Cost) }))
  it("upsert writes about one row per new chunk; search reads about one row per stored chunk", async () => {
    const s = fresh()
    await upsert(s, P, "page-a", chunks("page-a", 10, 16))
    const first = await cost(s)
    await upsert(s, P, "page-a", chunks("page-a", 10, 16, 50))
    const replace = await cost(s)
    await upsert(s, P, "page-a", chunks("page-a", 4, 16, 70))
    const shrink = await cost(s)
    for (let p = 0; p < 9; p++) await upsert(s, P, `p${p}`, chunks(`p${p}`, 10, 16))
    await search(s, P, emb(0, 16), 30)
    const scan = await cost(s)
    console.log(`vector row cost: first upsert of 10 ${JSON.stringify(first)}, same-size replace ${JSON.stringify(replace)}, shrink 10->4 ${JSON.stringify(shrink)}, search over 94 chunks (topK 30) ${JSON.stringify(scan)}`)
    expect(first.rowsWritten).toBeLessThanOrEqual(12)
    expect(replace.rowsWritten).toBeLessThanOrEqual(11)
    expect(shrink.rowsWritten).toBeLessThanOrEqual(11)
    expect(scan.rowsWritten).toBe(0)
    expect(scan.rowsRead).toBeLessThanOrEqual(94 + 30 + 2)
  })
})

describe("vector search memory cache (free plan: 5M row reads a day)", () => {
  type Cost = { rowsRead: number; rowsWritten: number }
  const cost = (s: Stub) => runInDurableObject(s, (o: WikiStore) => ({ ...(o.vectors.lastCost as Cost) }))
  const pages = (h: Hit[]) => h.map((x) => `${x.page_id}#${x.chunk_index}`)

  it("a repeat search reads only the top hits' texts, not every stored row again", async () => {
    const s = fresh()
    for (let p = 0; p < 10; p++) await upsert(s, P, `p${p}`, chunks(`p${p}`, 20, 16, p * 20))
    const first = await search(s, P, emb(3, 16), 5)
    const firstCost = await cost(s)
    const again = await search(s, P, emb(3, 16), 5)
    const againCost = await cost(s)
    expect(pages(again)).toEqual(pages(first))
    expect(firstCost.rowsRead).toBeGreaterThanOrEqual(200)
    expect(againCost.rowsRead).toBeLessThanOrEqual(5 + 2)
  })

  it("never serves old results after an upsert, a page delete, a clear or a folder delete", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "alpha", path: "/projects" })
    await upsert(s, P, "a", chunks("a", 3, 4, 0))
    await upsert(s, Q, "q", chunks("q", 3, 4, 0))
    await search(s, P, emb(0, 4), 10) // fills the cache
    await search(s, Q, emb(0, 4), 10)
    await upsert(s, P, "b", chunks("b", 2, 4, 9))
    expect(pages(await search(s, P, emb(9, 4), 10))).toContain("b#0")
    await call(s, "vector_delete_page", { projectPath: P, pageId: "b" })
    expect(pages(await search(s, P, emb(9, 4), 10)).some((x) => x.startsWith("b#"))).toBe(false)
    await call(s, "vector_clear_chunks", { projectPath: P })
    expect(await search(s, P, emb(0, 4), 10)).toEqual([])
    expect(await search(s, Q, emb(0, 4), 10)).toHaveLength(3)
    await call(s, "create_project", { name: "beta", path: "/projects" })
    await call(s, "delete_file", { path: Q })
    expect(await search(s, Q, emb(0, 4), 10)).toEqual([])
  })
})

describe("vector_search_chunks limits", () => {
  it("returns at most 1000 chunks however big topK is, so one search cannot use up the CPU budget", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "alpha", path: "/projects" })
    await upsert(s, P, "concepts/many", chunks("concepts/many", 1100, 2))
    const r = await search(s, P, [0.5, 0.5], 1_000_000)
    expect(r).toHaveLength(1000)
  })
})
