// Port of the wiki link parser in src-tauri/src/commands/search.rs:707-780
// (llm_wiki v0.6.13): body wikilinks plus frontmatter `related:` entries.

import { rustLines, rustTrim, trimChars } from "./rust"

/**
 * search.rs:707 extract_graph_links: every `[[target|label]]` in the whole
 * text (frontmatter included, duplicates kept), then frontmatter `related:`
 * entries that are not already in the list.
 */
export function extractGraphLinks(content: string): string[] {
  const links: string[] = []
  let rest = content
  for (;;) {
    const start = rest.indexOf("[[")
    if (start === -1) break
    rest = rest.slice(start + 2)
    const end = rest.indexOf("]]")
    if (end === -1) break
    const target = rustTrim(rest.slice(0, end).split("|")[0])
    if (target.length > 0) links.push(target)
    rest = rest.slice(end + 2)
  }
  for (const related of extractRelatedFrontmatter(content)) {
    if (!links.includes(related)) links.push(related)
  }
  return links
}

/** Public name for the link parser (wikilinks + frontmatter `related`). */
export const parseLinks = extractGraphLinks

/** search.rs:729 extract_related_frontmatter. */
function extractRelatedFrontmatter(content: string): string[] {
  const normalized = content.replaceAll("\r\n", "\n")
  if (!normalized.startsWith("---\n")) return []
  const rest = normalized.slice(4)
  const end = rest.indexOf("\n---")
  if (end === -1) return []
  const lines = rustLines(rest.slice(0, end))
  const out: string[] = []
  let index = 0
  while (index < lines.length) {
    const trimmedLine = rustTrim(lines[index])
    if (!trimmedLine.startsWith("related:")) {
      index++
      continue
    }
    const value = rustTrim(trimmedLine.slice("related:".length))
    if (value.startsWith("[") && value.endsWith("]")) {
      for (const item of value.slice(1, value.length - 1).split(",")) {
        const v = normalizeRelatedValue(item)
        if (v !== undefined) out.push(v)
      }
    } else if (value.length === 0) {
      index++
      while (index < lines.length) {
        const trimmed = rustTrim(lines[index])
        if (!trimmed.startsWith("-")) break
        const v = normalizeRelatedValue(trimmed.slice(1))
        if (v !== undefined) out.push(v)
        index++
      }
      continue
    }
    index++
  }
  return out
}

/** search.rs:772 normalize_related_value. */
function normalizeRelatedValue(raw: string): string | undefined {
  let value = rustTrim(trimChars(trimChars(rustTrim(raw), '"'), "'"))
  if (value.startsWith("[[") && value.endsWith("]]") && value.length >= 4) {
    value = value.slice(2, value.length - 2)
  }
  value = rustTrim(value)
  return value.length > 0 ? value : undefined
}
