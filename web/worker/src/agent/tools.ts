// The chat agent's server tools: port of the tool bodies in
// src-tauri/src/agent/tools.rs (wiki.search, wiki.read_page, source.search,
// graph.search, wiki.write_page, workspace.write_file/append_file) plus
// skill.read_file from runtime.rs. Each returns the JSON the Rust tool returns
// or throws the Rust error string. Contract: web/design/AGENT-CONTRACT.md.
//
// Paths in inputs and outputs are project-relative, as in Rust; `project` is
// the virtual project path (`/projects/<name>`).
import type { ChangeLog } from "../changes"
import { readCache } from "../commands/fs"
import { loadWikiPages, vectorPagesFor, type SearchCtx } from "../commands/wiki"
import { recordFileVersion } from "../history"
import { baseName, byteCompare, extOf, isWithin, normalizeVirtualPath, parentOf } from "../paths"
import { osMessage, type Vfs } from "../vfs"
import { searchPages } from "../wiki"
import { asciiLower, nameStem, rustTrim, walkOrderCompare } from "../wiki/rust"
import { attachLatestVersion, buildKnowledgeGraphSnapshot, serializeContext, type KnowledgeContext } from "./knowledge"
import { readActiveSkillFile } from "./skill-read"
import { loadProjectSkills } from "./skills"
import {
  byteFind,
  collapseMarkdownPreview,
  extractMarkdownTitle,
  isHiddenRel,
  isPublicReadRel,
  normalizeRelPath,
  normalizeWikiWritePath,
  normalizeWorkspaceWritePath,
  snippetAroundByte,
  sourceQueryTerms,
  toolQuery,
  toolTopK,
  trimText,
  type Input,
} from "./text"

// tools.rs:31-41. These are backend security boundaries, not UI limits.
const MAX_READ_PAGE_BYTES = 2 * 1024 * 1024
const MAX_WRITE_PAGE_BYTES = 2 * 1024 * 1024
const MAX_WORKSPACE_WRITE_BYTES = 2 * 1024 * 1024
const MAX_WORKSPACE_ROLLBACK_BYTES = 512 * 1024
const MAX_SOURCE_SEARCH_FILES = 10_000
const MAX_SOURCE_SNIPPET_CHARS = 500
export const AGENT_WORKSPACE_DIR = "agent-workspace"

const NOT_FOUND = "No such file or directory (os error 2)"
const INVALID_UTF8 = "stream did not contain valid UTF-8"

export interface AgentToolContext {
  vfs: Vfs
  now: () => number
  changes: ChangeLog
  /** For wiki.search with vectors; the command table always passes both. */
  vectors?: SearchCtx["vectors"]
  fetch?: SearchCtx["fetch"]
}

/** types.rs AgentReference as serde writes it (None fields left out). */
export interface AgentReference {
  title: string
  path: string
  kind: string
  snippet?: string
  score?: number
  knowledgeContext?: Record<string, unknown>
}

/**
 * safe_project_join (tools.rs:2651) for a rel that already passed the tool's
 * own checks. The VFS has no symlinks, so the canonical-path comparison is a
 * plain prefix check on the normalised virtual path.
 */
function safeJoin(root: string, rel: string): string {
  let abs: string
  try {
    abs = normalizeVirtualPath(`${root}/${rel}`)
  } catch {
    throw "path must be project-relative"
  }
  if (!isWithin(abs, root) || abs === root) throw "path escapes project directory"
  return abs
}

const utf8 = new TextEncoder()
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i])

/** workspace_rollback_snapshot (tools.rs:909): ≤ 512 KB of UTF-8, else nothing. */
function rollbackSnapshot(vfs: Vfs, path: string): string | undefined {
  const meta = vfs.stat(path)
  if (!meta || meta.isDir || meta.size > MAX_WORKSPACE_ROLLBACK_BYTES) return undefined
  try {
    return vfs.readText(path)
  } catch {
    return undefined
  }
}

function requiredString(input: Input, key: string, tool: string): string {
  const v = input[key]
  if (typeof v !== "string") throw `${tool} requires ${key}`
  return v
}

// ---- wiki.search (tools.rs:942 run_wiki_search) ----

