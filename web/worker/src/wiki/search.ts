// Port of src-tauri/src/commands/search.rs (llm_wiki v0.6.13): keyword search,
// title and image extraction, snippets, the vector branches (search.rs:434-472,
// 497-539, 794-926) and the one-hop graph blend. Everything here is pure: the
// command layer (commands/wiki.ts) embeds the query, asks the vector store for
// chunks and passes the ranked pages in as `vectorResults`. Without them the
// result is the keyword-only search, byte for byte.

import { extractGraphLinks } from "./wikilinks"
import {
  asciiLower,
  baseNameOf,
  charCount,
  chars,
  cmpStr,
  f32Json,
  isRustWhitespace,
  nameExtension,
  pathFileName,
  pathStem,
  rustLines,
  rustTrim,
  trimChars,
  trimEndMatches,
  trimMatchesBy,
  trimStartMatches,
  utf8CharLen,
  utf8Len,
  wikiWalk,
  type WikiFile,
} from "./rust"

// search.rs:12-26
const DEFAULT_RESULTS = 20
const MAX_RESULTS = 50
const RRF_K = 60.0
const FILENAME_EXACT_BONUS = 200.0
const PHRASE_IN_TITLE_BONUS = 50.0
const PHRASE_IN_CONTENT_PER_OCC = 20.0
const MAX_PHRASE_OCC_COUNTED = 10
const TITLE_TOKEN_WEIGHT = 5.0
const CONTENT_TOKEN_WEIGHT = 1.0
const SNIPPET_CONTEXT = 80
export const MAX_SEARCH_FILES = 10_000
const MIN_GRAPH_RESULT_RATIO = 0.15
const MAX_GRAPH_RESULT_RATIO = 0.3
const MAX_GRAPH_SEEDS = 20

/** search.rs:30 SearchImageRef (camelCase). */
export interface SearchImageRef {
  url: string
  alt: string
}

/**
 * search.rs:37 ProjectSearchResult as serde emits it: `vectorScore` only when
 * the page had a vector match, `content` only with includeContent, and
 * `graphRelatedTo` only when non-empty.
 */
export interface ProjectSearchResult {
  path: string
  title: string
  snippet: string
  titleMatch: boolean
  score: number
  vectorScore?: number
  images: SearchImageRef[]
  content?: string
  graphRelatedTo?: string[]
}

/** search.rs:54 ProjectSearchResponse. */
export interface ProjectSearchResponse {
  mode: string
  results: ProjectSearchResult[]
  tokenHits: number
  vectorHits: number
  graphHits: number
}

export interface SearchOptions {
  /** Default 20, clamped to 1..50 (search.rs:122, 337). */
  topK?: number | null
  /** Default false (search.rs:123). */
  includeContent?: boolean | null
  /**
   * Pages from rankVectorPages for the embedded query (search.rs:437-462).
   * Undefined or null when there was no query vector or the vector search
   * failed; an empty list behaves exactly like undefined.
   */
  vectorResults?: readonly PageVectorResult[] | null
}

/** vectorstore.rs:28 ChunkSearchResult, as the vector store returns it. `score` is an f32. */
export interface ChunkHit {
  chunk_id: string
  page_id: string
  chunk_index: number
  chunk_text: string
  heading_path: string
  score: number
}

/** search.rs:795 PageVectorResult. `score` is an f32. */
export interface PageVectorResult {
  id: string
  score: number
  chunkText: string
  headingPath: string
}

/** Internal row: mirrors the Rust struct before serialisation. */
interface Row {
  path: string
  title: string
  snippet: string
  titleMatch: boolean
  score: number
  vectorScore?: number
  images: SearchImageRef[]
  content: string | undefined
  graphRelatedTo: string[]
}

interface GraphPage {
  path: string
  title: string
  content: string
  links: string[]
}

// search.rs:1029-1050
const CJK_SEPARATORS = new Set(["，", "。", "！", "？", "、", "；", "：", "“", "”", "‘", "’", "（", "）", "·", "～", "…"])

