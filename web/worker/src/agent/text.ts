// Pure helpers of the chat agent's server tools. Ports of the small functions
// in src-tauri/src/agent/tools.rs (paths, previews, query terms, wikilinks),
// skills.rs (frontmatter, skill names) and runtime.rs (skill path checks).
// Error strings are the Rust ones: the browser loop shows them as observations.
import { asciiLower, asciiUpper, charCount, chars, isRustWhitespace, rustLines, rustTrim, trimChars, trimEndMatches, trimStartMatches, utf8CharLen, utf8Len } from "../wiki/rust"

export type Input = Record<string, unknown>

/** tools.rs:642 tool_query */
export function toolQuery(input: Input, tool: string): string {
  const q = input.query
  const trimmed = typeof q === "string" ? rustTrim(q) : ""
  if (!trimmed) throw `${tool} requires query`
  return trimmed
}

/** tools.rs:651 tool_top_k: `as_u64` accepts only non-negative integers. */
export function toolTopK(input: Input): number {
  const raw = input.topK ?? input.top_k
  const n = typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 5
  return Math.min(Math.max(n, 1), 10)
}

/** tools.rs:2716 normalize_rel_path */
export function normalizeRelPath(path: string): string {
  return trimStartMatches(rustTrim(path).replaceAll("\\", "/"), "/")
}

const hasDotSegment = (rel: string) => rel.split("/").some((s) => s.startsWith("."))

/** tools.rs:2710 is_hidden_rel */
export function isHiddenRel(rel: string): boolean {
  return hasDotSegment(normalizeRelPath(rel))
}

/** tools.rs:2699 is_public_read_rel */
export function isPublicReadRel(rel: string): boolean {
  const lower = asciiLower(rel)
  if (hasDotSegment(lower)) return false
  return lower === "purpose.md" || lower === "schema.md" || lower.startsWith("wiki/") || lower.startsWith("raw/sources/")
}

const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`COM${n}`, `LPT${n}`])])

function isReservedStem(segment: string): boolean {
  return RESERVED.has(asciiUpper(trimEndMatches(segment.split(".")[0], " ")))
}

// eslint-disable-next-line no-control-regex
const WINDOWS_BAD = /[<>:"|?*\u0000-\u001f]/

/** tools.rs:2781 validate_portable_path_segment (messages name wiki.write_page). */
export function validatePortablePathSegment(segment: string): void {
  if (segment.length === 0) throw "wiki.write_page path contains an empty segment"
  if (segment.endsWith(" ") || segment.endsWith(".")) {
    throw "wiki.write_page path contains a segment ending with a space or dot, which is not portable to Windows"
  }
  if (WINDOWS_BAD.test(segment)) throw "wiki.write_page path contains characters that are invalid on Windows"
  if (isReservedStem(segment)) throw "wiki.write_page path uses a Windows reserved device name"
}

/**
 * Path::components on a relative path contains ParentDir or Prefix. `..`
 * segments start with a dot, so the hidden-segment checks reject them first;
 * this stays as the second wall, like the Rust code.
 */
function hasParentOrPrefix(rel: string): boolean {
  return rel.split("/").some((s) => s === "..") || /^[A-Za-z]:/.test(rel)
}

/** tools.rs:2723 normalize_wiki_write_path */
export function normalizeWikiWritePath(path: string): string {
  const trimmed = rustTrim(path)
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) throw "wiki.write_page path must stay inside the project"
  const rel = normalizeRelPath(path)
  const lower = asciiLower(rel)
  if (!lower.startsWith("wiki/") || !lower.endsWith(".md")) throw "wiki.write_page path must be a Markdown file under wiki/"
  if (hasDotSegment(lower)) throw "wiki.write_page cannot write hidden paths"
  if (hasParentOrPrefix(rel)) throw "wiki.write_page path must stay inside the project"
  for (const segment of rel.split("/")) validatePortablePathSegment(segment)
  // The check above is case-insensitive like the desktop's disks; the web
  // file store is not, so write into the real wiki/ folder.
  return `wiki${rel.slice(4)}`
}

/** tools.rs:2750 normalize_workspace_write_path (messages name workspace.write_file). */
export function normalizeWorkspaceWritePath(path: string): string {
  const rel = normalizeRelPath(path)
  const lower = asciiLower(rel)
  if (rel.length === 0 || lower.startsWith("wiki/") || lower.startsWith("raw/") || hasDotSegment(lower)) {
    throw "workspace.write_file path must be a relative file under agent-workspace"
  }
  if (hasParentOrPrefix(rel)) throw "workspace.write_file path must stay inside agent-workspace"
  for (const segment of rel.split("/")) {
    try {
      validatePortablePathSegment(segment)
    } catch (e) {
      throw String(e).replace("wiki.write_page", "workspace.write_file")
    }
  }
  return rel
}

