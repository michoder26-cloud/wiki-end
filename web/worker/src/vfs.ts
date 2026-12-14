// Virtual filesystem over Durable Object SQLite.
// Paths passed in are already normalised (see paths.ts).
import { createHash } from "node:crypto"
import { ancestorsOf, baseName, byteCompare, parentOf } from "./paths"

export const CHUNK_BYTES = 1024 * 1024
/** Largest single file we accept (uploads, writes). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024

export interface Entry {
  path: string
  name: string
  isDir: boolean
  size: number
  mtime: number
  md5: string | null
}

/** Mirrors an io::Error kind, so commands can build the Rust-style message. */
export class FsError extends Error {
  constructor(
    readonly kind: "NotFound" | "IsADirectory" | "NotADirectory" | "AlreadyExists" | "TooLarge",
    message: string,
  ) {
    super(message)
  }
}

const OS_MESSAGES: Record<FsError["kind"], string> = {
  NotFound: "No such file or directory (os error 2)",
  IsADirectory: "Is a directory (os error 21)",
  NotADirectory: "Not a directory (os error 20)",
  AlreadyExists: "File exists (os error 17)",
  TooLarge: "File too large (os error 27)",
}

export function osMessage(err: unknown): string {
  if (err instanceof FsError) return err.message
  return err instanceof Error ? err.message : String(err)
}

type Row = Record<string, SqlStorageValue>