function isQuerySeparator(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0
  return (
    isRustWhitespace(cp) ||
    // char::is_ascii_punctuation
    (cp >= 0x21 && cp <= 0x2f) ||
    (cp >= 0x3a && cp <= 0x40) ||
    (cp >= 0x5b && cp <= 0x60) ||
    (cp >= 0x7b && cp <= 0x7e) ||
    CJK_SEPARATORS.has(ch)
  )
}

// search.rs:1052-1097
const STOP_WORDS = new Set([
  "的", "是", "了", "什么", "在", "有", "和", "与", "对", "从",
  "the", "is", "a", "an", "what", "how", "are", "was", "were", "do", "does", "did",
  "be", "been", "being", "have", "has", "had", "it", "its", "in", "on", "at", "to",
  "for", "of", "with", "by", "this", "that", "these", "those",
])

function isStopWord(token: string): boolean {
  return STOP_WORDS.has(token)
}

/** Split on separator chars like Rust `str::split(pred)` (keeps empties). */
function splitBy(s: string, pred: (ch: string) => boolean): string[] {
  const out: string[] = []
  let cur = ""
  for (const ch of s) {
    if (pred(ch)) {
      out.push(cur)
      cur = ""
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

/** Sorted, de-duplicated in UTF-8 byte order (a Rust BTreeSet<String>). */
function btreeSet(items: Iterable<string>): string[] {
  return Array.from(new Set(items)).sort(cmpStr)
}

/** search.rs:995 tokenize_query. */
export function tokenizeQuery(query: string): string[] {
  const raw = splitBy(query.toLowerCase(), isQuerySeparator)
    .filter((t) => charCount(t) > 1)
    .filter((t) => !isStopWord(t))
  const out: string[] = []
  for (const token of raw) {
    const cs = chars(token)
    // search.rs:1007 CJK = U+3400..=U+9FFF
    const hasCjk = cs.some((c) => {
      const cp = c.codePointAt(0) ?? 0
      return cp >= 0x3400 && cp <= 0x9fff
    })
    if (hasCjk && cs.length > 2) {
      for (let i = 0; i + 1 < cs.length; i++) out.push(cs[i] + cs[i + 1])
      for (const c of cs) if (!isStopWord(c)) out.push(c)
      out.push(token)
    } else {
      out.push(token)
    }
  }
  return btreeSet(out)
}

/** search.rs:1099 trim_query_punctuation. */
function trimQueryPunctuation(value: string): string {
  return trimMatchesBy(value, isQuerySeparator)
}

/** search.rs:1103 token_match_score. */
function tokenMatchScore(text: string, tokens: readonly string[]): number {
  const lower = text.toLowerCase()
  return tokens.filter((t) => lower.includes(t)).length
}

/** search.rs:1111 count_occurrences (non-overlapping, like match_indices). */
function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0
  let n = 0
  let at = haystack.indexOf(needle)
  while (at !== -1) {
    n++
    at = haystack.indexOf(needle, at + needle.length)
  }
  return n
}

/** search.rs:1118 extract_title. */
export function extractTitle(content: string, fileName: string): string {
  const hasFrontmatter = content.startsWith("---")
  let inFrontmatter = hasFrontmatter
  let frontmatterClosed = false
  const lines = rustLines(content)
  for (let i = hasFrontmatter ? 1 : 0; i < lines.length; i++) {
    const trimmed = rustTrim(lines[i])
    if (inFrontmatter && trimmed === "---") {
      inFrontmatter = false
      frontmatterClosed = true
      continue
    }
    if (inFrontmatter && trimmed.startsWith("title:")) {
      return trimChars(trimChars(rustTrim(trimStartMatches(trimmed, "title:")), '"'), "'")
    }
    if (hasFrontmatter && !frontmatterClosed) continue
    if (trimmed.startsWith("# ")) return rustTrim(trimmed.slice(2))
  }
  return trimEndMatches(fileName, ".md").replaceAll("-", " ")
}

/** search.rs:1147 extract_image_refs. */
export function extractImageRefs(content: string): SearchImageRef[] {
  const out: SearchImageRef[] = []
  const seen = new Set<string>()
  let rest = content
  for (;;) {
    const start = rest.indexOf("![")
    if (start === -1) break
    rest = rest.slice(start + 2)
    const altEnd = rest.indexOf("](")
    if (altEnd === -1) break
    const alt = rest.slice(0, altEnd)
    rest = rest.slice(altEnd + 2)
    const urlEnd = rest.indexOf(")")
    if (urlEnd === -1) break
    const url = rest.slice(0, urlEnd)
    const hasWhitespace = chars(url).some((c) => isRustWhitespace(c.codePointAt(0) ?? 0))
    if (rustTrim(url).length > 0 && !hasWhitespace && !seen.has(url)) {
      seen.add(url)
      out.push({ url, alt })
    }
    rest = rest.slice(urlEnd + 1)
  }
  return out
}

/**
 * search.rs:1718 build_snippet. Rust finds the match as a byte offset in the
 * *lowercased* text and then picks the first char of the *original* text at
 * or after that byte, so we do the same in UTF-8 byte space. This only
 * differs from a plain char search when lowercasing changes a char's UTF-8
 * length (for example U+0130).
 */
export function buildSnippet(content: string, query: string): string {
  const lower = content.toLowerCase()
  const q = query.toLowerCase()
  const at = lower.indexOf(q)
  const idx = at === -1 ? 0 : utf8Len(lower.slice(0, at))
  const cs = chars(content)
  if (cs.length === 0) return ""
  let matchChar = cs.length - 1
  let byte = 0
  for (let i = 0; i < cs.length; i++) {
    if (byte >= idx) {
      matchChar = i
      break
    }
    byte += utf8CharLen(cs[i])
  }
  const queryChars = Math.max(charCount(query), 1)
  const startChar = Math.max(matchChar - SNIPPET_CONTEXT, 0)
  const endChar = Math.min(matchChar + queryChars + SNIPPET_CONTEXT, cs.length)
  let snippet = cs.slice(startChar, endChar).join("").replaceAll("\n", " ")
  if (startChar > 0) snippet = `...${snippet}`
  if (endChar < cs.length) snippet += "..."
  return snippet
}

/** search.rs:928 score_file. */
function scoreFile(
  rel: string,
  content: string,
  tokens: readonly string[],
  queryPhrase: string,
  query: string,
  includeContent: boolean,
): Row | undefined {
  const fileName = baseNameOf(rel)
  const title = extractTitle(content, fileName)
  const titleText = `${title} ${fileName}`
  const titleLower = titleText.toLowerCase()
  const contentLower = content.toLowerCase()
  const stem = trimEndMatches(fileName, ".md").toLowerCase()

  const filenameExact = queryPhrase.length > 0 && stem === queryPhrase
  const titleHasPhrase = queryPhrase.length > 0 && titleLower.includes(queryPhrase)
  const contentPhraseOcc = Math.min(countOccurrences(contentLower, queryPhrase), MAX_PHRASE_OCC_COUNTED)
  const titleTokenScore = tokenMatchScore(titleText, tokens)
  const contentTokenScore = tokenMatchScore(content, tokens)

  if (!filenameExact && !titleHasPhrase && contentPhraseOcc === 0 && titleTokenScore === 0 && contentTokenScore === 0) {
    return undefined
  }

  // search.rs:960-970, same evaluation order as Rust
  const score =
    (filenameExact ? FILENAME_EXACT_BONUS : 0.0) +
    (titleHasPhrase ? PHRASE_IN_TITLE_BONUS : 0.0) +
    contentPhraseOcc * PHRASE_IN_CONTENT_PER_OCC +
    titleTokenScore * TITLE_TOKEN_WEIGHT +
    contentTokenScore * CONTENT_TOKEN_WEIGHT

  // search.rs:972-980
  const snippetAnchor =
    contentPhraseOcc > 0 ? queryPhrase : (tokens.find((t) => contentLower.includes(t)) ?? query)

  return {
    path: rel,
    title,
    snippet: buildSnippet(content, snippetAnchor),
    titleMatch: titleTokenScore > 0 || titleHasPhrase,
    score,
    images: extractImageRefs(content),
    content: includeContent ? content : undefined,
    graphRelatedTo: [],
  }
}

/** search.rs:782 search_mode. */
export function searchMode(tokenRankEmpty: boolean, vectorHits: number, graphHits: number): string {
  if (graphHits > 0) return "hybrid"
  if (vectorHits === 0) return "keyword"
  if (tokenRankEmpty) return "vector"
  return "hybrid"
}

/** search.rs:545 graph_result_quota. */
export function graphResultQuota(limit: number, vectorHits: number): number {
  if (limit < 2) return 0
  const vectorCoverage = Math.min(vectorHits, limit) / limit
  const ratio = MAX_GRAPH_RESULT_RATIO - (MAX_GRAPH_RESULT_RATIO - MIN_GRAPH_RESULT_RATIO) * vectorCoverage
  return Math.min(Math.max(Math.ceil(limit * ratio), 1), limit - 1)
}

/** search.rs:695 normalize_graph_alias. */
function normalizeGraphAlias(value: string): string {
  const head = value.split("#")[0]
  return trimEndMatches(rustTrim(head), ".md").replaceAll("\\", "/").replaceAll(" ", "-").toLowerCase()
}

/** Comparator for (score desc, path asc), search.rs:421-427, 474-479, 628-633. */
function byScoreThenPath(a: { score: number; path: string }, b: { score: number; path: string }): number {
  if (b.score > a.score) return 1
  if (b.score < a.score) return -1
  return cmpStr(a.path, b.path)
}

/** search.rs:555 blend_graph_results. Returns [results, graphHits]. */
function blendGraphResults(
  ranked: Row[],
  pages: Map<string, GraphPage>,
  limit: number,
  vectorHits: number,
  includeContent: boolean,
): [Row[], number] {
  if (ranked.length === 0 || pages.size === 0) return [ranked.slice(0, limit), 0]

  // BTreeMap iteration order = byte order of the normalised path.
  const pageKeys = Array.from(pages.keys()).sort(cmpStr)

  // search.rs:567-579 — later inserts overwrite earlier ones.
  const aliases = new Map<string, string>()
  for (const key of pageKeys) {
    const p = pages.get(key)!
    const wikiRelative = p.path.startsWith("wiki/") ? p.path.slice("wiki/".length) : p.path
    const stem = pathStem(p.path)
    for (const alias of [p.path, wikiRelative, stem, p.title]) {
      aliases.set(normalizeGraphAlias(alias), key)
    }
  }

  // search.rs:581-599
  const adjacency = new Map<string, Set<string>>()
  const link = (from: string, to: string) => {
    let set = adjacency.get(from)
    if (!set) adjacency.set(from, (set = new Set()))
    set.add(to)
  }
  for (const source of pageKeys) {
    for (const l of pages.get(source)!.links) {
      const target = aliases.get(normalizeGraphAlias(l))
      if (target === undefined || target === source) continue
      link(source, target)
      link(target, source)
    }
  }

  // search.rs:601-625
  const seedPaths = ranked.slice(0, Math.min(limit, MAX_GRAPH_SEEDS)).map((r) => r.path)
  const seedSet = new Set(seedPaths)
  const candidateScores = new Map<string, number>()
  const candidateSeeds = new Map<string, Set<string>>()
  seedPaths.forEach((seed, rank) => {
    const neighbors = adjacency.get(seed)
    if (!neighbors) return
    for (const neighbor of btreeSet(neighbors)) {
      if (seedSet.has(neighbor)) continue
      candidateScores.set(neighbor, (candidateScores.get(neighbor) ?? 0) + 1.0 / (rank + 1))
      const seedPage = pages.get(seed)
      if (seedPage) {
        let set = candidateSeeds.get(neighbor)
        if (!set) candidateSeeds.set(neighbor, (set = new Set()))
        set.add(seedPage.title)
      }
    }
  })

  // search.rs:627-638
  const candidates = Array.from(candidateScores.keys())
    .sort(cmpStr)
    .map((path) => ({ path, score: candidateScores.get(path)! }))
    .sort(byScoreThenPath)
    .slice(0, graphResultQuota(limit, vectorHits))
  if (candidates.length === 0) return [ranked.slice(0, limit), 0]

  // search.rs:640-657
  const selected = new Set(candidates.map((c) => c.path))
  const existing = new Map<string, Row>()
  const rankedPaths: string[] = []
  for (const r of ranked) {
    rankedPaths.push(r.path)
    existing.set(r.path, r)
  }
  const graphCount = candidates.length
  const baseLimit = Math.max(limit - graphCount, 0)
  const base: Row[] = rankedPaths
    .filter((p) => !selected.has(p))
    .map((p) => existing.get(p))
    .filter((r): r is Row => r !== undefined)
    .slice(0, baseLimit)
    .map((r) => ({ ...r }))

  // search.rs:659-690
  for (const { path, score } of candidates) {
    const seeds = btreeSet(candidateSeeds.get(path) ?? [])
    candidateSeeds.delete(path)
    const found = existing.get(path)
    if (found) {
      existing.delete(path)
      base.push({ ...found, graphRelatedTo: seeds })
      continue
    }
    const p = pages.get(path)
    if (!p) continue
    base.push({
      path: p.path,
      title: p.title,
      snippet: `Graph neighbor of ${seeds.join(", ")}`,
      titleMatch: false,
      score: score / (RRF_K + 1.0),
      images: extractImageRefs(p.content),
      content: includeContent ? p.content : undefined,
      graphRelatedTo: seeds,
    })
  }
  return [base, graphCount]
}

/** Field order and omissions exactly as serde emits ProjectSearchResult. */
function serialize(row: Row): ProjectSearchResult {
  const out: ProjectSearchResult = {
    path: row.path,
    title: row.title,
    snippet: row.snippet,
    titleMatch: row.titleMatch,
    score: row.score,
    ...(row.vectorScore === undefined ? {} : { vectorScore: f32Json(row.vectorScore) as number }),
    images: row.images,
  }
  if (row.content !== undefined) out.content = row.content
  if (row.graphRelatedTo.length > 0) out.graphRelatedTo = row.graphRelatedTo
  return out
}

export function resolveTopK(topK: number | null | undefined): number {
  if (topK === undefined || topK === null) return DEFAULT_RESULTS
  // Tauri deserialises topK as usize; anything else is rejected before Rust runs.
  if (!Number.isSafeInteger(topK) || topK < 0) {
    throw new Error("topK must be a non-negative integer")
  }
  return Math.min(Math.max(topK, 1), MAX_RESULTS)
}

/** search.rs:1749 normalize_path */
const normalizePath = (p: string) => p.replaceAll("\\", "/")

/** search.rs:1768 vector_page_id: the wiki-relative path without `.md`. */
export function vectorPageId(path: string): string | undefined {
  const normalized = normalizePath(path)
  const wikiRelative = normalized.startsWith("wiki/") ? normalized.slice("wiki/".length) : normalized
  if (wikiRelative.length < 3 || asciiLower(wikiRelative.slice(-3)) !== ".md") return undefined
  const id = wikiRelative.slice(0, -3).replace(/^\/+|\/+$/g, "")
  return id.length > 0 ? id : undefined
}

// f32 arithmetic, as Rust does it on PageVectorResult scores.
const f = Math.fround
const F32_0_3 = f(0.3)

/** f32 `partial_cmp(..).unwrap_or(Equal)` for a descending sort. */
function descF32(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return b - a
}

/**
 * search.rs:802 search_by_embedding after the chunk query: group chunks by
 * page, score a page as top + min(0.3 * sum(rest), max(0, 1 - top)) in f32,
 * order by score then id, keep topK.
 */
export function rankVectorPages(chunks: readonly ChunkHit[], topK: number): PageVectorResult[] {
  if (chunks.length === 0) return []
  const byPage = new Map<string, ChunkHit[]>()
  for (const c of chunks) {
    let list = byPage.get(c.page_id)
    if (!list) byPage.set(c.page_id, (list = []))
    list.push(c)
  }
  const ranked: PageVectorResult[] = []
  for (const id of Array.from(byPage.keys()).sort(cmpStr)) {
    const list = byPage.get(id)!.slice().sort((a, b) => descF32(a.score, b.score) || a.chunk_index - b.chunk_index)
    const top = list[0]
    let tail = 0
    for (let i = 1; i < list.length; i++) tail = f(tail + list[i].score)
    const bonus = Math.min(f(tail * F32_0_3), Math.max(f(1 - top.score), 0))
    ranked.push({ id, score: f(top.score + bonus), chunkText: top.chunk_text, headingPath: top.heading_path })
  }
  ranked.sort((a, b) => descF32(a.score, b.score) || cmpStr(a.id, b.id))
  return ranked.slice(0, topK)
}

/** search.rs:911 build_vector_snippet */
export function buildVectorSnippet(result: PageVectorResult): string {
  let text = rustTrim(result.chunkText).replaceAll("\n", " ")
  if (text.length === 0) return ""
  if (charCount(text) > SNIPPET_CONTEXT * 2) text = `${chars(text).slice(0, SNIPPET_CONTEXT * 2).join("")}...`
  const heading = rustTrim(result.headingPath)
  return heading.length === 0 ? text : `${heading}: ${text}`
}

/** search.rs:854 materialize_vector_only_results */
function materializeVectorOnlyResults(
  vectorResults: readonly PageVectorResult[],
  pagePathsByVectorId: Map<string, string>,
  legacyPagePaths: Map<string, string>,
  contents: Map<string, string>,
  results: Row[],
  includeContent: boolean,
): void {
  const known = new Set(results.map((r) => normalizePath(r.path)))
  // Path-qualified ids first: during a migration a page can have a current
  // row and a legacy basename row, and the current one must win.
  for (const qualifiedOnly of [true, false]) {
    for (const vr of vectorResults) {
      const rel = qualifiedOnly
        ? pagePathsByVectorId.get(vr.id)
        : pagePathsByVectorId.has(vr.id)
          ? undefined
          : legacyPagePaths.get(vr.id)
      if (rel === undefined) continue
      const normalizedRel = normalizePath(rel)
      if (known.has(normalizedRel)) continue
      const content = contents.get(rel)
      if (content === undefined) continue
      results.push({
        path: rel,
        title: extractTitle(content, pathFileName(rel) ?? ""),
        snippet: buildVectorSnippet(vr),
        titleMatch: false,
        score: 0,
        vectorScore: vr.score,
        images: extractImageRefs(content),
        content: includeContent ? content : undefined,
        graphRelatedTo: [],
      })
      known.add(normalizedRel)
    }
  }
}

/** search.rs:497 apply_rrf_scores */
function applyRrfScores(
  results: Row[],
  tokenRank: Map<string, number>,
  vectorRank: Map<string, number>,
  vectorScore: Map<string, number>,
  legacyPagePaths: Map<string, string>,
): void {
  for (const result of results) {
    const token = tokenRank.get(normalizePath(result.path))
    const vectorId = vectorPageId(result.path) ?? pathStem(result.path)
    const legacyStem = pathStem(result.path)
    const legacyPath = legacyPagePaths.get(legacyStem)
    const legacyMatchesPage = legacyPath !== undefined && normalizePath(legacyPath) === normalizePath(result.path)
    const vector = vectorRank.get(vectorId) ?? (legacyMatchesPage ? vectorRank.get(legacyStem) : undefined)
    let rrf = 0.0
    if (token !== undefined) rrf += 1.0 / (RRF_K + token)
    if (vector !== undefined) rrf += 1.0 / (RRF_K + vector)
    const score = vectorScore.get(vectorId) ?? (legacyMatchesPage ? vectorScore.get(legacyStem) : undefined)
    if (score !== undefined) result.vectorScore = score
    result.score = rrf
  }
}

/**
 * search.rs:327 search_project_inner. `pages` are the files under the
 * project's wiki/ folder; rels outside wiki/ are ignored.
 */
export function searchPages(
  pages: readonly WikiFile[],
  query: string,
  options: SearchOptions = {},
): ProjectSearchResponse {
  // search.rs:334
  if (rustTrim(query).length === 0) throw new Error("query is required")
  const limit = resolveTopK(options.topK)
  const includeContent = options.includeContent ?? false
  const tokens = tokenizeQuery(query)
  const effectiveTokens = tokens.length === 0 ? [rustTrim(query).toLowerCase()] : tokens
  const queryPhrase = trimQueryPunctuation(query.toLowerCase())
  const vectorResults = options.vectorResults ?? undefined
  const withVectors = vectorResults !== undefined && vectorResults.length > 0

  const results: Row[] = []
  const graphPages = new Map<string, GraphPage>()
  // search.rs:346-347, 375-383 — only needed when there are vector results
  const pagePathsByVectorId = new Map<string, string>()
  const legacyStemCandidates = new Map<string, string[]>()
  const contents = new Map<string, string>()
  let searchedFiles = 0
  for (const file of wikiWalk(pages)) {
    // search.rs:354-361 — case-insensitive "md" extension
    const ext = nameExtension(baseNameOf(file.rel))
    if (ext === undefined || asciiLower(ext) !== "md") continue
    // search.rs:363-369
    searchedFiles++
    if (searchedFiles > MAX_SEARCH_FILES) break
    const { rel, content } = file
    if (withVectors) {
      const vectorId = vectorPageId(rel)
      if (vectorId !== undefined) pagePathsByVectorId.set(vectorId, rel)
      const stem = pathStem(rel)
      let list = legacyStemCandidates.get(stem)
      if (!list) legacyStemCandidates.set(stem, (list = []))
      list.push(rel)
      contents.set(rel, content)
    }
    const title = extractTitle(content, baseNameOf(rel))
    const hit = scoreFile(rel, content, effectiveTokens, queryPhrase, query, includeContent)
    graphPages.set(rel, { path: rel, title, links: extractGraphLinks(content), content })
    if (hit) results.push(hit)
  }

  // search.rs:420-432 token rank = 1-based position by (score desc, path asc)
  const tokenRank = new Map<string, number>()
  results
    .slice()
    .sort(byScoreThenPath)
    .forEach((r, idx) => tokenRank.set(normalizePath(r.path), idx + 1))
  const tokenHits = tokenRank.size

  // search.rs:434-472
  let vectorHits = 0
  if (withVectors) {
    // search.rs:415-418 — stems owned by exactly one page
    const legacyPagePaths = new Map<string, string>()
    for (const [stem, paths] of legacyStemCandidates) if (paths.length === 1) legacyPagePaths.set(stem, paths[0])
    vectorHits = vectorResults.length
    const vectorRank = new Map<string, number>()
    const vectorScore = new Map<string, number>()
    vectorResults.forEach((vr, idx) => {
      vectorRank.set(vr.id, idx + 1)
      vectorScore.set(vr.id, vr.score)
    })
    materializeVectorOnlyResults(vectorResults, pagePathsByVectorId, legacyPagePaths, contents, results, includeContent)
    applyRrfScores(results, tokenRank, vectorRank, vectorScore, legacyPagePaths)
  }

  // search.rs:474-479
  results.sort(byScoreThenPath)
  const [blended, graphHits] = blendGraphResults(results, graphPages, limit, vectorHits, includeContent)

  return {
    mode: searchMode(tokenHits === 0, vectorHits, graphHits),
    results: blended.map(serialize),
    tokenHits,
    vectorHits,
    graphHits,
  }
}
