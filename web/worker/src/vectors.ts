// Chunk vector store: the web stand-in for LanceDB in
// src-tauri/src/commands/vectorstore.rs (llm_wiki v0.6.13, table wiki_chunks_v2).
//
// One SQLite table in the Durable Object holds every project's chunks; the
// project path is part of the key, so projects never mix. The vector is a
// little-endian Float32 BLOB (Float32Array's own bytes). Search is a flat scan
// like LanceDB without an ANN index: one SQL read over the project's rows,
// then a second read of the text of the K winners only.
//
// Distance: LanceDB's default metric is L2, and lance reports the *squared*
// Euclidean distance, so we use squared L2 too and the same score,
// 1 / (1 + distance), rounded to f32.
//
// Free plan (100,000 rows written and 5M rows read per day): the table is
// WITHOUT ROWID with the key (project, page_id, chunk_index), so a chunk is
// one written row and there is no second index to update. Replacing a page
// updates chunks in place and deletes only the chunks that disappeared.
import { byteCompare } from "./paths"
import { isRustControl } from "./wiki/rust"

const MAX_PAGE_ID_CHARS = 256

export interface ChunkInput {
  chunkIndex: number
  chunkText: string
  headingPath: string
  vector: Float32Array
}

/** vectorstore.rs:28 ChunkSearchResult. `score` is an f32 value. */
export interface ChunkSearchResult {
  chunk_id: string
  page_id: string
  chunk_index: number
  chunk_text: string
  heading_path: string
  score: number
}

export interface RowCost {
  rowsRead: number
  rowsWritten: number
}

// ── page_id rules (vectorstore.rs:78-114) ─────────────────────────────────

function isDisallowedPageIdChar(cp: number): boolean {
  return (
    isRustControl(cp) ||
    cp === 0x5c || // \
    cp === 0x27 || // '
    cp === 0x22 || // "
    cp === 0x00ad ||
    cp === 0x061c ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x2028 && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0xfeff ||
    (cp >= 0xfff9 && cp <= 0xfffb) ||
    (cp >= 0xe0000 && cp <= 0xe007f)
  )
}

/**
 * Rust's `{:?}` for a char. Every char that can reach it here is either one of
 * the short escapes or a control/format char that Rust prints as \u{..}.
 */
function rustCharDebug(cp: number): string {
  const short: Record<number, string> = { 0x00: "\\0", 0x09: "\\t", 0x0a: "\\n", 0x0d: "\\r", 0x27: "\\'", 0x5c: "\\\\", 0x22: '"' }
  return `'${short[cp] ?? `\\u{${cp.toString(16)}}`}'`
}

/** vectorstore.rs:78 validate_page_id_common. Throws the Rust error text. */
export function validatePageId(pageId: string): void {
  if (pageId.length === 0) throw "Invalid page_id: empty or too long"
  let n = 0
  for (const ch of pageId) {
    n++
    if (n > MAX_PAGE_ID_CHARS) throw "Invalid page_id: empty or too long"
    const cp = ch.codePointAt(0) ?? 0
    if (isDisallowedPageIdChar(cp)) throw `Invalid page_id: contains disallowed character ${rustCharDebug(cp)}: ${pageId}`
  }
}

// ── the store ─────────────────────────────────────────────────────────────

type Row = Record<string, SqlStorageValue>

/**
 * Vectors kept in the object's memory between searches, so a search does not
 * read every chunk row again (the free plan allows 5M row reads a day). The
 * object has 128 MB in all, so only this much is kept; bigger projects are
 * scanned from SQLite each time, as before.
 */
export const VECTOR_CACHE_MAX_BYTES = 32 * 1024 * 1024

interface CachedProject {
  dim: number
  bytes: number
  rows: Array<{ page: string; idx: number; v: Float32Array }>
}

export class VectorStore {
  /** Rows read and written by the last public call (for tests and the cost notes). */
  lastCost: RowCost = { rowsRead: 0, rowsWritten: 0 }
  private readonly cache = new Map<string, CachedProject>()
  private cacheBytes = 0

