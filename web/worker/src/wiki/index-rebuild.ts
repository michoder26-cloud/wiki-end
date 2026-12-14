// Port of rebuild_wiki_index_inner and frontmatter_value in
// src-tauri/src/commands/project_maintenance.rs:276-355 (llm_wiki v0.6.13).
// Pure: returns the new wiki/index.md text; the caller writes it.

import { asciiLower, baseNameOf, cmpStr, nameExtension, nameStem, rustLines, rustTrim, trimChars, wikiWalk, type WikiFile } from "./rust"

/** project_maintenance.rs:271 RebuildIndexResult plus the file text. */
export interface RebuildIndexResult {
  /** The new wiki/index.md content. */
  content: string
  pages: number
  groups: number
}

/** project_maintenance.rs:276 frontmatter_value. */
export function frontmatterValue(content: string, key: string): string | undefined {
  const normalized = content.replaceAll("\r\n", "\n")
  if (!normalized.startsWith("---\n")) return undefined
  const rest = normalized.slice(4)
  const end = rest.indexOf("\n---")
  if (end === -1) return undefined
  // find_map stops at the first line whose key matches, even when its value
  // is empty; the empty value is then filtered out.
  for (const line of rustLines(rest.slice(0, end))) {
    const colon = line.indexOf(":")
    if (colon === -1) continue
    if (rustTrim(line.slice(0, colon)) !== key) continue
    const value = trimChars(rustTrim(line.slice(colon + 1)), "\"'")
    return value.length > 0 ? value : undefined
  }
  return undefined
}

/** project_maintenance.rs:294 rebuild_wiki_index_inner. */
export function rebuildWikiIndex(pages: readonly WikiFile[]): RebuildIndexResult {
  const groups = new Map<string, Array<[string, string]>>()
  for (const { rel, content } of wikiWalk(pages)) {
    const name = baseNameOf(rel)
    // project_maintenance.rs:299-303 — extension exactly "md"
    if (nameExtension(name) !== "md") continue
    const stem = nameStem(name)
    // project_maintenance.rs:309-314
    const lowerStem = asciiLower(stem)
    if (lowerStem === "index" || lowerStem === "overview" || lowerStem === "log") continue
    const kind = frontmatterValue(content, "type") ?? "other"
    const title = frontmatterValue(content, "title") ?? stem
    // project_maintenance.rs:318-324 — path under wiki/ with_extension("")
    const underWiki = rel.slice("wiki/".length)
    const target = underWiki.slice(0, underWiki.length - name.length) + stem
    let list = groups.get(kind)
    if (!list) groups.set(kind, (list = []))
    list.push([target, title])
  }
  const kinds = Array.from(groups.keys()).sort(cmpStr)
  let count = 0
  let output = "# Wiki Index\n\n"
  for (const kind of kinds) {
    // project_maintenance.rs:327-329 — stable sort by lowercased title
    const list = groups.get(kind)!
    list.sort((a, b) => cmpStr(a[1].toLowerCase(), b[1].toLowerCase()))
    count += list.length
    output += `## ${kind}\n\n`
    for (const [slug, title] of list) output += `- [[${slug}|${title}]]\n`
    output += "\n"
  }
  return { content: output, pages: count, groups: kinds.length }
}
