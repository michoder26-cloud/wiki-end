// Small re-implementations of the Rust std behaviour the wiki ports rely on.
// JS built-ins differ in ways that change results, for example:
// - String.prototype.trim also strips U+FEFF but not U+0085, while Rust's trim
//   follows the Unicode White_Space property;
// - default sort is UTF-16 order, while Rust Strings and BTreeMaps use UTF-8
//   byte order;
// - toUpperCase/toLowerCase touch non-ASCII letters, where Rust's
//   to_ascii_* do not.

import { byteCompare } from "../paths"

export { byteCompare }

/** One file under the project's `wiki/` folder, by project-relative path. */
export interface WikiFile {
  /** Project-relative, forward slashes, e.g. "wiki/concepts/a.md". */
  rel: string
  content: string
}

/** Rust `char::is_whitespace` (Unicode White_Space). */
export function isRustWhitespace(cp: number): boolean {
  return (
    (cp >= 0x09 && cp <= 0x0d) ||
    cp === 0x20 ||
    cp === 0x85 ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  )
}

/** Rust `char::is_control` (general category Cc). */
export function isRustControl(cp: number): boolean {
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)
}

/** Code points of a string (Rust `chars()`). */
export function chars(s: string): string[] {
  return Array.from(s)
}

/** Rust `s.chars().count()`. */
export function charCount(s: string): number {
  let n = 0
  for (const _ of s) n++
  return n
}

/** UTF-8 length of one code point; lone surrogates count as U+FFFD (3). */
export function utf8CharLen(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0
  if (cp < 0x80) return 1
  if (cp < 0x800) return 2
  if (cp < 0x10000) return 3
  return 4
}

/** Rust `s.len()` (UTF-8 byte length). */
export function utf8Len(s: string): number {
  let n = 0
  for (const ch of s) n += utf8CharLen(ch)
  return n
}

/** Rust `trim_matches(pred)` over chars. */
export function trimMatchesBy(s: string, pred: (ch: string) => boolean): string {
  const cs = chars(s)
  let start = 0
  let end = cs.length
  while (start < end && pred(cs[start])) start++
  while (end > start && pred(cs[end - 1])) end--
  return cs.slice(start, end).join("")
}

/** Rust `str::trim()`. */
export function rustTrim(s: string): string {
  return trimMatchesBy(s, (ch) => isRustWhitespace(ch.codePointAt(0) ?? 0))
}

/** Rust `trim_matches(c)` / `trim_matches([a, b])` for a set of chars. */
export function trimChars(s: string, set: string): string {
  return trimMatchesBy(s, (ch) => set.includes(ch))
}

/** Rust `trim_start_matches(pat)` for a non-empty string pattern (repeats). */
export function trimStartMatches(s: string, pat: string): string {
  while (pat.length > 0 && s.startsWith(pat)) s = s.slice(pat.length)
  return s
}

/** Rust `trim_end_matches(pat)` for a non-empty string pattern (repeats). */
export function trimEndMatches(s: string, pat: string): string {
  while (pat.length > 0 && s.endsWith(pat)) s = s.slice(0, s.length - pat.length)
  return s
}

/**
 * Rust `str::lines()`: split on `\n`, strip one `\r` before each `\n`, keep a
 * bare trailing `\r` on the last line, and drop the empty piece after a final
 * line ending.
 */
export function rustLines(s: string): string[] {
  if (s.length === 0) return []
  const parts = s.split("\n")
  const out: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1
    let line = parts[i]
    if (last) {
      if (line.length > 0) out.push(line)
      continue
    }
    if (line.endsWith("\r")) line = line.slice(0, -1)
    out.push(line)
  }
  return out
}

/** Rust `to_ascii_uppercase`. */
export function asciiUpper(s: string): string {
  return s.replace(/[a-z]+/g, (m) => m.toUpperCase())
}

/** Rust `to_ascii_lowercase`. */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase())
}

/** Rust `Path::file_name` for a forward-slash path (None → undefined). */
export function pathFileName(p: string): string | undefined {
  const segs = p.split("/").filter((s, i) => s.length > 0 && !(s === "." && i > 0))
  if (segs.length === 0) return undefined
  const last = segs[segs.length - 1]
  if (last === ".." || (last === "." && segs.length === 1)) return undefined
  return last
}

/** Rust `Path::extension` of a file name (`rsplit_file_at_dot`). */
export function nameExtension(name: string): string | undefined {
  if (name === "..") return undefined
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1) : undefined
}

/** Rust `Path::file_stem` of a file name. */
export function nameStem(name: string): string {
  if (name === "..") return name
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(0, dot) : name
}

export function baseNameOf(rel: string): string {
  return rel.slice(rel.lastIndexOf("/") + 1)
}

/** Rust `Path::file_stem` of a whole path. */
export function pathStem(p: string): string {
  const name = pathFileName(p)
  return name === undefined ? "" : nameStem(name)
}

/** Files under the project's `wiki/` folder (what WalkDir::new(wiki) sees). */
export function isUnderWiki(rel: string): boolean {
  return rel.startsWith("wiki/") && rel.length > "wiki/".length
}

/**
 * Deterministic stand-in for the Rust directory walk. WalkDir and read_dir
 * yield entries in OS order (hash order on ext4, name order on NTFS/APFS),
 * so there is no single Rust order to copy. We use the order WalkDir gives
 * with `sort_by_file_name()`: depth first, siblings in byte order, so files
 * and directories interleave by name. Comparing the path segment by segment
 * with byte order gives exactly that.
 */
export function walkOrderCompare(a: string, b: string): number {
  const sa = a.split("/")
  const sb = b.split("/")
  const n = Math.min(sa.length, sb.length)
  for (let i = 0; i < n; i++) {
    if (sa[i] !== sb[i]) return byteCompare(sa[i], sb[i])
  }
  return sa.length - sb.length
}

/** The wiki files in walk order. */
export function wikiWalk(files: readonly WikiFile[]): WikiFile[] {
  return files.filter((f) => isUnderWiki(f.rel)).sort((a, b) => walkOrderCompare(a.rel, b.rel))
}

/** Rust `a.cmp(&b)` for Strings, as a sort comparator. */
export function cmpStr(a: string, b: string): number {
  return a === b ? 0 : byteCompare(a, b)
}

/**
 * An f32 as serde_json prints it: the shortest decimal that reads back as the
 * same f32 (JSON.stringify would print all the digits of the double). NaN and
 * infinities become null, as in serde_json.
 */
export function f32Json(x: number): number | null {
  const v = Math.fround(x)
  if (!Number.isFinite(v)) return null
  if (v === 0) return 0
  // A shorter decimal that reads back as v is also what 6-digit rounding gives,
  // so the search can start at 6 digits.
  for (let p = 6; p <= 9; p++) {
    const d = Number(v.toPrecision(p))
    if (Math.fround(d) === v) return d
  }
  return v
}
