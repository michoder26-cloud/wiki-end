/**
 * HTML → plain text in the style of the `html2text` crate's plain decorator
 * at 120 columns, which the desktop uses for e-book chapters (ebook.rs
 * `html_to_text`): `#` headings, `*`/`**` emphasis, `* ` and `1. ` list
 * items, `> ` quotes, `[text][n]` links with `[n]: url` footnotes, `[alt]`
 * images, word wrap at 120 columns. It is an approximation, not a port:
 * tables are rows of `a │ b`, and exotic markup is read as plain text.
 */
import { isElement, parseXml, textContent, type XmlElement, type XmlNode } from "./xml"

const WIDTH = 120

const SKIP = new Set(["head", "script", "style", "title", "template", "noscript", "svg", "math", "iframe", "object"])
/** Blocks separated from their neighbours by a blank line. */
const PARA = new Set(["p", "ul", "ol", "dl", "blockquote", "pre", "table", "h1", "h2", "h3", "h4", "h5", "h6", "hr"])
/** Blocks that only start on a new line. */
const LINE = new Set([
  "div", "section", "article", "header", "footer", "nav", "aside", "main", "figure", "figcaption", "address", "dt", "dd",
  "center", "body", "html", "li", "tr", "caption", "details", "summary", "form", "fieldset",
])

/** Terminal columns of one character (CJK and full-width forms take two). */
function charWidth(cp: number): number {
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}

export function displayWidth(s: string): number {
  let w = 0
  for (const ch of s) w += charWidth(ch.codePointAt(0)!)
  return w
}

/** Greedy word wrap; words wider than the line are cut. */
export function wrapWords(text: string, width: number): string[] {
  const avail = Math.max(1, width)
  const lines: string[] = []
  let cur = ""
  let curW = 0
  for (const word of text.split(" ")) {
    if (!word) continue
    let w = displayWidth(word)
    let rest = word
    if (cur && curW + 1 + w <= avail) {
      cur += " " + rest
      curW += 1 + w
      continue
    }
    if (cur) lines.push(cur)
    cur = ""
    curW = 0
    while (w > avail) {
      let piece = ""
      let pw = 0
      for (const ch of rest) {
        const cw = charWidth(ch.codePointAt(0)!)
        if (pw + cw > avail) break
        piece += ch
        pw += cw
      }
      lines.push(piece)
      rest = rest.slice(piece.length)
      w -= pw
    }
    cur = rest
    curW = w
  }
  if (cur) lines.push(cur)
  return lines
}

interface Prefix {
  first: string
  rest: string
  used: boolean
}

class Writer {
  lines: string[] = []
  links: string[] = []
  private buf = ""
  private prefixes: Prefix[] = []
  private wantBlank = false
  /** The last line written is a separator; never write two in a row. */
  private lastBlank = false

  private blankLine(): void {
    if (this.wantBlank && this.lines.length && !this.lastBlank) {
      this.lines.push(this.prefixes.map((p) => p.rest).join("").trimEnd())
      this.lastBlank = true
    }
    this.wantBlank = false
  }

  inline(text: string): void {
    if (!text) return
    if ((this.buf === "" || this.buf.endsWith(" ")) && text.startsWith(" ")) text = text.slice(1)
    this.buf += text
  }

  private prefixWidth(): number {
    return displayWidth(this.prefixes.map((p) => (p.used ? p.rest : p.first)).join(""))
  }

  private emit(line: string): void {
    this.blankLine()
    this.lastBlank = false
    this.lines.push(this.prefixes.map((p) => (p.used ? p.rest : p.first)).join("") + line)
    for (const p of this.prefixes) p.used = true
  }

  /** Ends the current line of inline text (a `<br>` or a block boundary). */
  flush(): void {
    const text = this.buf.trim()
    this.buf = ""
    if (!text) return
    for (const line of wrapWords(text, WIDTH - this.prefixWidth())) this.emit(line)
  }

  block(blank: boolean): void {
    this.flush()
    if (blank) this.wantBlank = true
  }

  raw(line: string): void {
    this.emit(line)
  }

