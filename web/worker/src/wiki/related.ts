// Port of find_related_wiki_pages / collect_related_pages in
// src-tauri/src/commands/fs.rs:1793-1935 (llm_wiki v0.6.13).

import { baseNameOf, nameExtension, pathFileName, wikiWalk, type WikiFile } from "./rust"

/**
 * Wiki pages that reference `sourceName`, as project-relative rels.
 *
 * Rust recurses with `fs::read_dir`, whose order is OS-dependent; we return
 * the deterministic walk order from `wikiWalk` (siblings in byte order).
 *
 * `projectPath` is optional: Rust's "sources dir" check (fs.rs:1864) looks at
 * every component of the *absolute* path, so a project that itself sits in a
 * folder named `sources` matches it. Pass the project path to reproduce that;
 * without it only the rel's components are checked.
 */
export function findRelatedPages(pages: readonly WikiFile[], sourceName: string, projectPath = ""): string[] {
  // fs.rs:1821-1826 — file_name of the source path (unix separators)
  const fileName = pathFileName(sourceName) ?? sourceName
  const fileNameLower = fileName.toLowerCase()

  // fs.rs:1829-1841 — everything before the last '.', or the whole name
  const dot = fileName.lastIndexOf(".")
  const fileStem = dot === -1 ? "" : fileName.slice(0, dot)
  const fileStemLower = fileStem.length === 0 ? fileNameLower : fileStem.toLowerCase()

  const projectHasSources = projectPath.split("/").includes("sources")
  const results: string[] = []
  for (const { rel, content } of wikiWalk(pages)) {
    // fs.rs:1847 — extension exactly "md"
    const fname = baseNameOf(rel)
    if (nameExtension(fname) !== "md") continue
    // fs.rs:1850 — skip listing pages anywhere in the tree
    if (fname === "index.md" || fname === "log.md" || fname === "overview.md") continue

    const contentLower = content.toLowerCase()
    // fs.rs:1859-1860 Match 1
    const sourcesMatch = contentLower.includes(`"${fileNameLower}"`) || contentLower.includes(`'${fileNameLower}'`)

    // fs.rs:1864-1866 Match 2
    const isInSourcesDir = projectHasSources || rel.split("/").includes("sources")
    const isSourceSummary = isInSourcesDir && fname.toLowerCase().startsWith(fileStemLower)

    // fs.rs:1884-1924 Match 3
    const frontmatterMatch = sourcesBlockMentions(content, fileNameLower)

    if (sourcesMatch || isSourceSummary || frontmatterMatch) results.push(rel)
  }
  return results
}

function sourcesBlockMentions(content: string, fileNameLower: string): boolean {
  if (!content.startsWith("---\n")) return false
  const end = content.slice(4).indexOf("\n---")
  if (end === -1) return false
  const frontmatter = content.slice(4, 4 + end).toLowerCase()
  let inSourcesBlock = false
  for (const line of frontmatter.split("\n")) {
    if (line.startsWith("sources:")) {
      if (line.includes(fileNameLower)) return true
      inSourcesBlock = true
      continue
    }
    if (inSourcesBlock) {
      if (line.length === 0 || line.startsWith(" ") || line.startsWith("\t")) {
        if (line.includes(fileNameLower)) return true
      } else {
        inSourcesBlock = false
      }
    }
  }
  return false
}