  private forget(project?: string): void {
    if (project === undefined) {
      this.cache.clear()
      this.cacheBytes = 0
      return
    }
    const c = this.cache.get(project)
    if (c) {
      this.cacheBytes -= c.bytes
      this.cache.delete(project)
    }
  }

  constructor(private readonly storage: DurableObjectStorage) {
    const sql = storage.sql
    // One row per project that has ever stored chunks since the last clear:
    // LanceDB fixes the vector dimension when it creates the table.
    sql.exec("CREATE TABLE IF NOT EXISTS vector_meta (project TEXT PRIMARY KEY, dim INTEGER NOT NULL)")
    // Column order matters: a scan that stops at `vector` never reads the texts.
    sql.exec(`CREATE TABLE IF NOT EXISTS vector_chunks (
      project TEXT NOT NULL,
      page_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      vector BLOB NOT NULL,
      heading_path TEXT NOT NULL,
      chunk_text TEXT NOT NULL,
      PRIMARY KEY (project, page_id, chunk_index)
    ) WITHOUT ROWID`)
  }

  private get sql(): SqlStorage {
    return this.storage.sql
  }

  private begin(): void {
    this.lastCost = { rowsRead: 0, rowsWritten: 0 }
  }

  /** Runs a statement to the end and adds its row counts to lastCost. */
  private run(query: string, ...bindings: SqlStorageValue[]): Row[] {
    const cursor = this.sql.exec(query, ...bindings)
    const rows = cursor.toArray() as Row[]
    this.lastCost.rowsRead += cursor.rowsRead
    this.lastCost.rowsWritten += cursor.rowsWritten
    return rows
  }

  private dimOf(project: string): number | null {
    const rows = this.run("SELECT dim FROM vector_meta WHERE project = ?", project)
    return rows.length ? Number(rows[0].dim) : null
  }

  /**
   * vectorstore.rs:481 — replace every chunk of one page in one transaction.
   * Callers have validated the page id, the dimensions and the empty case.
   */
  upsertPage(project: string, pageId: string, chunks: readonly ChunkInput[], dim: number): void {
    this.forget(project)
    this.begin()
    const stored = this.dimOf(project)
    if (stored !== null && stored !== dim) {
      throw (
        `Atomic page upsert failed: embedding dim ${dim} does not match the dim ${stored} of the stored vectors. ` +
        "Re-index all pages after changing the embedding model."
      )
    }
    this.storage.transactionSync(() => {
      const before = this.run("SELECT chunk_index FROM vector_chunks WHERE project = ? AND page_id = ?", project, pageId)
      const keep = new Set<number>()
      for (const c of chunks) {
        keep.add(c.chunkIndex)
        const bytes = c.vector.slice().buffer as ArrayBuffer // exactly dim * 4 bytes, little-endian
        this.run(
          `INSERT INTO vector_chunks (project, page_id, chunk_index, vector, heading_path, chunk_text) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (project, page_id, chunk_index) DO UPDATE SET
             vector = excluded.vector, heading_path = excluded.heading_path, chunk_text = excluded.chunk_text`,
          project,
          pageId,
          c.chunkIndex,
          bytes,
          c.headingPath,
          c.chunkText,
        )
      }
      for (const row of before) {
        const idx = Number(row.chunk_index)
        if (!keep.has(idx)) this.run("DELETE FROM vector_chunks WHERE project = ? AND page_id = ? AND chunk_index = ?", project, pageId, idx)
      }
      if (stored === null) this.run("INSERT INTO vector_meta (project, dim) VALUES (?, ?)", project, dim)
    })
  }

  /** vectorstore.rs:680 */
  deletePage(project: string, pageId: string): void {
    this.forget(project)
    this.begin()
    this.run("DELETE FROM vector_chunks WHERE project = ? AND page_id = ?", project, pageId)
  }

  /** vectorstore.rs:720 — chunks, not pages. */
  count(project: string): number {
    this.begin()
    return Number(this.run("SELECT COUNT(*) AS n FROM vector_chunks WHERE project = ?", project)[0].n)
  }