async function wikiSearch(ctx: AgentToolContext, project: string, input: Input, embeddingConfig: unknown) {
  const query = toolQuery(input, "wiki.search")
  const topK = toolTopK(input)
  const includeContent = input.includeContent === true
  // The desktop reads the embedding settings from its app state; in the web
  // build the browser sends them with the call (tools.rs:942 run_wiki_search).
  const vectorResults =
    ctx.vectors && ctx.fetch && embeddingConfig !== undefined && embeddingConfig !== null
      ? await vectorPagesFor(ctx as SearchCtx, project, query, topK, { embeddingConfig }).catch(() => undefined)
      : undefined
  const pages = loadWikiPages(ctx.vfs, project)
  let search
  try {
    search = searchPages(pages, query, { topK, includeContent, vectorResults })
  } catch (e) {
    throw e instanceof Error ? e.message : e
  }
  // One scan for the whole call, reusing the pages search already loaded.
  const { contexts } = buildKnowledgeGraphSnapshot(pages)
  const references = search.results.map((result): AgentReference => {
    const related = result.graphRelatedTo ?? []
    const normalized = normalizeRelPath(result.path)
    const context = contexts.get(normalized)
    contexts.delete(normalized)
    if (context) context.relatedTo = related
    attachLatestVersion(ctx.vfs, project, normalized, context)
    const ref: AgentReference = { title: result.title, path: result.path, kind: related.length === 0 ? "wiki" : "graph" }
    if (rustTrim(result.snippet)) ref.snippet = result.snippet
    ref.score = result.score
    if (context) ref.knowledgeContext = serializeContext(context)
    return ref
  })
  return { mode: search.mode, tokenHits: search.tokenHits, vectorHits: search.vectorHits, graphHits: search.graphHits, references }
}

// ---- wiki.read_page (tools.rs:157, 2428) ----

function readWikiPage(vfs: Vfs, project: string, relPath: string): string {
  const rel = normalizeRelPath(relPath)
  if (!isPublicReadRel(rel) || !asciiLower(rel).startsWith("wiki/")) throw "wiki.read_page path must stay under wiki/"
  const path = safeJoin(project, rel)
  const meta = vfs.stat(path)
  if (!meta) throw `Failed to read page metadata: ${NOT_FOUND}`
  if (meta.isDir) throw "wiki.read_page path is not a file"
  if (meta.size > MAX_READ_PAGE_BYTES) throw "wiki.read_page file is too large"
  try {
    return vfs.readText(path)
  } catch (e) {
    throw `Failed to read wiki page: ${e instanceof TypeError ? INVALID_UTF8 : osMessage(e)}`
  }
}

function wikiReadPage(ctx: AgentToolContext, project: string, input: Input) {
  const path = typeof input.path === "string" ? rustTrim(input.path) : ""
  if (!path) throw "wiki.read_page requires path"
  const content = readWikiPage(ctx.vfs, project, path)
  const normalized = normalizeRelPath(path)
  const context = buildKnowledgeGraphSnapshot(loadWikiPages(ctx.vfs, project)).contexts.get(normalized)
  attachLatestVersion(ctx.vfs, project, normalized, context)
  return { path, content, knowledgeContext: context ? serializeContext(context) : null }
}

// ---- source.search (tools.rs:2510 search_sources) ----

const SOURCE_TEXT_EXTS = new Set(["md", "markdown", "org", "txt", "json", "csv", "tsv", "yaml", "yml", "xml", "html"])
const SOURCE_EXTRACTED_EXTS = new Set([
  "pdf", "doc", "docx", "docm", "ppt", "pps", "pot", "pptx", "pptm", "ppsx", "ppsm",
  "xls", "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf", "epub", "mobi",
])

function sourceSearch(ctx: AgentToolContext, project: string, input: Input): AgentReference[] {
  const query = toolQuery(input, "source.search")
  const topK = toolTopK(input)
  const root = `${project}/raw/sources`
  if (!ctx.vfs.stat(root)?.isDir) return []
  const lowerQuery = query.toLowerCase()
  const needles = [lowerQuery, ...sourceQueryTerms(lowerQuery)]
  // One listing query; files are read one by one and the walk stops at topK hits.
  const files = ctx.vfs
    .descendants(root)
    .filter((e) => !e.isDir)
    .map((e) => ({ path: e.path, rel: e.path.slice(project.length + 1) }))
    .sort((a, b) => walkOrderCompare(a.rel, b.rel))
  const refs: AgentReference[] = []
  let seenFiles = 0
  for (const f of files) {
    if (isHiddenRel(f.rel)) continue
    seenFiles++
    if (seenFiles > MAX_SOURCE_SEARCH_FILES) {
      console.warn(`[Agent] source.search stopped after ${MAX_SOURCE_SEARCH_FILES} files in ${project}`)
      break
    }
    const ext = extOf(f.path)
    let content: string | null = null
    if (SOURCE_TEXT_EXTS.has(ext)) {
      try {
        content = ctx.vfs.readText(f.path)
      } catch {
        content = null
      }
    } else if (SOURCE_EXTRACTED_EXTS.has(ext)) {
      content = readCache(ctx.vfs, f.path)
    }
    if (content === null) continue
    const lower = content.toLowerCase()
    let byteIdx = -1
    for (const needle of needles) {
      byteIdx = byteFind(lower, needle)
      if (byteIdx >= 0) break
    }
    if (byteIdx < 0) continue
    refs.push({ title: baseName(f.path), path: f.rel, kind: "source", snippet: snippetAroundByte(content, byteIdx, MAX_SOURCE_SNIPPET_CHARS) })
    if (refs.length >= topK) break
  }
  return refs
}

