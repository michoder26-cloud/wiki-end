/**
 * A small, forgiving XML / HTML scanner that builds a plain element tree.
 *
 * DOMParser is not available in Node (tests) nor in a Web Worker, so the
 * extractors use this instead, like the Rust compat code scans XML by hand.
 * It never throws: unknown or broken markup degrades to text.
 */

export interface XmlElement {
  /** Qualified name as written (`w:p`); lower-cased in HTML mode. */
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
}
export type XmlNode = XmlElement | string

export interface ParseOptions {
  /** HTML rules: void elements, raw-text script/style, case-insensitive names, HTML entities. */
  html?: boolean
}

/** Elements nested deeper than this are attached to the deepest allowed parent (stack safety). */
const MAX_DEPTH = 256

const HTML_VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
])
const HTML_RAW = new Set(["script", "style", "textarea", "title"])

// The common HTML named entities; XML only defines the first five.
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  nbsp: " ", shy: "­", copy: "©", reg: "®", trade: "™", deg: "°", plusmn: "±", times: "×", divide: "÷",
  middot: "·", bull: "•", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", sbquo: "‚",
  ldquo: "“", rdquo: "”", bdquo: "„", laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›", sect: "§", para: "¶",
  euro: "€", pound: "£", yen: "¥", cent: "¢", iexcl: "¡", iquest: "¿", dagger: "†", Dagger: "‡", prime: "′",
  Prime: "″", ensp: " ", emsp: " ", thinsp: " ", zwnj: "‌", zwj: "‍", frac12: "½",
  frac14: "¼", frac34: "¾", sup1: "¹", sup2: "²", sup3: "³", micro: "µ", larr: "←", rarr: "→", uarr: "↑",
  darr: "↓", harr: "↔", hearts: "♥", szlig: "ß", aelig: "æ", AElig: "Æ", oelig: "œ", OElig: "Œ", oslash: "ø",
  Oslash: "Ø", aring: "å", Aring: "Å", ccedil: "ç", Ccedil: "Ç", ntilde: "ñ", Ntilde: "Ñ", eth: "ð", thorn: "þ",
}
// Letters with the usual accents: &eacute; &Uuml; ...
for (const [accent, marks] of Object.entries({
  acute: ["aá", "eé", "ií", "oó", "uú", "yý", "AÁ", "EÉ", "IÍ", "OÓ", "UÚ", "YÝ"],
  grave: ["aà", "eè", "iì", "oò", "uù", "AÀ", "EÈ", "IÌ", "OÒ", "UÙ"],
  circ: ["aâ", "eê", "iî", "oô", "uû", "AÂ", "EÊ", "IÎ", "OÔ", "UÛ"],
  uml: ["aä", "eë", "iï", "oö", "uü", "yÿ", "AÄ", "EË", "IÏ", "OÖ", "UÜ"],
  tilde: ["aã", "oõ", "AÃ", "OÕ"],
})) {
  for (const pair of marks) NAMED_ENTITIES[pair[0] + accent] = pair[1]
}

function codePointToString(cp: number): string | null {
  if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null
  return String.fromCodePoint(cp)
}

/** Decodes `&name;`, `&#123;` and `&#x1F;`. Unknown references stay as written. */
export function decodeEntities(text: string, html = false): string {
  if (!text.includes("&")) return text
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, ref: string) => {
    if (ref[0] === "#") {
      const cp = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
      return codePointToString(cp) ?? whole
    }
    if (!html) {
      const x = ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[ref]
      return x ?? whole
    }
    return NAMED_ENTITIES[ref] ?? whole
  })
}

const NAME_CHAR = /[^\s/>=]/

function parseAttrs(src: string, html: boolean): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const name = html ? m[1].toLowerCase() : m[1]
    const raw = m[2] ?? m[3] ?? m[4] ?? ""
    if (!(name in attrs)) attrs[name] = decodeEntities(raw, html)
  }
  return attrs
}

