// vectorstore.rs v2 commands and the embedding_fetch commands of search.rs.
// Argument names are the Rust ones: top-level camelCase, chunk objects
// snake_case (see src/lib/embedding.ts).
import { createHash } from "node:crypto"
import { f32Json, fetchEmbeddingBatch, fetchEmbeddingWithRetry, parseEmbeddingConfig, type Fetcher } from "../embedding"
import { validatePageId, type ChunkInput, type VectorStore } from "../vectors"
import type { Vfs } from "../vfs"
import { str, strArray, type Args } from "./args"
import { vpath } from "./fs"

/** The most chunks one vector_search_chunks call returns. */
export const MAX_VECTOR_SEARCH_TOP_K = 1000

export interface VectorContext {
  vfs: Vfs
  vectors: VectorStore
  fetch: Fetcher
}

function bad(op: string, key: string, detail: string): never {
  throw `invalid args \`${key}\` for command \`${op}\`: ${detail}`
}

const U32_MAX = 4294967295

/** serde Vec<f32>: JSON numbers, cast to f32. */
export function f32Array(value: unknown, op: string, key: string): Float32Array {
  if (!Array.isArray(value)) bad(op, key, "expected a sequence of numbers")
  const out = new Float32Array(value.length)
  for (let i = 0; i < value.length; i++) {
    const v = value[i]
    if (typeof v !== "number") bad(op, key, `invalid type at index ${i}, expected f32`)
    out[i] = v
  }
  return out
}

function usize(args: Args, key: string, op: string): number {
  const v = args[key]
  if (v === undefined || v === null) bad(op, key, `missing field \`${key}\``)
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) bad(op, key, "expected usize")
  return v
}

/** Vec<ChunkUpsertInput> (vectorstore.rs:41), unknown fields ignored. */
function parseChunks(args: Args, op: string): ChunkInput[] {
  const raw = args.chunks
  if (!Array.isArray(raw)) bad(op, "chunks", "expected a sequence")
  return raw.map((c, i) => {
    if (typeof c !== "object" || c === null || Array.isArray(c)) bad(op, "chunks", `invalid type at index ${i}, expected struct ChunkUpsertInput`)
    const o = c as Record<string, unknown>
    for (const f of ["chunk_index", "chunk_text", "heading_path", "embedding"]) {
      if (o[f] === undefined) bad(op, "chunks", `missing field \`${f}\``)
    }
    const idx = o.chunk_index
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx > U32_MAX) bad(op, "chunks", "invalid value for `chunk_index`, expected u32")
    if (typeof o.chunk_text !== "string") bad(op, "chunks", "invalid type for `chunk_text`, expected a string")
    if (typeof o.heading_path !== "string") bad(op, "chunks", "invalid type for `heading_path`, expected a string")
    return { chunkIndex: idx, chunkText: o.chunk_text, headingPath: o.heading_path, vector: f32Array(o.embedding, op, "chunks") }
  })
}

const projectOf = (args: Args, op: string) => vpath(str(args, "projectPath", op), op)

/** page_embedding.rs revision_path: .llm-wiki/embedding-revisions/<sha256(page_id)>.revision */
export function revisionPath(project: string, pageId: string): string {
  return `${project}/.llm-wiki/embedding-revisions/${createHash("sha256").update(pageId).digest("hex")}.revision`
}

export function upsertChunks(ctx: VectorContext, args: Args): null {
  const op = "vector_upsert_chunks"
  const project = projectOf(args, op)
  const pageId = str(args, "pageId", op)
  const chunks = parseChunks(args, op)
  validatePageId(pageId)
  // An empty list must not wipe a page (a failed ingest keeps the old vectors).
  if (chunks.length === 0) return null
  const dim = chunks[0].vector.length
  if (dim === 0) throw "Chunk #0 has empty embedding"
  for (const c of chunks) {
    if (c.vector.length !== dim) throw `Chunk #${c.chunkIndex} has embedding dim ${c.vector.length} but batch dim is ${dim}`
  }
  ctx.vectors.upsertPage(project, pageId, chunks, dim)
  // invalidate_page_revision: remove the fingerprint file if it exists, ignore errors.
  const rev = revisionPath(project, pageId)
  try {
    if (ctx.vfs.stat(rev)?.isDir === false) ctx.vfs.remove(rev)
  } catch {
    // like `let _ = invalidate_page_revision(..)`
  }
  return null
}

export function searchChunks(ctx: VectorContext, args: Args): unknown[] {
  const op = "vector_search_chunks"
  const project = projectOf(args, op)
  const query = f32Array(args.queryEmbedding, op, "queryEmbedding")
  // LanceDB takes any limit; here the top-K list is kept by insertion, so a
  // huge limit costs CPU in the Durable Object. The app asks for at most a
  // few hundred (search_project: max(3 x pages, 30)).
  const topK = Math.min(usize(args, "topK", op), MAX_VECTOR_SEARCH_TOP_K)
  return ctx.vectors.search(project, query, topK).map((r) => ({ ...r, score: f32Json(r.score) }))
}

export function deletePage(ctx: VectorContext, args: Args): null {
  const op = "vector_delete_page"
  const project = projectOf(args, op)
  const pageId = str(args, "pageId", op)
  validatePageId(pageId)
  ctx.vectors.deletePage(project, pageId)
  return null
}

export function countChunks(ctx: VectorContext, args: Args): number {
  return ctx.vectors.count(projectOf(args, "vector_count_chunks"))
}

export function clearChunks(ctx: VectorContext, args: Args): null {
  ctx.vectors.clear(projectOf(args, "vector_clear_chunks"))
  return null
}

export async function embeddingFetch(ctx: VectorContext, args: Args): Promise<Array<number | null>> {
  const op = "embedding_fetch"
  const text = str(args, "text", op)
  const cfg = parseEmbeddingConfig(args.cfg, "cfg", op)
  const raw = args.maxRetries
  if (raw !== undefined && raw !== null && (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0)) bad(op, "maxRetries", "expected usize")
  const maxRetries = typeof raw === "number" ? raw : 3
  const v = await fetchEmbeddingWithRetry(text, cfg, maxRetries, { fetcher: ctx.fetch })
  return v.map(f32Json)
}

export async function embeddingFetchBatch(ctx: VectorContext, args: Args): Promise<Array<Array<number | null>>> {
  const op = "embedding_fetch_batch"
  const texts = strArray(args, "texts", op)
  const cfg = parseEmbeddingConfig(args.cfg, "cfg", op)
  const vs = await fetchEmbeddingBatch(texts, cfg, { fetcher: ctx.fetch })
  return vs.map((v) => v.map(f32Json))
}