// ---- graph.search (tools.rs:2444 search_graph) ----

function graphSearch(ctx: AgentToolContext, project: string, input: Input): AgentReference[] {
  const query = toolQuery(input, "graph.search").toLowerCase()
  const topK = toolTopK(input)
  const { pages, contexts } = buildKnowledgeGraphSnapshot(loadWikiPages(ctx.vfs, project), query)
  const seeds = new Set(pages.filter((p) => p.matchesQuery).map((p) => p.path))
  if (seeds.size === 0) return []
  const hits: { ref: AgentReference; context: KnowledgeContext }[] = []
  for (const page of pages) {
    const context = contexts.get(page.path)
    if (!context) continue
    if (!page.matchesQuery && !page.neighbors.some((n) => seeds.has(n))) continue
    const relation = page.matchesQuery ? "matched entity" : "direct neighbor"
    hits.push({
      ref: {
        title: page.title,
        path: page.path,
        kind: "graph",
        snippet: `${relation}; ${context.linkCount} related link(s)`,
        score: (page.matchesQuery ? 10_000 : 5_000) + context.linkCount,
      },
      context,
    })
  }
  hits.sort((a, b) => b.ref.score! - a.ref.score! || byteCompare(a.ref.path, b.ref.path))
  // Rust reads the file history of every hit before cutting to topK; reading
  // only the kept ones gives the same output for less work.
  return hits.slice(0, topK).map(({ ref, context }) => {
    attachLatestVersion(ctx.vfs, project, ref.path, context)
    return { ...ref, knowledgeContext: serializeContext(context) }
  })
}

// ---- wiki.write_page (tools.rs:687 write_wiki_page_with_activity) ----

function wikiWritePage(ctx: AgentToolContext, project: string, input: Input) {
  const relPath = requiredString(input, "path", "wiki.write_page")
  const content = requiredString(input, "content", "wiki.write_page")
  const flag = "allowOverwrite" in input ? input.allowOverwrite : input.allow_overwrite
  const allowOverwrite = flag === true
  const bytes = utf8.encode(content)
  if (bytes.byteLength > MAX_WRITE_PAGE_BYTES) throw "wiki.write_page content is too large"
  const rel = normalizeWikiWritePath(relPath)
  const { vfs } = ctx
  if (!vfs.stat(project)?.isDir) throw `Failed to resolve project path: ${NOT_FOUND}`
  const path = safeJoin(project, rel)
  try {
    vfs.mkdirp(parentOf(path))
  } catch (e) {
    throw `Failed to create wiki page directory: ${osMessage(e)}`
  }
  // Create-only by default: text in retrieved context must not be able to
  // silently replace an existing page.
  const existing = vfs.stat(path)
  if (existing && !allowOverwrite) throw "wiki.write_page refuses to overwrite an existing page without allowOverwrite=true"
  const existedBefore = Boolean(existing && !existing.isDir)
  const previousBytes = existedBefore ? vfs.readBytes(path) : null
  const previousContent = rollbackSnapshot(vfs, path)
  recordFileVersion(vfs, path, "baseline", "before.wiki.write_page", ctx.now())
  try {
    vfs.writeBytes(path, bytes)
  } catch (e) {
    throw `Failed to replace wiki page: ${osMessage(e)}`
  }
  if (!sameBytes(vfs.readBytes(path), bytes)) {
    try {
      if (previousBytes) vfs.writeBytes(path, previousBytes)
      else vfs.remove(path)
    } catch (e) {
      throw `Persisted wiki page did not match the requested content, and rollback failed: ${osMessage(e)}`
    }
    throw "Persisted wiki page did not match the requested content; the previous state was restored"
  }
  recordFileVersion(vfs, path, "agent", "wiki.write_page", ctx.now())
  ctx.changes.record(project, rel, existedBefore ? "modified" : "created", ctx.now())
  const out: Record<string, unknown> = {
    title: extractMarkdownTitle(content) ?? (nameStem(baseName(rel)) || "Wiki page").replaceAll("-", " "),
    path: rel,
    kind: "wiki",
  }
  const snippet = trimText(collapseMarkdownPreview(content), 500)
  if (rustTrim(snippet)) out.snippet = snippet
  out.existedBefore = existedBefore
  if (previousContent !== undefined) out.previousContent = previousContent
  return out
}