/** Parses `src` into a synthetic `#root` element. */
export function parseXml(src: string, options: ParseOptions = {}): XmlElement {
  const html = options.html === true
  const root: XmlElement = { name: "#root", attrs: {}, children: [] }
  const stack: XmlElement[] = [root]
  const len = src.length
  let i = 0
  let textStart = 0

  const top = () => stack[stack.length - 1]
  const flushText = (end: number) => {
    if (end > textStart) {
      const text = decodeEntities(src.slice(textStart, end), html)
      const kids = top().children
      const last = kids[kids.length - 1]
      if (typeof last === "string") kids[kids.length - 1] = last + text
      else kids.push(text)
    }
  }
  const pushText = (text: string) => {
    if (!text) return
    const kids = top().children
    const last = kids[kids.length - 1]
    if (typeof last === "string") kids[kids.length - 1] = last + text
    else kids.push(text)
  }

  while (i < len) {
    const lt = src.indexOf("<", i)
    if (lt < 0) break
    const next = src[lt + 1]
    if (next === "!") {
      flushText(lt)
      if (src.startsWith("<!--", lt)) {
        const end = src.indexOf("-->", lt + 4)
        i = end < 0 ? len : end + 3
      } else if (src.startsWith("<![CDATA[", lt)) {
        const end = src.indexOf("]]>", lt + 9)
        pushText(src.slice(lt + 9, end < 0 ? len : end))
        i = end < 0 ? len : end + 3
      } else {
        const end = src.indexOf(">", lt + 2)
        i = end < 0 ? len : end + 1
      }
      textStart = i
      continue
    }
    if (next === "?") {
      flushText(lt)
      const end = src.indexOf("?>", lt + 2)
      i = end < 0 ? len : end + 2
      textStart = i
      continue
    }
    const closing = next === "/"
    const nameStart = closing ? lt + 2 : lt + 1
    if (nameStart >= len || !NAME_CHAR.test(src[nameStart])) {
      // A bare "<" in text (common in sloppy HTML).
      i = lt + 1
      continue
    }
    // Find the end of the tag, skipping ">" inside quoted attribute values.
    let j = nameStart
    let quote = ""
    while (j < len) {
      const c = src[j]
      if (quote) {
        if (c === quote) quote = ""
      } else if (c === '"' || c === "'") {
        quote = c
      } else if (c === ">") {
        break
      }
      j++
    }
    flushText(lt)
    const inner = src.slice(nameStart, j)
    i = j < len ? j + 1 : len
    textStart = i
    let k = 0
    while (k < inner.length && NAME_CHAR.test(inner[k])) k++
    let name = inner.slice(0, k)
    if (html) name = name.toLowerCase()

    if (closing) {
      for (let s = stack.length - 1; s > 0; s--) {
        if (stack[s].name === name) {
          stack.length = s
          break
        }
      }
      continue
    }

    const selfClosing = inner.endsWith("/")
    const attrs = parseAttrs(inner.slice(k, selfClosing ? -1 : undefined), html)
    const el: XmlElement = { name, attrs, children: [] }
    top().children.push(el)
    if (selfClosing || (html && HTML_VOID.has(name))) continue
    if (html && HTML_RAW.has(name)) {
      const closeRe = new RegExp(`</${name}(?=[\\s>/])`, "ig")
      closeRe.lastIndex = i
      const found = closeRe.exec(src)
      const close = found ? found.index : -1
      const end = close < 0 ? len : close
      el.children.push(src.slice(i, end))
      const gt = close < 0 ? len : src.indexOf(">", close)
      i = gt < 0 ? len : gt + 1
      textStart = i
      continue
    }
    if (stack.length < MAX_DEPTH) stack.push(el)
  }
  flushText(len)
  return root
}

/** `w:p` → `p`. */
export function localName(name: string): string {
  const colon = name.indexOf(":")
  return colon < 0 ? name : name.slice(colon + 1)
}

export function isElement(node: XmlNode): node is XmlElement {
  return typeof node !== "string"
}

/** Direct element children, optionally filtered by local name. */
export function childElements(el: XmlElement, local?: string): XmlElement[] {
  const out: XmlElement[] = []
  for (const c of el.children) if (isElement(c) && (local === undefined || localName(c.name) === local)) out.push(c)
  return out
}

export function firstChild(el: XmlElement, local: string): XmlElement | undefined {
  for (const c of el.children) if (isElement(c) && localName(c.name) === local) return c
  return undefined
}

/** Every descendant with this local name, in document order (iterative). */
export function findAll(el: XmlElement, local: string): XmlElement[] {
  const out: XmlElement[] = []
  const stack: XmlNode[] = [...el.children].reverse()
  while (stack.length) {
    const n = stack.pop()!
    if (!isElement(n)) continue
    if (localName(n.name) === local) out.push(n)
    for (let c = n.children.length - 1; c >= 0; c--) stack.push(n.children[c])
  }
  return out
}

export function findFirst(el: XmlElement, local: string): XmlElement | undefined {
  return findAll(el, local)[0]
}

/** Concatenated text of all descendants. */
export function textContent(el: XmlNode): string {
  if (!isElement(el)) return el
  let out = ""
  const stack: XmlNode[] = [el]
  while (stack.length) {
    const n = stack.pop()!
    if (!isElement(n)) out += n
    else for (let c = n.children.length - 1; c >= 0; c--) stack.push(n.children[c])
  }
  return out
}

/** Attribute by local name (`w:val` matches `val`). */
export function attr(el: XmlElement, local: string): string | undefined {
  if (local in el.attrs) return el.attrs[local]
  for (const [k, v] of Object.entries(el.attrs)) if (localName(k) === local) return v
  return undefined
}

/**
 * The Rust compat parsers' entity decoding (fs.rs:828-836), kept literally:
 * five entities plus `&#10;` / `&#13;`, `&amp;` first.
 */
export function decodeXmlEntitiesCompat(text: string): string {
  const pairs: [string, string][] = [
    ["&amp;", "&"], ["&lt;", "<"], ["&gt;", ">"], ["&quot;", '"'], ["&apos;", "'"], ["&#10;", "\n"], ["&#13;", ""],
  ]
  let out = text
  for (const [from, to] of pairs) out = out.split(from).join(to)
  return out
}
