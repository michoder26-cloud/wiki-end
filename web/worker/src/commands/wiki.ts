// Search and link commands (search.rs, fs.rs, project_maintenance.rs), wired to
// the pure ports in ../wiki. Pages are loaded from the VFS through a small cache
// that lives as long as the Durable Object instance and follows every change
// (it compares each file's mtime and size before reusing a decoded text).
import { recordFileVersion } from "../history"
import { isWithin, normalizeVirtualPath } from "../paths"
import type { Vfs } from "../vfs"
import {
  findRelatedPages,
  missingPageBody,
  nextFreeStem,
  pageLinks,
  rankVectorPages,
  rebuildWikiIndex,
  resolveTopK,
  safeMissingPageStem,
  searchPages,
  validateMissingPageContent,
  validateMissingPageTitle,
  type PageVectorResult,
  type WikiFile,
} from "../wiki"
import { fetchEmbeddingWithRetry, parseEmbeddingConfig, type Fetcher } from "../embedding"
import type { VectorStore } from "../vectors"
import { rustTrim } from "../wiki/rust"
import { optBool, optInt, str, type Args } from "./args"
import { f32Array } from "./vector"

interface Ctx {
  vfs: Vfs
  now: () => number
}

export interface SearchCtx extends Ctx {
  vectors: VectorStore
  fetch: Fetcher
}

const NOT_FOUND = "No such file or directory (os error 2)"
const INVALID_UTF8 = "stream did not contain valid UTF-8"
/** Bigger files are read every time instead of kept in memory. */
const CACHE_MAX_FILE_BYTES = 2 * 1024 * 1024

type Cached = { mtime: number; size: number; text: string | null }
const caches = new WeakMap<Vfs, Map<string, Cached>>()

function textOf(vfs: Vfs, path: string, mtime: number, size: number): string | null {
  let cache = caches.get(vfs)
  if (!cache) caches.set(vfs, (cache = new Map()))
  const hit = cache.get(path)
  if (hit && hit.mtime === mtime && hit.size === size) return hit.text
  let text: string | null
  try {
    text = vfs.readText(path)
  } catch {
    text = null // not UTF-8: Rust's read_to_string fails and the page is skipped
  }
  if (size <= CACHE_MAX_FILE_BYTES) cache.set(path, { mtime, size, text })
  else cache.delete(path)
  return text
}

/** Every UTF-8 file under <project>/wiki as project-relative pages. */
export function loadWikiPages(vfs: Vfs, project: string, opts: { strict?: boolean } = {}): WikiFile[] {
  const wiki = `${project}/wiki`
  if (!vfs.stat(wiki)?.isDir) return []
  const pages: WikiFile[] = []
  const live = new Set<string>()
  for (const e of vfs.descendants(wiki)) {
    if (e.isDir) continue
    live.add(e.path)
    const text = textOf(vfs, e.path, e.mtime, e.size)
    if (text === null) {
      if (opts.strict && e.name.toLowerCase().endsWith(".md")) throw INVALID_UTF8
      continue
    }
    pages.push({ rel: e.path.slice(project.length + 1), content: text })
  }
  // Forget deleted files of this project.
  const cache = caches.get(vfs)
  if (cache) for (const key of cache.keys()) if (isWithin(key, wiki) && !live.has(key)) cache.delete(key)
  return pages
}

/** The ports throw Error objects; the UI expects Rust's plain strings. */
function plain<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    throw e instanceof Error ? e.message : e
  }
}

/** fs::canonicalize on a project path: it must exist. */
function existingProject(vfs: Vfs, raw: string, prefix: string): string {
  let p: string
  try {
    p = normalizeVirtualPath(raw)
  } catch {
    throw `${prefix}: ${NOT_FOUND}`
  }
  if (!vfs.exists(p)) throw `${prefix}: ${NOT_FOUND}`
  return p
}

/** search.rs:317 validate_query_embedding */
function validateQueryEmbedding(v: Float32Array): Float32Array {
  if (v.length === 0) throw "queryEmbedding must not be empty"
  if (v.some((x) => !Number.isFinite(x))) throw "queryEmbedding must contain only finite numbers"
  return v
}

/**
 * search.rs:294 resolve_query_embedding: an explicit vector wins; otherwise an
 * enabled config with endpoint and model embeds the query. A failed request
 * only turns vectors off for this search (Rust logs and carries on).
 */
async function resolveQueryEmbedding(ctx: SearchCtx, args: Args, query: string): Promise<Float32Array | undefined> {
  const op = "search_project"
  const explicit = args.queryEmbedding
  const rawCfg = args.embeddingConfig
  const cfg = rawCfg === null || rawCfg === undefined ? undefined : parseEmbeddingConfig(rawCfg, "embeddingConfig", op)
  if (explicit !== null && explicit !== undefined) return validateQueryEmbedding(f32Array(explicit, op, "queryEmbedding"))
  if (!cfg || !cfg.enabled || rustTrim(cfg.endpoint).length === 0 || rustTrim(cfg.model).length === 0) return undefined
  // Rust would still make the request and then fail with "query is required".
  if (rustTrim(query).length === 0) return undefined
  try {
    return validateQueryEmbedding(Float32Array.from(await fetchEmbeddingWithRetry(query, cfg, 0, { fetcher: ctx.fetch })))
  } catch (err) {
    console.warn(`[Search] embedding disabled for this request: ${String(err)}`)
    return undefined
  }
}

