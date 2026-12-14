// Pure parts of create_missing_wiki_page_inner and safe_missing_page_stem in
// src-tauri/src/commands/fs.rs:1414-1535 (llm_wiki v0.6.13). The caller does
// the storage work: check the project, pick the name with nextFreeStem, then
// create `wiki/concepts/<stem>.md` without overwriting.

import { asciiUpper, chars, charCount, isRustControl, isRustWhitespace, rustTrim, trimChars, utf8Len } from "./rust"

const MAX_TITLE_CHARS = 200
const MAX_CONTENT_BYTES = 2 * 1024 * 1024
const MAX_STEM_CHARS = 120
const CONCEPTS_DIR = "wiki/concepts"

/**
 * fs.rs:1421-1435: trim, require 1..200 chars (code points), turn control
 * chars into spaces and trim again. Returns the cleaned title; it can end
 * up empty (for example a lone control char), exactly as in Rust.
 */
export function validateMissingPageTitle(title: string): string {
  const trimmed = rustTrim(title)
  if (trimmed.length === 0 || charCount(trimmed) > MAX_TITLE_CHARS) {
    throw new Error("Missing-link page title must contain 1 to 200 characters")
  }
  const normalized = chars(trimmed)
    .map((c) => (isRustControl(c.codePointAt(0) ?? 0) ? " " : c))
    .join("")
  return rustTrim(normalized)
}

/** fs.rs:1436-1438: content is limited to 2 MiB of UTF-8. */
export function validateMissingPageContent(content: string | null | undefined): void {
  if (content !== null && content !== undefined && utf8Len(content) > MAX_CONTENT_BYTES) {
    throw new Error("Missing-link page content exceeds the 2 MB limit")
  }
}

/** fs.rs:1496 safe_missing_page_stem. */
export function safeMissingPageStem(title: string): string {
  let stem = chars(title)
    .map((c) => {
      const cp = c.codePointAt(0) ?? 0
      if (isRustControl(cp) || '<>:"/\\|?*'.includes(c)) return "-"
      if (isRustWhitespace(cp)) return " "
      return c
    })
    .join("")
  while (stem.includes("--")) stem = stem.replaceAll("--", "-")
  stem = trimChars(stem, " .-")
  if (stem.length === 0) stem = "untitled"
  // fs.rs:1521-1533 Windows device names, checked on the part before the first '.'
  const device = asciiUpper(stem.split(".")[0])
  const reserved =
    device === "CON" ||
    device === "PRN" ||
    device === "AUX" ||
    device === "NUL" ||
    (utf8Len(device) === 4 &&
      (device.startsWith("COM") || device.startsWith("LPT")) &&
      device[3] >= "1" &&
      device[3] <= "9")
  if (reserved) stem = `page-${stem}`
  return chars(stem).slice(0, MAX_STEM_CHARS).join("")
}

/**
 * fs.rs:1453-1463: `<stem>.md`, then `<stem>-2.md` … `<stem>-9999.md`.
 * `exists` gets the project-relative rel under wiki/concepts/. Returns the
 * free stem (without ".md").
 */
export function nextFreeStem(stem: string, exists: (rel: string) => boolean): string {
  const relOf = (s: string) => `${CONCEPTS_DIR}/${s}.md`
  let candidate = stem
  for (let suffix = 2; suffix <= 9999; suffix++) {
    if (!exists(relOf(candidate))) break
    candidate = `${stem}-${suffix}`
  }
  if (exists(relOf(candidate))) throw new Error("Could not allocate a unique wiki page filename")
  return candidate
}

/** "YYYY-MM-DD" as chrono's `Utc::now().format("%Y-%m-%d")` prints it. */
function utcDate(date: string | Date): string {
  if (date instanceof Date) {
    if (Number.isNaN(date.getTime())) throw new Error("Invalid date")
    return date.toISOString().slice(0, 10)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Expected a YYYY-MM-DD date, got '${date}'`)
  return date
}

/**
 * fs.rs:1464-1468 default concept page. `title` is the cleaned title from
 * validateMissingPageTitle; only `"` is escaped, as in Rust.
 */
export function missingPageDefaultBody(title: string, isoDate: string | Date): string {
  const today = utcDate(isoDate)
  const escapedTitle = title.replaceAll('"', '\\"')
  return `---\ntype: concept\ntitle: "${escapedTitle}"\ncreated: ${today}\nupdated: ${today}\ntags: []\nrelated: []\n---\n\n# ${title}\n`
}

/** fs.rs:1469-1471: the given content unless it is blank, else the default. */
export function missingPageBody(title: string, content: string | null | undefined, isoDate: string | Date): string {
  if (content !== null && content !== undefined && rustTrim(content).length > 0) return content
  return missingPageDefaultBody(title, isoDate)
}
