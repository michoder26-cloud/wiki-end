/**
 * RTF → text by control-word stripping. The desktop reads RTF only through
 * AnyDoc (no compat parser), whose Markdown could not be inspected, so the
 * output here is plain paragraphs joined by blank lines (`\line` keeps a
 * line break, `\tab` a tab). Fonts, colours, styles, document info,
 * pictures, objects and field instructions are skipped; field results kept.
 */

import { decodeCp1252 } from "./cp1252"

const SKIP_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata", "fldinst", "themedata", "colorschememapping",
  "datastore", "latentstyles", "listtable", "listoverridetable", "rsidtbl", "generator", "xmlnstbl", "mmathPr",
  "header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf", "filetbl", "revtbl",
  "pgdsctbl", "bkmkstart", "bkmkend", "nonshppict", "shppict", "blipuid", "datafield", "formfield", "template",
  "wgrffmtfilter", "xe", "tc", "listpicture", "passwordhash", "protusertbl",
])

const SYMBOLS: Record<string, string> = {
  bullet: "•", emdash: "—", endash: "–", emspace: " ", enspace: " ", qmspace: " ",
  lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", zwj: "‍", zwnj: "‌",
}

const CODEPAGE_LABELS: Record<number, string> = {
  932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 10000: "macintosh", 65001: "utf-8",
}

interface Decoder {
  decode(bytes: Uint8Array): string
}

function decoderFor(cp: number): Decoder {
  if (cp === 1252 || !(cp in CODEPAGE_LABELS || (cp >= 874 && cp <= 1258))) return { decode: decodeCp1252 }
  const label = CODEPAGE_LABELS[cp] ?? (cp >= 874 && cp <= 1258 ? `windows-${cp}` : "windows-1252")
  try {
    return new TextDecoder(label)
  } catch {
    return { decode: decodeCp1252 }
  }
}

interface GroupState {
  skip: boolean
  uc: number
}

export function rtfToText(src: string): string {
  let cp = 1252
  let decoder = decoderFor(cp)
  const paragraphs: string[] = []
  let current = ""
  const pendingBytes: number[] = []
  const stack: GroupState[] = []
  let state: GroupState = { skip: false, uc: 1 }
  /** Fallback characters still to drop after a \uN. */
  let toSkip = 0
  /** The group just opened (and `\*` seen) — its first control word decides whether to skip it. */
  let groupStart = false
  let ignorable = false

  const flushBytes = () => {
    if (pendingBytes.length) {
      current += decoder.decode(new Uint8Array(pendingBytes))
      pendingBytes.length = 0
    }
  }
  const emit = (text: string) => {
    if (state.skip) return
    if (toSkip > 0) {
      toSkip--
      return
    }
    flushBytes()
    current += text
  }
  const endParagraph = () => {
    if (state.skip) return
    flushBytes()
    paragraphs.push(current)
    current = ""
  }

  const len = src.length
  let i = 0
  while (i < len) {
    const ch = src[i]
    if (ch === "{") {
      stack.push(state)
      state = { ...state }
      groupStart = true
      ignorable = false
      i++
      continue
    }
    if (ch === "}") {
      if (!state.skip) flushBytes()
      state = stack.pop() ?? { skip: false, uc: 1 }
      groupStart = false
      i++
      continue
    }
    if (ch === "\r" || ch === "\n") {
      i++
      continue
    }
    if (ch !== "\\") {
      groupStart = false
      emit(ch)
      i++
      continue
    }
    // A control word or symbol.
    const next = src[i + 1] ?? ""
    if (/[A-Za-z]/.test(next)) {
      let j = i + 1
      while (j < len && /[A-Za-z]/.test(src[j])) j++
      const word = src.slice(i + 1, j)
      let param: number | null = null
      const m = /^-?[0-9]{1,10}/.exec(src.slice(j, j + 11))
      if (m) {
        param = Number(m[0])
        j += m[0].length
      }
      if (src[j] === " ") j++
      i = j
      const first = groupStart
      groupStart = false
      if (first && (ignorable || SKIP_DESTINATIONS.has(word))) {
        state.skip = true
        continue
      }
      if (state.skip) continue
      switch (word) {
        case "par":
        case "sect":
        case "page":
        case "row":
          endParagraph()
          break
        case "line":
          emit("\n")
          break
        case "tab":
        case "cell":
          emit("\t")
          break
        case "ansicpg":
          if (param !== null) {
            cp = param
            decoder = decoderFor(cp)
          }
          break
        case "uc":
          if (param !== null && param >= 0) state.uc = param
          break
        case "u":
          if (param !== null) {
            flushBytes()
            const code = param < 0 ? param + 65536 : param
            if (toSkip > 0) toSkip = 0
            current += String.fromCharCode(code)
            toSkip = state.uc
          }
          break
        default:
          if (SYMBOLS[word]) emit(SYMBOLS[word])
      }
      continue
    }
    // Control symbols.
    i += 2
    switch (next) {
      case "*":
        ignorable = true
        break
      case "'": {
        const hex = src.slice(i, i + 2)
        i += 2
        if (state.skip) break
        if (toSkip > 0) {
          toSkip--
          break
        }
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) pendingBytes.push(parseInt(hex, 16))
        break
      }
      case "\\":
      case "{":
      case "}":
        emit(next)
        break
      case "~":
        emit(" ")
        break
      case "_":
        emit("-")
        break
      case "\n":
      case "\r":
        endParagraph()
        break
      default:
        // \- (optional hyphen), \| and others: nothing to print.
        break
    }
  }
  flushBytes()
  paragraphs.push(current)
  return paragraphs.map((p) => p.trim()).filter(Boolean).join("\n\n")
}

export function extractRtf(bytes: Uint8Array, path: string): string {
  // RTF is 7-bit ASCII; stray 8-bit bytes are read as Windows-1252.
  const src = decodeCp1252(bytes)
  if (!src.trimStart().startsWith("{\\rtf")) throw `Failed to parse RTF '${path}': the file does not start with {\\rtf`
  const text = rtfToText(src)
  // Desktop: empty AnyDoc output falls through to the compat parser, which has none for RTF.
  if (!text.trim()) throw "no compatibility parser is available for .rtf"
  return text
}