/** tools.rs:2835 extract_markdown_title */
export function extractMarkdownTitle(content: string): string | null {
  for (const line of rustLines(content).slice(0, 80)) {
    const trimmed = rustTrim(line)
    if (trimmed.startsWith("title:")) {
      const title = trimChars(trimChars(rustTrim(trimmed.slice("title:".length)), '"'), "'")
      if (title) return title
    }
    if (trimmed.startsWith("# ")) {
      const heading = rustTrim(trimmed.slice(2))
      if (heading) return heading
    }
  }
  return null
}

/** tools.rs:2854 collapse_markdown_preview */
export function collapseMarkdownPreview(content: string): string {
  return rustLines(content)
    .filter((line) => {
      const t = rustTrim(line)
      return t.length > 0 && t !== "---" && !t.startsWith("title:")
    })
    .slice(0, 12)
    .join(" ")
}

/** tools.rs:2892 trim_text */
export function trimText(value: string, maxChars: number): string {
  if (charCount(value) <= maxChars) return value
  return chars(value).slice(0, maxChars).join("") + "..."
}

/** Rust split_whitespace().join(" ") */
function collapseWhitespace(s: string): string {
  const words: string[] = []
  let cur = ""
  for (const ch of s) {
    if (isRustWhitespace(ch.codePointAt(0) ?? 0)) {
      if (cur) words.push(cur)
      cur = ""
    } else cur += ch
  }
  if (cur) words.push(cur)
  return words.join(" ")
}

/** tools.rs:2875 snippet_around_byte; `byteIdx` is a UTF-8 offset. */
export function snippetAroundByte(content: string, byteIdx: number, maxChars: number): string {
  const cs = chars(content)
  let charIdx = 0
  let bytes = 0
  for (const ch of cs) {
    const next = bytes + utf8CharLen(ch)
    if (next > byteIdx) break
    bytes = next
    charIdx++
  }
  const start = Math.max(charIdx - Math.floor(maxChars / 2), 0)
  let snippet = cs.slice(start, start + maxChars).join("")
  if (start > 0) snippet = "..." + snippet
  if (cs.length > start + maxChars) snippet += "..."
  return collapseWhitespace(snippet)
}

/** UTF-8 offset of the first `needle` in `haystack`, or -1 (Rust str::find). */
export function byteFind(haystack: string, needle: string): number {
  const i = haystack.indexOf(needle)
  return i < 0 ? -1 : utf8Len(haystack.slice(0, i))
}

const isSpaceOr = (extra: string) => (ch: string) => isRustWhitespace(ch.codePointAt(0) ?? 0) || extra.includes(ch)

