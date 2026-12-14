// Port of get_page_links in
// src-tauri/src/commands/search.rs (llm_wiki v0.6.13).

import { baseNameOf, cmpStr, isUnderWiki, nameExtension, rustTrim, wikiWalk, type WikiFile } from "./rust"
import { buildSnippet, extractTitle, MAX_SEARCH_FILES } from "./search"
import { extractGraphLinks } from "./wikilinks"

/** search.rs:72 PageLinkEntry — Option fields serialise as null. */
export interface PageLinkEntry {
  title: string
  path: string | null
  snippet: string | null
}

/** search.rs:80 PageLinksResponse. */
export interface PageLinksResponse {
  outgoing: PageLinkEntry[]
  backlinks: PageLinkEntry[]
  missing: PageLinkEntry[]
}

interface LinkPage {
  path: string
  title: string
  content: string
  links: string[]
}

/** search.rs:274 resolve_reader_wikilink over byte-ordered keys. */
function resolveReaderWikilink(keys: readonly string[], pages: Map<string, LinkPage>, link: string): string | undefined {
  const l = rustTrim(link).replaceAll("\\", "/")
  if (l.includes("/")) return pages.has(l) ? l : undefined
  const filename = l.endsWith(".md") ? l : `${l}.md`
  return keys.find((k) => baseNameOf(k) === filename)
}

/** Rust `Vec::dedup_by`: drop an item equal to the last kept one. */
function dedupBy<T>(items: T[], same: (a: T, b: T) => boolean): T[] {
  const out: T[] = []
  for (const item of items) {
    if (out.length > 0 && same(item, out[out.length - 1])) continue
    out.push(item)
  }
  return out
}

const byTitle = (a: PageLinkEntry, b: PageLinkEntry) => cmpStr(a.title, b.title)

const TARGET_ERROR = "Page links target must be an existing Markdown file under wiki/"

/**
 * search.rs:168 get_page_links_inner. `currentRel` is project-relative,
 * e.g. "wiki/concepts/a.md". Unlike Rust, a path that does not exist gives
 * the same "must be an existing Markdown file" error instead of the OS
 * canonicalize error, because we cannot see files outside `pages`.
 */
export function pageLinks(pages: readonly WikiFile[], currentRel: string): PageLinksResponse {
  // search.rs:174-179 — under wiki/, an existing file, extension exactly "md"
  const exists = pages.some((p) => p.rel === currentRel)
  if (!isUnderWiki(currentRel) || !exists || nameExtension(baseNameOf(currentRel)) !== "md") {
    throw new Error(TARGET_ERROR)
  }

  // search.rs:181-211
  const map = new Map<string, LinkPage>()
  for (const file of wikiWalk(pages)) {
    if (map.size >= MAX_SEARCH_FILES || nameExtension(baseNameOf(file.rel)) !== "md") continue
    map.set(file.rel, {
      path: file.rel,
      title: extractTitle(file.content, baseNameOf(file.rel)),
      links: extractGraphLinks(file.content),
      content: file.content,
    })
  }
  const keys = Array.from(map.keys()).sort(cmpStr)

  // search.rs:213-216
  const current = map.get(currentRel)
  if (!current) throw new Error("Page is not available in the current wiki index")

  // search.rs:217-238
  let outgoing: PageLinkEntry[] = []
  let missing: PageLinkEntry[] = []
  for (const link of current.links) {
    const targetPath = resolveReaderWikilink(keys, map, link)
    if (targetPath !== undefined) {
      if (targetPath === currentRel) continue
      const target = map.get(targetPath)!
      outgoing.push({ title: target.title, path: target.path, snippet: null })
    } else {
      missing.push({ title: link, path: null, snippet: null })
    }
  }

  // search.rs:240-256
  const backlinks: PageLinkEntry[] = []
  for (const key of keys) {
    if (key === currentRel) continue
    const page = map.get(key)!
    const linksHere = page.links.some((l) => resolveReaderWikilink(keys, map, l) === currentRel)
    if (linksHere) {
      backlinks.push({ title: page.title, path: page.path, snippet: buildSnippet(page.content, current.title) })
    }
  }

  // search.rs:258-262 (stable sorts, consecutive dedup)
  outgoing = dedupBy(outgoing.sort(byTitle), (a, b) => a.path === b.path)
  backlinks.sort(byTitle)
  missing = dedupBy(missing.sort(byTitle), (a, b) => a.title === b.title)
  return { outgoing, backlinks, missing }
}