// ---- workspace.write_file / workspace.append_file (tools.rs:830-940) ----

function workspaceWrite(ctx: AgentToolContext, project: string, input: Input, tool: "workspace.write_file" | "workspace.append_file") {
  const relPath = requiredString(input, "path", tool)
  const content = requiredString(input, "content", tool)
  const bytes = utf8.encode(content)
  if (bytes.byteLength > MAX_WORKSPACE_WRITE_BYTES) throw `${tool} content is too large`
  let rel: string
  try {
    rel = normalizeWorkspaceWritePath(relPath)
  } catch (e) {
    throw String(e).replaceAll("workspace.write_file", tool)
  }
  const { vfs } = ctx
  if (!vfs.stat(project)?.isDir) throw `${tool} project directory is not available`
  const workspace = `${project}/${AGENT_WORKSPACE_DIR}`
  try {
    vfs.mkdirp(workspace)
  } catch (e) {
    throw `${tool} failed to create workspace: ${osMessage(e)}`
  }
  const path = safeJoin(workspace, rel)
  try {
    vfs.mkdirp(parentOf(path))
  } catch (e) {
    throw `${tool} failed to create directory: ${osMessage(e)}`
  }
  const existing = vfs.stat(path)
  const existedBefore = Boolean(existing && !existing.isDir)
  const previousContent = rollbackSnapshot(vfs, path)
  recordFileVersion(vfs, path, "baseline", `before.${tool}`, ctx.now())
  let written = bytes
  try {
    if (tool === "workspace.append_file" && existedBefore) {
      const before = vfs.readBytes(path)
      written = new Uint8Array(before.byteLength + bytes.byteLength)
      written.set(before, 0)
      written.set(bytes, before.byteLength)
    }
    vfs.writeBytes(path, written)
  } catch (e) {
    throw `${tool} failed: ${osMessage(e)}`
  }
  recordFileVersion(vfs, path, "agent", tool, ctx.now())
  const shown = `${AGENT_WORKSPACE_DIR}/${rel}`
  ctx.changes.record(project, shown, existedBefore ? "modified" : "created", ctx.now())
  const out: Record<string, unknown> = { path: shown, bytes: written.byteLength, existedBefore }
  if (previousContent !== undefined) out.previousContent = previousContent
  return out
}

// ---- dispatch (tools.rs:108 BuiltinToolRegistry::execute) ----

/** Tools the browser loop runs itself or refuses; the server never runs them. */
const BROWSER_SIDE: Record<string, string> = {
  "shell.exec": "shell.exec is not available in the web version: there is no shell. Write files with workspace.write_file instead.",
  "anytxt.search": "anytxt.search is not available in the web version: AnyTXT is a program on your own computer.",
  "web.search": "web.search runs in the browser in the web version, not on the server.",
  "deep_research.run": "deep_research.run is not available in the web version.",
}

export function runAgentTool(
  ctx: AgentToolContext,
  project: string,
  tool: string,
  input: Input,
  skillIds: readonly string[],
  embeddingConfig?: unknown,
): unknown {
  switch (tool) {
    case "wiki.search":
      return wikiSearch(ctx, project, input, embeddingConfig)
    case "wiki.read_page":
      return wikiReadPage(ctx, project, input)
    case "source.search":
      return sourceSearch(ctx, project, input)
    case "graph.search":
      return graphSearch(ctx, project, input)
    case "wiki.write_page":
      return wikiWritePage(ctx, project, input)
    case "workspace.write_file":
    case "workspace.append_file":
      return workspaceWrite(ctx, project, input, tool)
    case "skill.read_file":
      return readActiveSkillFile(ctx.vfs, loadProjectSkills(ctx.vfs, project, skillIds), input)
  }
  if (Object.prototype.hasOwnProperty.call(BROWSER_SIDE, tool)) throw BROWSER_SIDE[tool]
  throw `Unknown Agent tool: ${tool}`
}
