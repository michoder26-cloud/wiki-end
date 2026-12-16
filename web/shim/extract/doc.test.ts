// Word 97-2003 (.doc): the piece table rebuilt into Markdown like the DOCX reader.
// sample.doc and sample.docx were saved by Word 2016 from one document (see fixtures/legacy/README.md),
// so the DOCX reader on sample.docx is the oracle for this reader on sample.doc.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { openCompoundFile } from "./cfb"
import { extractDoc } from "./doc"
import { extractDocx } from "./docx"

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/legacy/${name}`, import.meta.url)))
const P = "/projects/w/raw/sources/sample.doc"

const ORACLE =
  "Legacy Word test\n\n" +
  "Second paragraph with numbers 42 and 3.5\n\n" +
  "สวัสดี wiki-end\n\n" +
  "| Name | Qty |\n| --- | --- |\n| Apple | 3 |\n\n"

const ENCRYPTED = "Encrypted or password-protected documents are not supported"

// ── patching helpers: edit bytes of a stream inside the real compound file ──

interface StreamPatch {
  length: number
  u8(at: number): number
  u16(at: number): number
  u32(at: number): number
  set8(at: number, v: number): void
  set16(at: number, v: number): void
  set32(at: number, v: number): void
  setBytes(at: number, data: Uint8Array): void
}

/** A regular-sector stream (size ≥ the 4096-byte mini cut-off) mapped byte by byte onto the file copy. */
function streamPatch(file: Uint8Array, name: string): StreamPatch {
  const cf = openCompoundFile(file)
  const length = cf.size(name)
  if (length < 4096) throw new Error(`${name} lives in the mini stream; this helper maps regular sectors only`)
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const sectorSize = 1 << view.getUint16(0x1e, true)
  const perFat = sectorSize / 4
  const next = (s: number) => {
    const fatSector = view.getUint32(0x4c + 4 * Math.floor(s / perFat), true)
    return view.getUint32((fatSector + 1) * sectorSize + 4 * (s % perFat), true)
  }
  const sectors: number[] = []
  for (let s = cf.startSector(name); s !== 0xfffffffe && sectors.length < 100000; s = next(s)) sectors.push(s)
  const at = (off: number) => {
    if (off < 0 || off >= length) throw new Error(`offset ${off} is outside ${name}`)
    return (sectors[Math.floor(off / sectorSize)] + 1) * sectorSize + (off % sectorSize)
  }
  const get = (off: number, n: number) => {
    let v = 0
    for (let i = n - 1; i >= 0; i--) v = v * 256 + file[at(off + i)]
    return v
  }
  const put = (off: number, n: number, v: number) => {
    for (let i = 0; i < n; i++) file[at(off + i)] = Math.floor(v / 256 ** i) & 0xff
  }
  return {
    length,
    u8: (o) => get(o, 1),
    u16: (o) => get(o, 2),
    u32: (o) => get(o, 4),
    set8: (o, v) => put(o, 1, v),
    set16: (o, v) => put(o, 2, v),
    set32: (o, v) => put(o, 4, v >>> 0),
    setBytes: (o, data) => data.forEach((b, i) => put(o + i, 1, b)),
  }
}

/** Where the FIB keeps the fields the tests patch (offsets inside WordDocument). */
function fibOf(word: StreamPatch) {
  const csw = word.u16(32)
  const lw = 34 + csw * 2 + 2
  const cslw = word.u16(34 + csw * 2)
  const rg = lw + cslw * 4 + 2
  return {
    flags: 0x0a,
    ccpText: lw + 12,
    fcClx: rg + 66 * 4,
    lcbClx: rg + 67 * 4,
    fcPlcfBtePapx: rg + 26 * 4,
    lcbPlcfBtePapx: rg + 27 * 4,
    fcSttbfFfn: rg + 30 * 4,
  }
}

interface Doc {
  word: StreamPatch
  table: StreamPatch
  fib: ReturnType<typeof fibOf>
  clxAt: number
}

/** A copy of sample.doc with `edit` applied to its WordDocument and table streams. */
function patchedDoc(edit: (d: Doc) => void): Uint8Array {
  const file = fixture("sample.doc").slice()
  const word = streamPatch(file, "WordDocument")
  const fib = fibOf(word)
  const table = streamPatch(file, word.u16(fib.flags) & 0x0200 ? "1Table" : "0Table")
  edit({ word, table, fib, clxAt: word.u32(fib.fcClx) })
  return file
}

interface Piece {
  chars: number
  /** Byte offset of the text in WordDocument. */
  at: number
  compressed: boolean
}

function clxBytes(pieces: Piece[], prc: number[] = []): Uint8Array {
  const n = pieces.length
  const lcb = 4 * (n + 1) + 8 * n
  const out = new Uint8Array(prc.length + 5 + lcb)
  const view = new DataView(out.buffer)
  out.set(prc, 0)
  let o = prc.length
  out[o] = 0x02
  view.setUint32(o + 1, lcb, true)
  o += 5
  let cp = 0
  view.setUint32(o, 0, true)
  pieces.forEach((p, i) => {
    cp += p.chars
    view.setUint32(o + 4 * (i + 1), cp, true)
  })
  const pcds = o + 4 * (n + 1)
  pieces.forEach((p, i) => {
    const fc = p.compressed ? ((p.at * 2) | 0x40000000) >>> 0 : p.at
    view.setUint32(pcds + 8 * i + 2, fc, true)
  })
  return out
}

/** Free room in the fixture: WordDocument is zero from 2236 to 2560; the font table (SttbfFfn) is not read. */
const FREE_TEXT_AT = 0x900
const FREE_TEXT_END = 2560

const utf16 = (s: string) => {
  const out = new Uint8Array(s.length * 2)
  for (let i = 0; i < s.length; i++) {
    out[2 * i] = s.charCodeAt(i) & 0xff
    out[2 * i + 1] = s.charCodeAt(i) >> 8
  }
  return out
}
const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))

/** sample.doc whose main text is replaced by `text`, written as one piece. */
function docWithText(text: string, compressed = false): Uint8Array {
  const bytes = compressed ? latin(text) : utf16(text)
  if (FREE_TEXT_AT + bytes.length > FREE_TEXT_END) throw new Error("test text too long for the free room")
  return patchedDoc(({ word, table, fib }) => {
    word.setBytes(FREE_TEXT_AT, bytes)
    writeClx(word, table, fib, clxBytes([{ chars: text.length, at: FREE_TEXT_AT, compressed }]))
    word.set32(fib.ccpText, text.length)
  })
}

function writeClx(word: StreamPatch, table: StreamPatch, fib: Doc["fib"], clx: Uint8Array) {
  const at = word.u32(fib.fcSttbfFfn)
  table.setBytes(at, clx)
  word.set32(fib.fcClx, at)
  word.set32(fib.lcbClx, clx.length)
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error("expected the reader to throw")
}

// ── tests ──

describe("extractDoc: text of a real Word 97-2003 file", () => {
  it("gives exactly what the DOCX reader gives for the same document saved as .docx", async () => {
    const fromDocx = await extractDocx(fixture("sample.docx"), "sample.docx")
    expect(fromDocx).toBe(ORACLE)
    expect(await extractDoc(fixture("sample.doc"), P)).toBe(fromDocx)
  })

  it("reads the Thai paragraph (a UTF-16 piece) and the 2x2 table as a GFM table", async () => {
    const md = await extractDoc(fixture("sample.doc"), P)
    expect(md).toContain("\n\nสวัสดี wiki-end\n\n")
    expect(md).toContain("| Name | Qty |\n| --- | --- |\n| Apple | 3 |\n")
    expect(md.startsWith("Legacy Word test\n\nSecond paragraph with numbers 42 and 3.5\n\n")).toBe(true)
  })

  it("renders a paragraph in a built-in heading style as a Markdown heading", async () => {
    const bytes = patchedDoc(({ word, table, fib }) => {
      // Paragraph 1 starts at FC 0x800; set its style (istd) to 1 = "heading 1".
      const plc = word.u32(fib.fcPlcfBtePapx)
      const n = (word.u32(fib.lcbPlcfBtePapx) - 4) / 8
      const pn = table.u32(plc + 4 * (n + 1)) & 0x3fffff
      const page = pn * 512
      const crun = word.u8(page + 511)
      let i = 0
      while (i < crun && !(word.u32(page + 4 * i) <= 0x800 && 0x800 < word.u32(page + 4 * (i + 1)))) i++
      // Paragraphs with equal properties share one PAPX, so give paragraph 1 its own:
      // written into free room of the page (after the BX array), cb = 0 form: 0, 1 word, istd.
      const free = 4 * (crun + 1) + 13 * crun + 8
      const papxAt = free + (free % 2)
      for (let k = 0; k < 4; k++) expect(word.u8(page + papxAt + k)).toBe(0)
      word.setBytes(page + papxAt, Uint8Array.from([0x00, 0x01, 0x01, 0x00]))
      word.set8(page + 4 * (crun + 1) + 13 * i, papxAt / 2)
    })
    expect(await extractDoc(bytes, P)).toBe("# " + ORACLE)
  })
})

describe("extractDoc: pieces and control characters", () => {
  it("keeps an empty table cell, using the row-end flag of the paragraph properties", async () => {
    const bytes = patchedDoc(({ word }) => {
      // Turn the "3" after "Apple<cell>" into a picture anchor (0x01), which is dropped: the cell is empty.
      const needle = utf16("Apple\x073")
      let at = -1
      for (let i = 0; i + needle.length <= word.length && at < 0; i++) {
        if (needle.every((b, k) => word.u8(i + k) === b)) at = i
      }
      expect(at).toBeGreaterThan(0)
      word.set16(at + needle.length - 2, 0x01)
    })
    expect(await extractDoc(bytes, P)).toBe(ORACLE.replace("| Apple | 3 |", "| Apple |  |"))
  })

  it("decodes 8-bit (compressed) pieces as Windows-1252", async () => {
    expect(await extractDoc(docWithText("Caf\xe9 costs \x80 5\r", true), P)).toBe("Café costs € 5\n\n")
  })

  it("joins several pieces in CP order, 8-bit and UTF-16 mixed", async () => {
    const bytes = patchedDoc(({ word, table, fib, clxAt }) => {
      const intro = latin("Intro\r")
      word.setBytes(FREE_TEXT_AT, intro)
      // The original single piece: CP 0..94 at its own FC.
      const origChars = table.u32(clxAt + 9)
      const origFc = table.u32(clxAt + 15)
      const clx = clxBytes([
        { chars: intro.length, at: FREE_TEXT_AT, compressed: true },
        { chars: origChars, at: origFc, compressed: false },
      ])
      writeClx(word, table, fib, clx)
      word.set32(fib.ccpText, intro.length + word.u32(fib.ccpText))
    })
    expect(await extractDoc(bytes, P)).toBe("Intro\n\n" + ORACLE)
  })

  it("skips Prc entries (property modifiers) in front of the piece table", async () => {
    const bytes = patchedDoc(({ word, table, fib, clxAt }) => {
      const pcdt = new Uint8Array(21)
      for (let i = 0; i < 21; i++) pcdt[i] = table.u8(clxAt + i)
      const prc = [0x01, 0x03, 0x00, 0x35, 0x08, 0x01, 0x01, 0x01, 0x00, 0x00]
      const clx = new Uint8Array(prc.length + pcdt.length)
      clx.set(prc)
      clx.set(pcdt, prc.length)
      writeClx(word, table, fib, clx)
    })
    expect(await extractDoc(bytes, P)).toBe(ORACLE)
  })

  it("keeps field results and drops field codes, nested fields too", async () => {
    const text =
      'See \x13 HYPERLINK "https://example.com" \x14the site\x15 and \x13 = \x13 PAGE \x14 2\x15 + 2 \x144\x15.\r' +
      "\x13 TOC \\o \x15Gone field.\r"
    expect(await extractDoc(docWithText(text), P)).toBe("See the site and 4.\n\nGone field.\n\n")
  })

  it("turns line breaks, page breaks and special hyphens into text, and drops picture anchors", async () => {
    const text = "One\x0btwo\x0cThree\x1efour\x1fsix\x01\x08 end\r"
    expect(await extractDoc(docWithText(text), P)).toBe("One\ntwo\n\nThree-foursix end\n\n")
  })

  it("returns the desktop placeholder when the main text has nothing to read", async () => {
    const empty = "[Document: no extractable text found in .doc file]"
    expect(await extractDoc(docWithText("\r \r\x01\r"), P)).toBe(empty)
    expect(await extractDoc(docWithText("\x13 PAGE \x15\r"), P)).toBe(empty)
  })
})

describe("extractDoc: damaged or hostile files", () => {
  it("refuses encrypted documents with the desktop message", async () => {
    const bytes = patchedDoc(({ word, fib }) => word.set16(fib.flags, word.u16(fib.flags) | 0x0100))
    expect(await rejection(extractDoc(bytes, P))).toBe(ENCRYPTED)
  })

  it("refuses obfuscated (XOR) documents with the same message", async () => {
    const bytes = patchedDoc(({ word, fib }) => word.set16(fib.flags, word.u16(fib.flags) | 0x8000))
    expect(await rejection(extractDoc(bytes, P))).toBe(ENCRYPTED)
  })

  it("refuses a WordDocument stream without the Word signature", async () => {
    const bytes = patchedDoc(({ word }) => word.set16(0, 0x1234))
    await expect(extractDoc(bytes, P)).rejects.toMatch(/not a Word 97-2003 document/)
  })

  it("refuses Word 6.0/95 files (older FIB) with a clear message", async () => {
    const bytes = patchedDoc(({ word }) => word.set16(2, 0x0065))
    await expect(extractDoc(bytes, P)).rejects.toMatch(/Word 6\.0\/95 documents are not supported/)
  })

  it("refuses pieces that reuse bytes to claim more text than the stream holds", async () => {
    const bytes = patchedDoc(({ word, table, fib }) => {
      const all = { chars: word.length, at: 0, compressed: true }
      writeClx(word, table, fib, clxBytes([all, all]))
      word.set32(fib.ccpText, 2 * word.length)
    })
    await expect(extractDoc(bytes, P)).rejects.toMatch(/damaged \(the text is longer than the WordDocument stream\)/)
  })

  it("refuses an Office file that has no WordDocument stream", async () => {
    await expect(extractDoc(fixture("sample.xls"), P)).rejects.toMatch(/WordDocument/)
  })

  it("refuses a CLX that lies outside the table stream", async () => {
    const pastEnd = patchedDoc(({ word, table, fib }) => word.set32(fib.fcClx, table.length - 5))
    await expect(extractDoc(pastEnd, P)).rejects.toMatch(/damaged \(the piece table is outside the table stream\)/)
    const huge = patchedDoc(({ word, fib }) => word.set32(fib.lcbClx, 0x7fffffff))
    await expect(extractDoc(huge, P)).rejects.toMatch(/damaged \(the piece table is outside the table stream\)/)
  })

  it("refuses a CLX without a piece table", async () => {
    const bytes = patchedDoc(({ table, clxAt }) => table.set8(clxAt, 0x05))
    await expect(extractDoc(bytes, P)).rejects.toMatch(/damaged \(no piece table\)/)
  })

  it("refuses a Prc whose size runs past the CLX", async () => {
    const bytes = patchedDoc(({ table, clxAt }) => {
      table.set8(clxAt, 0x01)
      table.set16(clxAt + 1, 0x7fff)
    })
    await expect(extractDoc(bytes, P)).rejects.toMatch(/damaged \(a property modifier runs past the piece table\)/)
  })

  it("refuses a piece table whose size does not fit whole pieces or the CLX", async () => {
    const uneven = patchedDoc(({ table, clxAt }) => table.set32(clxAt + 1, 17))
    await expect(extractDoc(uneven, P)).rejects.toMatch(/damaged \(the piece table size does not fit whole pieces\)/)
    const tooBig = patchedDoc(({ table, clxAt }) => table.set32(clxAt + 1, 0x7ffffff0))
    await expect(extractDoc(tooBig, P)).rejects.toMatch(/damaged \(the piece table is larger than the CLX\)/)
  })

  it("refuses a piece that points outside the WordDocument stream", async () => {
    const wide = patchedDoc(({ table, clxAt }) => table.set32(clxAt + 15, 0x3fff0000))
    await expect(extractDoc(wide, P)).rejects.toMatch(/damaged \(a piece points outside the text\)/)
    const narrow = patchedDoc(({ table, clxAt }) => table.set32(clxAt + 15, 0x40000000 | 0x3fff0000))
    await expect(extractDoc(narrow, P)).rejects.toMatch(/damaged \(a piece points outside the text\)/)
  })

  it("refuses piece positions (CPs) that go backwards", async () => {
    const bytes = patchedDoc(({ table, clxAt }) => table.set32(clxAt + 5, 200))
    await expect(extractDoc(bytes, P)).rejects.toMatch(/damaged \(the piece positions go backwards\)/)
  })

  it("refuses a text length (ccpText) far larger than the piece table, without allocating it", async () => {
    const huge = patchedDoc(({ word, fib }) => word.set32(fib.ccpText, 0x7fffffff))
    await expect(extractDoc(huge, P)).rejects.toMatch(/damaged \(the text is longer than the piece table\)/)
    const negative = patchedDoc(({ word, fib }) => word.set32(fib.ccpText, 0xffffffff))
    await expect(extractDoc(negative, P)).rejects.toMatch(/damaged \(the text length is negative\)/)
  })

  it("still reads the text when the paragraph property table is damaged", async () => {
    // A size that fits whole entries ((lcb - 4) % 8 === 0) but runs far past the table stream.
    const plcOut = patchedDoc(({ word, fib }) => word.set32(fib.lcbPlcfBtePapx, 0x7ffffff4))
    const pageOut = patchedDoc(({ word, table, fib }) => {
      const plc = word.u32(fib.fcPlcfBtePapx)
      table.set32(plc + 8, 0x3fffff) // the page number of the only FKP, far past the stream
    })
    // Without them the table comes from the cell marks alone, which is enough for this one.
    for (const bytes of [plcOut, pageOut]) expect(await extractDoc(bytes, P)).toBe(ORACLE)
  })
})