function splitBy(s: string, pred: (ch: string) => boolean): string[] {
  const out: string[] = []
  let cur = ""
  for (const ch of s) {
    if (pred(ch)) {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  out.push(cur)
  return out
}

const SOURCE_STOP_WORDS = new Set(["raw", "source", "sources", "file", "files", "原始资料", "原始文件", "源文件"])

/** tools.rs:2629 source_query_terms */
export function sourceQueryTerms(query: string): string[] {
  return splitBy(query, isSpaceOr(",，;；:："))
    .map(rustTrim)
    .filter((t) => charCount(t) >= 2 && !SOURCE_STOP_WORDS.has(t))
}

/** tools.rs:2361 graph_query_terms */
export function graphQueryTerms(query: string): string[] {
  return splitBy(query, isSpaceOr(",，;；:：/|"))
    .map(rustTrim)
    .filter((t) => t.length > 0)
}

/** tools.rs:2349 normalize_wiki_link */
export function normalizeWikiLink(value: string): string {
  return trimEndMatches(rustTrim(value.split("#")[0]), ".md").replaceAll("\\", "/").toLowerCase().replaceAll(" ", "-")
}

/** tools.rs:2373 extract_wikilinks */
export function extractWikilinks(content: string): string[] {
  const links: string[] = []
  let rest = content
  for (;;) {
    const start = rest.indexOf("[[")
    if (start < 0) break
    rest = rest.slice(start + 2)
    const end = rest.indexOf("]]")
    if (end < 0) break
    const target = rustTrim(rest.slice(0, end).split("|")[0])
    if (target) links.push(target)
    rest = rest.slice(end + 2)
  }
  return links
}

/** tools.rs:2390 extract_frontmatter_list */
export function extractFrontmatterList(content: string, key: string): string[] {
  const normalized = content.replaceAll("\r\n", "\n")
  if (!normalized.startsWith("---\n")) return []
  const rest = normalized.slice(4)
  const end = rest.indexOf("\n---")
  if (end < 0) return []
  const prefix = `${key}:`
  const lines = rustLines(rest.slice(0, end))
  const unquote = (s: string) => trimChars(rustTrim(s), "'\"")
  for (let i = 0; i < lines.length; i++) {
    const t = rustTrim(lines[i])
    if (!t.startsWith(prefix)) continue
    const inline = rustTrim(t.slice(prefix.length))
    if (inline.length >= 2 && inline.startsWith("[") && inline.endsWith("]")) {
      return inline
        .slice(1, -1)
        .split(",")
        .map(unquote)
        .filter((x) => x.length > 0)
    }
    const values: string[] = []
    for (const next of lines.slice(i + 1)) {
      const nt = rustTrim(next)
      if (!nt.startsWith("-")) break
      const item = unquote(nt.slice(1))
      if (item) values.push(item)
    }
    return values
  }
  return []
}

// ---- skills.rs ----

/** skills.rs:314 split_frontmatter → [frontmatter | null, body] */
export function splitFrontmatter(raw: string): [string | null, string] {
  const noBom = raw.startsWith("﻿") ? raw.slice(1) : raw
  const normalized = noBom.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
  if (!normalized.startsWith("---\n")) return [null, normalized]
  const rest = normalized.slice(4)
  const end = rest.indexOf("\n---")
  if (end < 0) return [null, normalized]
  const after = rest.slice(end + 4)
  return [rest.slice(0, end), after.startsWith("\n") ? after.slice(1) : after]
}

/** skills.rs:376 yaml_string_field */
export function yamlStringField(frontmatter: string, key: string): string | null {
  const prefix = `${key}:`
  // wiki-end: unlike the desktop version, also read YAML block values
  // ("description: >-" with the text on the indented lines below) and plain
  // values that wrap onto indented lines; the desktop app showed only ">-".
  const lines = rustLines(frontmatter).map((l) => l.replace(/\r$/, ""))
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const t = rustTrim(line)
    if (!t.startsWith(prefix)) continue
    const indent = line.length - line.trimStart().length
    // The indented lines that belong to this key (blank lines included).
    const cont: string[] = []
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]
      if (next.trim() === "") { cont.push(""); continue }
      if (next.length - next.trimStart().length <= indent) break
      cont.push(next.trim())
    }
    while (cont.length && cont[cont.length - 1] === "") cont.pop()
    let value = rustTrim(t.slice(prefix.length))
    const block = /^([>|])[+-]?\d*$/.exec(value)
    if (block) {
      value = block[1] === "|" ? cont.join("\n") : foldLines(cont)
    } else {
      if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
        value = value.slice(1, -1)
      } else if (value && cont.length) {
        value = foldLines([value, ...cont])
      }
    }
    if (rustTrim(value)) return value
  }
  return null
}

/** YAML folding: lines join with spaces, a blank line becomes a line break. */
function foldLines(lines: string[]): string {
  const paras: string[] = []
  let cur: string[] = []
  for (const l of lines) {
    if (l === "") { if (cur.length) paras.push(cur.join(" ")); cur = [] } else cur.push(l)
  }
  if (cur.length) paras.push(cur.join(" "))
  return paras.join("\n")
}

/** skills.rs:333 is_portable_skill_name */
function isPortableSkillName(value: string): boolean {
  if (value.endsWith(" ") || value.endsWith(".")) return false
  if (WINDOWS_BAD.test(value)) return false
  return !isReservedStem(value)
}

/** skills.rs:301 normalize_skill_name */
export function normalizeSkillName(value: string): string | null {
  const t = rustTrim(value)
  if (!t || t.includes("/") || t.includes("\\") || t.includes("..") || !isPortableSkillName(t)) return null
  return t
}

// ---- runtime.rs (skill.read_file) ----

/** runtime.rs:2752 skill_name_like */
export function skillNameLike(value: string): boolean {
  const v = rustTrim(value)
  return v.length > 0 && v.includes("-") && /^[A-Za-z0-9_-]+$/.test(v)
}

/**
 * runtime.rs:2761 is_safe_relative_skill_path: only Normal and CurDir
 * components. Backslashes count as separators too, so a path written for
 * Windows cannot smuggle `..` past the check.
 */
export function isSafeRelativeSkillPath(path: string): boolean {
  if (path.length === 0) return false
  const p = path.replaceAll("\\", "/")
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false
  return p.split("/").every((s) => s !== "..")
}