export async function searchProject(ctx: SearchCtx, args: Args): Promise<unknown> {
  const op = "search_project"
  const project = existingProject(ctx.vfs, str(args, "projectPath", op), "Failed to resolve project path")
  const query = str(args, "query", op)
  const topK = args.topK === null || args.topK === undefined ? null : optInt(args, "topK") ?? -1
  const includeContent = optBool(args, "includeContent") ?? null
  const limit = plain(() => resolveTopK(topK))
  const vectorResults = await vectorPagesFor(ctx, project, query, limit, args)
  return plain(() => searchPages(loadWikiPages(ctx.vfs, project), query, { topK, includeContent, vectorResults }))
}

/**
 * The meaning-based half of search_project (search.rs:294-315, 439, 802-852):
 * embed the query (or take `queryEmbedding`), then rank pages from the
 * project's chunks. Undefined when vectors are off or anything fails, so the
 * caller keeps its keyword results. Also used by the chat agent's wiki.search.
 */
export async function vectorPagesFor(
  ctx: SearchCtx,
  project: string,
  query: string,
  limit: number,
  args: Args,
): Promise<PageVectorResult[] | undefined> {
  const embedding = await resolveQueryEmbedding(ctx, args, query)
  if (!embedding || rustTrim(query).length === 0) return undefined
  // max(limit, 10) pages from max(3 x that, 30) chunks
  const pagesWanted = Math.max(limit, 10)
  try {
    return rankVectorPages(ctx.vectors.search(project, embedding, Math.max(pagesWanted * 3, 30)), pagesWanted)
  } catch (err) {
    console.warn(`[Search] vector search failed; falling back to keyword results: ${String(err)}`)
    return undefined
  }
}

export function getPageLinks(ctx: Ctx, args: Args): unknown {
  const project = existingProject(ctx.vfs, str(args, "projectPath", "get_page_links"), "Failed to resolve project path")
  const file = existingProject(ctx.vfs, str(args, "filePath", "get_page_links"), "Failed to resolve page path")
  const meta = ctx.vfs.stat(file)
  if (!isWithin(file, `${project}/wiki`) || !meta || meta.isDir || !file.endsWith(".md")) {
    throw "Page links target must be an existing Markdown file under wiki/"
  }
  return plain(() => pageLinks(loadWikiPages(ctx.vfs, project), file.slice(project.length + 1)))
}

export function findRelatedWikiPages(ctx: Ctx, args: Args): string[] {
  const raw = str(args, "projectPath", "find_related_wiki_pages")
  const sourceName = str(args, "sourceName", "find_related_wiki_pages")
  let project: string
  try {
    project = normalizeVirtualPath(raw)
  } catch {
    return []
  }
  if (!ctx.vfs.stat(`${project}/wiki`)?.isDir) return []
  return plain(() => findRelatedPages(loadWikiPages(ctx.vfs, project), sourceName, project)).map((rel) => `${project}/${rel}`)
}

/** fs.rs:1413-1494 */
export function createMissingWikiPage(ctx: Ctx, args: Args): string {
  const op = "create_missing_wiki_page"
  const project = existingProject(ctx.vfs, str(args, "projectPath", op), "Failed to resolve project path")
  const title = plain(() => validateMissingPageTitle(str(args, "title", op)))
  const content = typeof args.content === "string" ? args.content : undefined
  if (content !== undefined) plain(() => validateMissingPageContent(content))
  if (!ctx.vfs.stat(`${project}/wiki`)?.isDir) throw `Failed to resolve wiki directory: ${NOT_FOUND}`
  const dir = `${project}/wiki/concepts`
  try {
    ctx.vfs.mkdirp(dir)
  } catch (e) {
    throw `Failed to create wiki concepts directory: ${(e as Error).message}`
  }
  const stem = plain(() => nextFreeStem(safeMissingPageStem(title), (rel) => ctx.vfs.exists(`${project}/${rel}`)))
  const rel = `wiki/concepts/${stem}.md`
  const target = `${project}/${rel}`
  const body = plain(() => missingPageBody(title, content, new Date(ctx.now()).toISOString().slice(0, 10)))
  try {
    ctx.vfs.createNewText(target, body)
  } catch (e) {
    throw `Failed to reserve missing-link page: ${(e as Error).message}`
  }
  recordFileVersion(ctx.vfs, target, "agent", "wiki.missing_link.create", ctx.now())
  return rel
}

/** project_maintenance.rs:294-355. The VFS write is atomic, so no temp file. */
export function rebuildIndex(ctx: Ctx, args: Args): { pages: number; groups: number } {
  const project = normalizeVirtualPath(str(args, "projectPath", "rebuild_wiki_index"))
  if (!ctx.vfs.stat(`${project}/wiki`)?.isDir) throw `Failed to enumerate wiki pages: IO error for operation on ${project}/wiki: ${NOT_FOUND}`
  const result = plain(() => rebuildWikiIndex(loadWikiPages(ctx.vfs, project, { strict: true })))
  ctx.vfs.writeText(`${project}/wiki/index.md`, result.content)
  return { pages: result.pages, groups: result.groups }
}