  rule(): void {
    this.emit("─".repeat(Math.max(1, WIDTH - this.prefixWidth())))
  }

  push(first: string, rest: string): void {
    // A pending blank line belongs to the outer level, before the new prefix.
    this.blankLine()
    this.prefixes.push({ first, rest, used: false })
  }

  pop(): void {
    this.prefixes.pop()
  }
}

function render(node: XmlNode, w: Writer, listDepth: number): void {
  if (!isElement(node)) {
    w.inline(node.replace(/[ \t\n\r\f]+/g, " "))
    return
  }
  const name = node.name
  if (SKIP.has(name)) return
  const kids = (depth = listDepth) => {
    for (const c of node.children) render(c, w, depth)
  }

  switch (name) {
    case "br":
      w.flush()
      return
    case "hr":
      w.block(true)
      w.rule()
      w.block(true)
      return
    case "img": {
      const alt = (node.attrs.alt ?? node.attrs.title ?? "").trim()
      if (alt) w.inline(`[${alt}]`)
      return
    }
    case "strong":
    case "b":
      w.inline("**")
      kids()
      w.inline("**")
      return
    case "em":
    case "i":
      w.inline("*")
      kids()
      w.inline("*")
      return
    case "code":
    case "kbd":
    case "samp":
      w.inline("`")
      kids()
      w.inline("`")
      return
    case "a": {
      const href = node.attrs.href
      if (href === undefined) return kids()
      w.inline("[")
      kids()
      w.links.push(href)
      w.inline(`][${w.links.length}]`)
      return
    }
    case "pre": {
      w.block(true)
      let text = textContent(node)
      if (text.startsWith("\n")) text = text.slice(1)
      if (text.endsWith("\n")) text = text.slice(0, -1)
      for (const line of text.split("\n")) w.raw(line.replace(/\r$/, ""))
      w.block(true)
      return
    }
    case "ul":
    case "ol": {
      w.block(listDepth === 0)
      let n = Number(node.attrs.start ?? "1")
      if (!Number.isFinite(n)) n = 1
      for (const li of node.children) {
        if (!isElement(li) || li.name !== "li") {
          render(li, w, listDepth + 1)
          continue
        }
        const marker = name === "ol" ? `${n++}. ` : "* "
        w.block(false)
        w.push(marker, " ".repeat(marker.length))
        for (const c of li.children) render(c, w, listDepth + 1)
        w.block(false)
        w.pop()
      }
      w.block(listDepth === 0)
      return
    }
    case "blockquote":
      w.block(true)
      w.push("> ", "> ")
      kids()
      w.block(true)
      w.pop()
      return
    case "table": {
      w.block(true)
      const rows: XmlElement[] = []
      const collect = (el: XmlElement) => {
        for (const c of el.children) {
          if (!isElement(c)) continue
          if (c.name === "tr") rows.push(c)
          else if (c.name !== "table") collect(c)
        }
      }
      collect(node)
      for (const tr of rows) {
        const cells = tr.children
          .filter((c): c is XmlElement => isElement(c) && (c.name === "td" || c.name === "th"))
          .map((c) => textContent(c).replace(/\s+/g, " ").trim())
        if (cells.some((c) => c)) w.raw(cells.join(" │ "))
      }
      w.block(true)
      return
    }
  }

  const heading = /^h([1-6])$/.exec(name)
  if (heading) {
    w.block(true)
    w.inline(`${"#".repeat(Number(heading[1]))} `)
    kids()
    w.block(true)
    return
  }
  if (PARA.has(name)) {
    w.block(true)
    kids()
    w.block(true)
    return
  }
  if (LINE.has(name)) {
    w.block(false)
    kids()
    w.block(false)
    return
  }
  kids()
}

export function htmlToText(html: string): string {
  const root = parseXml(html, { html: true })
  const w = new Writer()
  for (const c of root.children) render(c, w, 0)
  w.block(false)
  let out = w.lines.join("\n").replace(/^\n+/, "").replace(/\n+$/, "")
  if (w.links.length) out += `\n\n${w.links.map((u, i) => `[${i + 1}]: ${u}`).join("\n")}`
  return out
}
