// Graph and provenance briefing attached to wiki retrievals: port of
// build_knowledge_graph_snapshot / attach_latest_version (tools.rs:2188-2347).
// Pure over the loaded wiki pages, so one tool call scans the wiki once.
import { latestFileVersion } from "../history"
import { byteCompare } from "../paths"
import { extractTitle, type WikiFile } from "../wiki"
import { baseNameOf, nameExtension, pathStem, wikiWalk } from "../wiki/rust"
import { extractFrontmatterList, extractWikilinks, graphQueryTerms, isHiddenRel, normalizeWikiLink } from "./text"
import type { Vfs } from "../vfs"

const MAX_GRAPH_SEARCH_FILES = 10_000
const MAX_KNOWLEDGE_CONTEXT_ITEMS = 20

export interface VersionSummary {
  timestamp: number
  author: string
  tool: string
}

/** types.rs AgentKnowledgeContext before serialisation (empty lists are dropped by `serializeContext`). */
export interface KnowledgeContext {
  relatedTo: string[]
  tags: string[]
  outgoingLinks: string[]
  backlinks: string[]
  linkCount: number
  latestVersion?: VersionSummary
}

export interface KnowledgePage {
  path: string
  title: string
  stem: string
  tags: string[]
  links: string[]
  matchesQuery: boolean
  neighbors: string[]
}

const sortedUnique = (values: Iterable<string>) => Array.from(new Set(values)).sort(byteCompare)

/**
 * tools.rs:2206. `query` must already be trimmed and lowercased (search_graph
 * does that). Pages come in walk order; only `*.md` (exact, like
 * Path::extension == "md") outside hidden folders count, at most 10,000.
 */
export function buildKnowledgeGraphSnapshot(
  files: readonly WikiFile[],
  query?: string,
): { pages: KnowledgePage[]; contexts: Map<string, KnowledgeContext> } {
  const terms = query === undefined ? [] : graphQueryTerms(query)
  const pages: KnowledgePage[] = []
  for (const f of wikiWalk(files)) {
    if (pages.length >= MAX_GRAPH_SEARCH_FILES) break
    if (nameExtension(baseNameOf(f.rel)) !== "md") continue
    if (isHiddenRel(f.rel)) continue
    const title = extractTitle(f.content, baseNameOf(f.rel))
    let matchesQuery = false
    if (query !== undefined) {
      const haystack = `${title} ${f.rel} ${f.content}`.toLowerCase()
      matchesQuery = haystack.includes(query) || terms.some((t) => haystack.includes(t))
    }
    pages.push({
      path: f.rel,
      title,
      stem: pathStem(f.rel),
      tags: extractFrontmatterList(f.content, "tags"),
      links: extractWikilinks(f.content),
      matchesQuery,
      neighbors: [],
    })
  }

  // BTreeMap insert: a later page overwrites an earlier alias.
  const aliases = new Map<string, string>()
  for (const page of pages) {
    const wikiRelative = page.path.startsWith("wiki/") ? page.path.slice(5) : page.path
    for (const alias of [page.stem, page.title, page.path, wikiRelative]) aliases.set(normalizeWikiLink(alias), page.path)
  }

  const backlinks = new Map<string, Set<string>>()
  const neighbors = new Map<string, Set<string>>()
  const add = (m: Map<string, Set<string>>, k: string, v: string) => {
    let set = m.get(k)
    if (!set) m.set(k, (set = new Set()))
    set.add(v)
  }
  for (const page of pages) {
    for (const link of page.links) {
      const target = aliases.get(normalizeWikiLink(link))
      if (target !== undefined && target !== page.path) {
        add(backlinks, target, page.path)
        add(neighbors, page.path, target)
        add(neighbors, target, page.path)
      }
    }
  }
  for (const page of pages) {
    page.neighbors = sortedUnique(neighbors.get(page.path) ?? []).slice(0, MAX_KNOWLEDGE_CONTEXT_ITEMS)
  }

  const contexts = new Map<string, KnowledgeContext>()
  for (const page of pages) {
    const outgoing = sortedUnique(page.links)
    const back = sortedUnique(backlinks.get(page.path) ?? [])
    contexts.set(page.path, {
      relatedTo: [],
      tags: page.tags.slice(0, MAX_KNOWLEDGE_CONTEXT_ITEMS),
      outgoingLinks: outgoing.slice(0, MAX_KNOWLEDGE_CONTEXT_ITEMS),
      backlinks: back.slice(0, MAX_KNOWLEDGE_CONTEXT_ITEMS),
      linkCount: outgoing.length + back.length,
    })
  }
  return { pages, contexts }
}

/** tools.rs:2331 attach_latest_version (the file history of `<project>/<rel>`). */
export function attachLatestVersion(vfs: Vfs, project: string, rel: string, context: KnowledgeContext | undefined): void {
  if (!context) return
  const latest = latestFileVersion(vfs, `${project}/${rel}`)
  if (latest) context.latestVersion = latest
}

/** serde output of AgentKnowledgeContext: empty lists and a missing version are left out. */
export function serializeContext(c: KnowledgeContext): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (c.relatedTo.length) out.relatedTo = c.relatedTo
  if (c.tags.length) out.tags = c.tags
  if (c.outgoingLinks.length) out.outgoingLinks = c.outgoingLinks
  if (c.backlinks.length) out.backlinks = c.backlinks
  out.linkCount = c.linkCount
  if (c.latestVersion) out.latestVersion = c.latestVersion
  return out
}
