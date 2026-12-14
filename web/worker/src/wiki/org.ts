// Port of org_to_markdown and its helpers in src-tauri/src/commands/fs.rs:246-364
// (llm_wiki v0.6.13). Source blocks are copied verbatim, never executed.

import { asciiLower, asciiUpper, isRustWhitespace, rustLines, rustTrim } from "./rust"

/** fs.rs:246 org_to_markdown. */
export function orgToMarkdown(content: string): string {
  const normalized = content.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
  const output: string[] = []
  let blockEnd: string | undefined

  for (const line of rustLines(normalized)) {
    const trimmed = rustTrim(line)
    const upper = asciiUpper(trimmed)
    if (blockEnd !== undefined) {
      if (upper === blockEnd) {
        output.push("```")
        blockEnd = undefined
      } else {
        output.push(line)
      }
      continue
    }

    // fs.rs:264-279
    if (upper.startsWith("#+BEGIN_SRC")) {
      const language = splitWhitespace(rustTrim(trimmed.slice(11)))[0] ?? ""
      output.push("```" + language)
      blockEnd = "#+END_SRC"
      continue
    }
    if (upper === "#+BEGIN_EXAMPLE") {
      output.push("```text")
      blockEnd = "#+END_EXAMPLE"
      continue
    }
    if (upper === "#+BEGIN_QUOTE") {
      output.push("```text")
      blockEnd = "#+END_QUOTE"
      continue
    }

    // fs.rs:281-288
    const keyword = parseOrgKeyword(trimmed)
    if (keyword) {
      const [key, value] = keyword
      if (key === "TITLE") {
        output.push(`# ${value}`)
      } else if (key !== "OPTIONS" && key !== "PROPERTY" && key !== "SETUPFILE") {
        output.push(`**${titleCaseAscii(key)}:** ${value}`)
      }
      continue
    }

    // fs.rs:290-297
    const heading = parseOrgHeading(line)
    if (heading) {
      const [level, text] = heading
      output.push(`${"#".repeat(Math.min(level, 6))} ${convertOrgLinks(text)}`)
      continue
    }

    // fs.rs:299-308 table rule lines
    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      trimmed.includes("+") &&
      /^[|+\-: ]*$/.test(trimmed)
    ) {
      output.push(trimmed.replaceAll("+", "|"))
      continue
    }

    output.push(convertOrgLinks(line))
  }
  if (blockEnd !== undefined) output.push("```")
  return output.join("\n")
}

/** Rust `split_whitespace`. */
function splitWhitespace(s: string): string[] {
  const out: string[] = []
  let cur = ""
  for (const ch of s) {
    if (isRustWhitespace(ch.codePointAt(0) ?? 0)) {
      if (cur.length > 0) out.push(cur)
      cur = ""
    } else {
      cur += ch
    }
  }
  if (cur.length > 0) out.push(cur)
  return out
}

/** fs.rs:318 parse_org_keyword. */
function parseOrgKeyword(line: string): [string, string] | undefined {
  if (!line.startsWith("#+")) return undefined
  const rest = line.slice(2)
  const colon = rest.indexOf(":")
  if (colon === -1) return undefined
  const key = rest.slice(0, colon)
  if (key.length === 0 || !/^[A-Za-z0-9_]+$/.test(key)) return undefined
  return [asciiUpper(key), rustTrim(rest.slice(colon + 1))]
}

/** fs.rs:327 parse_org_heading. */
function parseOrgHeading(line: string): [number, string] | undefined {
  let stars = 0
  while (stars < line.length && line[stars] === "*") stars++
  if (stars === 0 || line[stars] !== " ") return undefined
  return [stars, rustTrim(line.slice(stars + 1))]
}

/** fs.rs:335 title_case_ascii. */
function titleCaseAscii(value: string): string {
  const lower = asciiLower(value.replaceAll("_", " "))
  if (lower.length === 0) return ""
  return asciiUpper(lower[0]) + lower.slice(1)
}

/** fs.rs:344 convert_org_links. */
function convertOrgLinks(line: string): string {
  let out = ""
  let rest = line
  for (;;) {
    const start = rest.indexOf("[[")
    if (start === -1) break
    out += rest.slice(0, start)
    const after = rest.slice(start + 2)
    const end = after.indexOf("]]")
    if (end === -1) return out + rest.slice(start)
    const inner = after.slice(0, end)
    const sep = inner.indexOf("][")
    if (sep !== -1) {
      out += `[${inner.slice(sep + 2)}](${inner.slice(0, sep)})`
    } else {
      out += `<${inner}>`
    }
    rest = after.slice(end + 2)
  }
  return out + rest
}