  /** vectorstore.rs:760 — like dropping the table: the dimension is forgotten too. */
  clear(project: string): void {
    this.forget(project)
    this.begin()
    this.storage.transactionSync(() => {
      this.run("DELETE FROM vector_chunks WHERE project = ?", project)
      this.run("DELETE FROM vector_meta WHERE project = ?", project)
    })
  }

  /**
   * The desktop keeps vectors inside the project folder, so deleting the folder
   * deletes them. Here they are dropped for every project at or below `path`.
   */
  dropUnder(path: string): void {
    this.forget()
    this.begin()
    const lo = `${path}/`
    const hi = `${path}0` // '0' follows '/' in byte order
    this.storage.transactionSync(() => {
      for (const table of ["vector_chunks", "vector_meta"]) {
        this.run(`DELETE FROM ${table} WHERE project = ? OR (project >= ? AND project < ?)`, path, lo, hi)
      }
    })
  }

  /**
   * vectorstore.rs:588 — the topK nearest chunks, nearest first; [] when the
   * project has no vectors. Equal distances are ordered by page id, then
   * chunk index (LanceDB leaves that order open).
   */
  search(project: string, query: Float32Array, topK: number): ChunkSearchResult[] {
    this.begin()
    const dim = this.dimOf(project)
    if (dim === null) return []
    if (query.length !== dim) {
      throw `Execute search error: query vector has dim ${query.length} but the stored vectors have dim ${dim}`
    }
    if (topK === 0) return []

    type Cand = { d: number; page: string; idx: number }
    const worse = (a: Cand, b: Cand) => {
      if (a.d !== b.d) return a.d > b.d
      const byPage = a.page === b.page ? 0 : byteCompare(a.page, b.page)
      return byPage !== 0 ? byPage > 0 : a.idx > b.idx
    }
    const best: Cand[] = [] // nearest first, at most topK
    const consider = (page: string, idx: number, v: Float32Array) => {
      let sum = 0
      for (let i = 0; i < dim; i++) {
        const diff = v[i] - query[i]
        sum += diff * diff
      }
      let d = Math.fround(sum)
      if (Number.isNaN(d)) d = Number.POSITIVE_INFINITY
      if (best.length === topK && d > best[topK - 1].d) return
      const cand: Cand = { d, page, idx }
      if (best.length === topK && !worse(best[topK - 1], cand)) return
      let at = best.length
      while (at > 0 && worse(best[at - 1], cand)) at--
      best.splice(at, 0, cand)
      if (best.length > topK) best.pop()
    }

    const cached = this.cache.get(project)
    if (cached && cached.dim === dim) {
      for (const r of cached.rows) consider(r.page, r.idx, r.v)
    } else {
      this.forget(project)
      // Keep copies while scanning, unless the project is too big to keep.
      let keep: CachedProject | null = { dim, bytes: 0, rows: [] }
      const room = VECTOR_CACHE_MAX_BYTES - this.cacheBytes
      const cursor = this.sql.exec("SELECT page_id, chunk_index, vector FROM vector_chunks WHERE project = ?", project)
      for (const row of cursor.raw()) {
        const buf = row[2] as ArrayBuffer
        if (buf.byteLength !== dim * 4) continue
        const v = new Float32Array(buf) // a view, no copy
        const page = row[0] as string
        const idx = Number(row[1])
        consider(page, idx, v)
        if (keep) {
          keep.bytes += buf.byteLength + page.length * 2 + 32
          if (keep.bytes > room) keep = null
          else keep.rows.push({ page, idx, v: new Float32Array(v) })
        }
      }
      this.lastCost.rowsRead += cursor.rowsRead
      if (keep) {
        this.cache.set(project, keep)
        this.cacheBytes += keep.bytes
      }
    }

    return best.map((c) => {
      const [text] = this.run(
        "SELECT heading_path, chunk_text FROM vector_chunks WHERE project = ? AND page_id = ? AND chunk_index = ?",
        project,
        c.page,
        c.idx,
      )
      return {
        chunk_id: `${c.page}#${c.idx}`,
        page_id: c.page,
        chunk_index: c.idx,
        chunk_text: text.chunk_text as string,
        heading_path: text.heading_path as string,
        score: Math.fround(1 / (1 + c.d)),
      }
    })
  }
}