export class Vfs {
  private lastTime = 0

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly clock: () => number = Date.now,
  ) {
    const sql = storage.sql
    sql.exec(`CREATE TABLE IF NOT EXISTS entries (
      path TEXT PRIMARY KEY,
      parent TEXT NOT NULL,
      name TEXT NOT NULL,
      is_dir INTEGER NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      mtime INTEGER NOT NULL,
      md5 TEXT,
      chunks INTEGER NOT NULL DEFAULT 0
    )`)
    sql.exec("CREATE INDEX IF NOT EXISTS entries_parent ON entries(parent)")
    sql.exec(`CREATE TABLE IF NOT EXISTS chunks (
      path TEXT NOT NULL,
      idx INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (path, idx)
    )`)
    const row = sql.exec("SELECT MAX(mtime) AS m FROM entries").one() as Row
    this.lastTime = Number(row.m ?? 0)
  }

  private get sql(): SqlStorage {
    return this.storage.sql
  }

  /**
   * Strictly increasing timestamp. Workers freeze Date.now() during a request,
   * so two writes in one request would otherwise share an mtime, and the
   * `.cache` freshness check (cache mtime >= source mtime) would misfire.
   */
  private tick(): number {
    const now = Math.max(this.clock(), this.lastTime + 1)
    this.lastTime = now
    return now
  }

  stat(path: string): Entry | null {
    const rows = this.sql
      .exec("SELECT path, name, is_dir, size, mtime, md5 FROM entries WHERE path = ?", path)
      .toArray() as Row[]
    return rows.length ? toEntry(rows[0]) : null
  }

  exists(path: string): boolean {
    return this.stat(path) !== null
  }

  readBytes(path: string): Uint8Array {
    const e = this.stat(path)
    if (!e) throw new FsError("NotFound", OS_MESSAGES.NotFound)
    if (e.isDir) throw new FsError("IsADirectory", OS_MESSAGES.IsADirectory)
    const parts = this.sql
      .exec("SELECT data FROM chunks WHERE path = ? ORDER BY idx", path)
      .toArray() as Row[]
    const out = new Uint8Array(e.size)
    let off = 0
    for (const p of parts) {
      const buf = new Uint8Array(p.data as ArrayBuffer)
      out.set(buf, off)
      off += buf.byteLength
    }
    return out
  }

  /** Strict UTF-8 read like fs::read_to_string: throws TypeError on invalid bytes, keeps a BOM. */
  readText(path: string): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(this.readBytes(path))
  }

  /** mkdir -p. Throws NotADirectory if a file sits on the way. */
  mkdirp(path: string): void {
    const chain = [...ancestorsOf(path).reverse(), path]
    this.storage.transactionSync(() => {
      for (const dir of chain) {
        const e = this.stat(dir)
        if (e && !e.isDir) throw new FsError("NotADirectory", OS_MESSAGES.NotADirectory)
        if (!e) {
          this.sql.exec(
            "INSERT INTO entries (path, parent, name, is_dir, size, mtime) VALUES (?, ?, ?, 1, 0, ?)",
            dir,
            parentOf(dir),
            baseName(dir),
            this.tick(),
          )
        }
      }
    })
  }

  /** Make sure the parent exists (mkdir -p), failing like create_dir_all. */
  ensureParent(path: string): void {
    const parent = parentOf(path)
    if (parent !== "/") this.mkdirp(parent)
  }

  /** Write bytes to an existing-parent path. Overwrites files; refuses directories. */
  writeBytes(path: string, bytes: Uint8Array): void {
    if (bytes.byteLength > MAX_FILE_BYTES) throw new FsError("TooLarge", OS_MESSAGES.TooLarge)
    const parent = parentOf(path)
    const pe = parent === "/" ? null : this.stat(parent)
    if (parent !== "/" && (!pe || !pe.isDir)) {
      throw new FsError(pe ? "NotADirectory" : "NotFound", pe ? OS_MESSAGES.NotADirectory : OS_MESSAGES.NotFound)
    }
    const existing = this.stat(path)
    if (existing?.isDir) throw new FsError("IsADirectory", OS_MESSAGES.IsADirectory)
    const md5 = createHash("md5").update(bytes).digest("hex")
    const nChunks = Math.ceil(bytes.byteLength / CHUNK_BYTES)
    this.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM chunks WHERE path = ?", path)
      for (let i = 0; i < nChunks; i++) {
        const part = bytes.subarray(i * CHUNK_BYTES, Math.min((i + 1) * CHUNK_BYTES, bytes.byteLength))
        this.sql.exec("INSERT INTO chunks (path, idx, data) VALUES (?, ?, ?)", path, i, part.slice().buffer)
      }
      this.sql.exec(
        `INSERT INTO entries (path, parent, name, is_dir, size, mtime, md5, chunks)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime,
           md5 = excluded.md5, chunks = excluded.chunks`,
        path,
        parent,
        baseName(path),
        bytes.byteLength,
        this.tick(),
        md5,
        nChunks,
      )
    })
  }

  writeText(path: string, text: string): void {
    this.writeBytes(path, new TextEncoder().encode(text))
  }

  /** Create a file only if it does not exist yet (O_CREAT|O_EXCL). */
  createNewText(path: string, text: string): void {
    if (this.exists(path)) throw new FsError("AlreadyExists", OS_MESSAGES.AlreadyExists)
    this.writeText(path, text)
  }

  /** Direct children, unsorted. */
  children(dir: string): Entry[] {
    const rows = this.sql
      .exec("SELECT path, name, is_dir, size, mtime, md5 FROM entries WHERE parent = ?", dir)
      .toArray() as Row[]
    return rows.map(toEntry)
  }

  /** Directories first, then byte order of the name (fs.rs build_tree sort). */
  sortedChildren(dir: string): Entry[] {
    return this.children(dir).sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      return byteCompare(a.name, b.name)
    })
  }

  /** Every entry strictly below `dir` (any depth). */
  descendants(dir: string): Entry[] {
    const lo = dir + "/"
    const hi = dir + "0" // '0' is the code unit right after '/'
    const rows = this.sql
      .exec("SELECT path, name, is_dir, size, mtime, md5 FROM entries WHERE path >= ? AND path < ?", lo, hi)
      .toArray() as Row[]
    return rows.map(toEntry)
  }

  /** Remove a file, or a directory and everything under it. */
  remove(path: string): void {
    const e = this.stat(path)
    if (!e) throw new FsError("NotFound", OS_MESSAGES.NotFound)
    const lo = path + "/"
    const hi = path + "0"
    this.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM chunks WHERE path = ?", path)
      this.sql.exec("DELETE FROM entries WHERE path = ?", path)
      if (e.isDir) {
        this.sql.exec("DELETE FROM chunks WHERE path >= ? AND path < ?", lo, hi)
        this.sql.exec("DELETE FROM entries WHERE path >= ? AND path < ?", lo, hi)
      }
    })
  }

  /** Total bytes stored in files (for the usage display). */
  usage(): { files: number; bytes: number } {
    const r = this.sql.exec("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM entries WHERE is_dir = 0").one() as Row
    return { files: Number(r.n), bytes: Number(r.b) }
  }
}

function toEntry(r: Row): Entry {
  return {
    path: r.path as string,
    name: r.name as string,
    isDir: Number(r.is_dir) === 1,
    size: Number(r.size),
    mtime: Number(r.mtime),
    md5: (r.md5 as string | null) ?? null,
  }
}
