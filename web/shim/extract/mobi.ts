/**
 * MOBI → Markdown, following `extract_mobi` (ebook.rs): DRM-free files only,
 * PalmDOC or no compression, a metadata header, and the whole book body
 * (HTML → text) after it. HUFF/CDIC-compressed books are refused.
 */
import { BoundedText, checkEbookSize, EPUB_LIMITS, ebookHeader, fileStem } from "./epub"
import { decodeCp1252 } from "./cp1252"
import { htmlToText } from "./html-text"

const MB = 1024 * 1024

/** The `mobi` crate's `Language` names, by Windows primary language id (locale & 0xFF). */
const LANGUAGES: Record<number, string> = {
  0x00: "Neutral", 0x36: "Afrikaans", 0x1c: "Albanian", 0x01: "Arabic", 0x2b: "Armenian", 0x4d: "Assamese", 0x2c: "Azeri",
  0x2d: "Basque", 0x23: "Belarusian", 0x45: "Bengali", 0x02: "Bulgarian", 0x03: "Catalan", 0x04: "Chinese", 0x05: "Czech",
  0x06: "Danish", 0x13: "Dutch", 0x09: "English", 0x25: "Estonian", 0x38: "Faeroese", 0x29: "Farsi", 0x0b: "Finnish",
  0x0c: "French", 0x37: "Georgian", 0x07: "German", 0x08: "Greek", 0x47: "Gujarati", 0x0d: "Hebrew", 0x39: "Hindi",
  0x0e: "Hungarian", 0x0f: "Icelandic", 0x21: "Indonesian", 0x10: "Italian", 0x11: "Japanese", 0x4b: "Kannada",
  0x3f: "Kazak", 0x57: "Konkani", 0x12: "Korean", 0x26: "Latvian", 0x27: "Lithuanian", 0x2f: "Macedonian", 0x3e: "Malay",
  0x4c: "Malayalam", 0x3a: "Maltese", 0x4e: "Marathi", 0x61: "Nepali", 0x14: "Norwegian", 0x48: "Oriya", 0x15: "Polish",
  0x16: "Portuguese", 0x46: "Punjabi", 0x17: "Rhaetoromanic", 0x18: "Romanian", 0x19: "Russian", 0x3b: "Sami",
  0x4f: "Sanskrit", 0x1a: "Serbian", 0x1b: "Slovak", 0x24: "Slovenian", 0x2e: "Sorbian", 0x0a: "Spanish", 0x30: "Sutu",
  0x41: "Swahili", 0x1d: "Swedish", 0x49: "Tamil", 0x44: "Tatar", 0x4a: "Telugu", 0x1e: "Thai", 0x31: "Tsonga",
  0x32: "Tswana", 0x1f: "Turkish", 0x22: "Ukrainian", 0x20: "Urdu", 0x43: "Uzbek", 0x2a: "Vietnamese", 0x34: "Xhosa",
  0x35: "Zulu",
}

/** PalmDOC LZ77 (compression type 2). */
export function palmDocDecompress(input: Uint8Array, maxOut = 64 * 1024): Uint8Array {
  const out: number[] = []
  let i = 0
  while (i < input.length && out.length < maxOut) {
    const c = input[i++]
    if (c >= 1 && c <= 8) {
      for (let k = 0; k < c && i < input.length; k++) out.push(input[i++])
    } else if (c <= 0x7f) {
      out.push(c)
    } else if (c <= 0xbf) {
      if (i >= input.length) break
      const x = ((c << 8) | input[i++]) & 0x3fff
      const dist = x >> 3
      const n = (x & 7) + 3
      if (dist === 0 || dist > out.length) continue
      for (let k = 0; k < n; k++) out.push(out[out.length - dist])
    } else {
      out.push(0x20, c ^ 0x80)
    }
  }
  return new Uint8Array(out)
}

/** Size of one backward-encoded trailing entry (calibre `sizeof_trailing_entry`). */
function trailingEntrySize(data: Uint8Array, end: number): number {
  let bitpos = 0
  let result = 0
  let p = end
  for (;;) {
    if (p <= 0) return result
    const v = data[p - 1]
    result |= (v & 0x7f) << bitpos
    bitpos += 7
    p--
    if ((v & 0x80) !== 0 || bitpos >= 28 || p === 0) return result
  }
}

/** Removes the per-record trailing entries announced by the extra-data flags. */
export function stripTrailingEntries(data: Uint8Array, flags: number): Uint8Array {
  let size = data.length
  let num = 0
  let f = flags >> 1
  while (f) {
    if (f & 1) num += trailingEntrySize(data, size - num)
    f >>= 1
  }
  if (flags & 1 && size - num - 1 >= 0) num += (data[size - num - 1] & 0x3) + 1
  size = Math.max(0, size - num)
  return data.subarray(0, size)
}

interface MobiBook {
  title: string
  author?: string
  publisher?: string
  language: string
  encryption: number
  compression: number
  textLength: number
  text: () => string
}

function parseMobi(b: Uint8Array): MobiBook {
  if (b.length < 78) throw "file is too short for a Palm database"
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const type = String.fromCharCode(...b.subarray(60, 68))
  if (type !== "BOOKMOBI" && type !== "TEXtREAd") throw `not a MOBI file (type '${type.replace(/[^\x20-\x7e]/g, "?")}')`
  const count = dv.getUint16(76)
  if (count < 2 || 78 + count * 8 > b.length) throw "invalid record list"
  const offsets: number[] = []
  for (let r = 0; r < count; r++) offsets.push(dv.getUint32(78 + r * 8))
  const recordAt = (r: number) => {
    const start = offsets[r]
    const end = r + 1 < count ? offsets[r + 1] : b.length
    if (start > end || end > b.length) throw `record ${r} is out of range`
    return b.subarray(start, end)
  }
  const rec0 = recordAt(0)
  if (rec0.length < 16) throw "record 0 is too short"
  const r0 = new DataView(rec0.buffer, rec0.byteOffset, rec0.byteLength)
  const compression = r0.getUint16(0)
  const textLength = r0.getUint32(4)
  const textRecords = r0.getUint16(8)
  const encryption = r0.getUint16(12)

  let encoding = 1252
  let title = ""
  let locale = 0
  let extraFlags = 0
  const exth = new Map<number, string>()
  const utf8 = new TextDecoder("utf-8")
  const hasMobi = rec0.length >= 24 && String.fromCharCode(...rec0.subarray(16, 20)) === "MOBI"
  if (hasMobi) {
    const headerLen = r0.getUint32(20)
    if (rec0.length >= 32) encoding = r0.getUint32(28)
    const dec = { decode: (b: Uint8Array) => (encoding === 65001 ? utf8.decode(b) : decodeCp1252(b)) }
    if (rec0.length >= 96) {
      const nameOff = r0.getUint32(84)
      const nameLen = r0.getUint32(88)
      if (nameOff + nameLen <= rec0.length) title = dec.decode(rec0.subarray(nameOff, nameOff + nameLen))
      locale = r0.getUint32(92)
    }
    if (headerLen >= 0xe4 && rec0.length >= 244) extraFlags = r0.getUint16(242)
    const exthFlags = rec0.length >= 132 ? r0.getUint32(128) : 0
    let p = 16 + headerLen
    if (exthFlags & 0x40 && p + 12 <= rec0.length && String.fromCharCode(...rec0.subarray(p, p + 4)) === "EXTH") {
      const n = r0.getUint32(p + 8)
      p += 12
      for (let k = 0; k < n && p + 8 <= rec0.length; k++) {
        const t = r0.getUint32(p)
        const l = r0.getUint32(p + 4)
        if (l < 8 || p + l > rec0.length) break
        if (!exth.has(t)) exth.set(t, (encoding === 65001 ? utf8 : dec).decode(rec0.subarray(p + 8, p + l)))
        p += l
      }
    }
  }
  if (!title.trim()) title = exth.get(503) ?? ""

  return {
    title,
    author: exth.get(100),
    publisher: exth.get(101),
    language: LANGUAGES[locale & 0xff] ?? "Unknown",
    encryption,
    compression,
    textLength,
    text: () => {
      if (compression !== 1 && compression !== 2) {
        throw compression === 17480 ? "HUFF/CDIC compression is not supported in the web version" : `unknown compression type ${compression}`
      }
      const parts: Uint8Array[] = []
      let total = 0
      for (let r = 1; r <= textRecords && r < count; r++) {
        let rec = recordAt(r)
        if (extraFlags) rec = stripTrailingEntries(rec, extraFlags)
        const data = compression === 2 ? palmDocDecompress(rec) : rec
        parts.push(data)
        total += data.length
        if (total > EPUB_LIMITS.maxOutputBytes) throw `the text records hold more than ${EPUB_LIMITS.maxOutputBytes / MB} MB`
      }
      const all = new Uint8Array(total)
      let o = 0
      for (const part of parts) {
        all.set(part, o)
        o += part.length
      }
      const body = textLength > 0 && textLength < all.length ? all.subarray(0, textLength) : all
      if (encoding === 65001) {
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(body)
        } catch {
          return utf8.decode(body)
        }
      }
      return decodeCp1252(body)
    },
  }
}

export async function extractMobi(bytes: Uint8Array, path: string): Promise<string> {
  checkEbookSize(bytes)
  let book: MobiBook
  try {
    book = parseMobi(bytes)
  } catch (e) {
    throw `Failed to parse MOBI '${path}': ${String(e)}`
  }
  if (book.encryption !== 0) throw "Encrypted/DRM-protected MOBI files are not supported"
  if (book.textLength > EPUB_LIMITS.maxOutputBytes) throw `MOBI declares more than ${EPUB_LIMITS.maxOutputBytes / MB} MB of text`
  const title = book.title.trim() || fileStem(path)
  let raw: string
  try {
    raw = book.text()
  } catch (e) {
    throw `Failed to parse MOBI '${path}': ${String(e)}`
  }
  const text = raw.includes("<") ? htmlToText(raw) : raw
  if (!text.trim()) throw "MOBI contains no extractable text"
  const out = new BoundedText(ebookHeader(title, book.author, book.language, book.publisher, "mobi"), EPUB_LIMITS.maxOutputBytes)
  out.push(`\n\n${text.trim()}`)
  return out.text
}
