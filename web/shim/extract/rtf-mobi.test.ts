import { describe, expect, it } from "vitest"
import { extractMobi, palmDocDecompress } from "./mobi"
import { extractRtf } from "./rtf"

const RP = "/projects/w/raw/sources/letter.rtf"
const rtf = (s: string) => new TextEncoder().encode(s)

describe("RTF (control-word stripping)", () => {
  it("keeps paragraph text, drops font / colour / style tables, info, pictures and field codes", () => {
    const src =
      "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Helvetica;}}{\\colortbl;\\red255\\green0\\blue0;}" +
      "{\\stylesheet{\\s0 Normal;}}{\\info{\\title Secret}{\\author A}}{\\*\\generator Writer;}\n" +
      "\\pard\\f0\\fs24 Hello {\\b bold} world.\\par\n" +
      "Line one\\line line two\\tab end\\par\n" +
      "{\\pict\\pngblip 89504e47}\\par\n" +
      "{\\field{\\*\\fldinst HYPERLINK \"https://e.x\"}{\\fldrslt link text}}\\par}"
    expect(extractRtf(rtf(src), RP)).toBe("Hello bold world.\n\nLine one\nline two\tend\n\nlink text")
  })

  it("decodes \\'hh in the document code page, \\uN with its fallback, escapes and symbols", () => {
    const src = "{\\rtf1\\ansi\\ansicpg1252 caf\\'e9 \\u8364? \\uc2\\u20320\\'c4\\'e3 \\{x\\} back\\\\slash\\~nb\\emdash\\bullet\\par}"
    expect(extractRtf(rtf(src), RP)).toBe("café € 你 {x} back\\slash nb—•")
  })

  it("reads multi-byte code pages (Shift-JIS)", () => {
    expect(extractRtf(rtf("{\\rtf1\\ansi\\ansicpg932 \\'93\\'fa\\'96\\'7b\\par}"), RP)).toBe("日本")
  })

  it("rejects non-RTF data and documents without text", () => {
    expect(() => extractRtf(rtf("hello"), RP)).toThrow()
    try {
      extractRtf(rtf("hello"), RP)
    } catch (e) {
      expect(e).toBe(`Failed to parse RTF '${RP}': the file does not start with {\\rtf`)
    }
    try {
      extractRtf(rtf("{\\rtf1{\\fonttbl{\\f0 Arial;}}\\par}"), RP)
      expect.unreachable()
    } catch (e) {
      expect(e).toBe("no compatibility parser is available for .rtf")
    }
  })
})

// ── MOBI ────────────────────────────────────────────────────────────────

interface MobiOpts {
  dbName?: string
  fullName?: string
  exth?: [number, string][]
  locale?: number
  encoding?: number
  compression?: number
  encryption?: number
  records: Uint8Array[]
  textLength?: number
  extraFlags?: number
}

function mobiOf(o: MobiOpts): Uint8Array {
  const enc = new TextEncoder()
  const fullName = enc.encode(o.fullName ?? "")
  const exthRecords = (o.exth ?? []).map(([type, value]) => {
    const data = enc.encode(value)
    const r = new Uint8Array(8 + data.length)
    const dv = new DataView(r.buffer)
    dv.setUint32(0, type)
    dv.setUint32(4, 8 + data.length)
    r.set(data, 8)
    return r
  })
  const exthLen = 12 + exthRecords.reduce((n, r) => n + r.length, 0)
  const mobiHeaderLen = 232
  const rec0 = new Uint8Array(16 + mobiHeaderLen + exthLen + fullName.length + 4)
  const dv = new DataView(rec0.buffer)
  dv.setUint16(0, o.compression ?? 1)
  dv.setUint32(4, o.textLength ?? o.records.reduce((n, r) => n + r.length, 0))
  dv.setUint16(8, o.records.length)
  dv.setUint16(10, 4096)
  dv.setUint16(12, o.encryption ?? 0)
  rec0.set(enc.encode("MOBI"), 16)
  dv.setUint32(20, mobiHeaderLen)
  dv.setUint32(24, 2)
  dv.setUint32(28, o.encoding ?? 65001)
  dv.setUint32(84, 16 + mobiHeaderLen + exthLen)
  dv.setUint32(88, fullName.length)
  dv.setUint32(92, o.locale ?? 9)
  dv.setUint32(128, exthRecords.length ? 0x40 : 0)
  dv.setUint16(242, o.extraFlags ?? 0)
  let p = 16 + mobiHeaderLen
  rec0.set(enc.encode("EXTH"), p)
  dv.setUint32(p + 4, exthLen)
  dv.setUint32(p + 8, exthRecords.length)
  p += 12
  for (const r of exthRecords) {
    rec0.set(r, p)
    p += r.length
  }
  rec0.set(fullName, p)

  const records = [rec0, ...o.records]
  const headerLen = 78 + records.length * 8 + 2
  const total = headerLen + records.reduce((n, r) => n + r.length, 0)
  const out = new Uint8Array(total)
  const odv = new DataView(out.buffer)
  out.set(enc.encode((o.dbName ?? "Palm_Name").slice(0, 31)), 0)
  out.set(enc.encode("BOOKMOBI"), 60)
  odv.setUint16(76, records.length)
  let off = headerLen
  records.forEach((r, i) => {
    odv.setUint32(78 + i * 8, off)
    out.set(r, off)
    off += r.length
  })
  return out
}

const MP = "/projects/w/raw/sources/Novel.mobi"

describe("MOBI (ebook.rs extract_mobi)", () => {
  it("PalmDOC decompression: literals, back references, space + char", () => {
    expect(new TextDecoder().decode(palmDocDecompress(new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0xc8, 0x80, 0x31, 0x02, 0x21, 0x21])))).toBe("Hello Hello!!")
  })

  it("writes the header (title, author, language name, publisher) and the HTML body as text", async () => {
    const body = new TextEncoder().encode("<html><body><h1>Chapter One</h1><p>It was <i>late</i>.</p><mbp:pagebreak/><p>Next</p></body></html>")
    const bytes = mobiOf({ fullName: "The Novel", exth: [[100, "Jane Doe"], [101, "Pub House"]], records: [body.subarray(0, 40), body.subarray(40)] })
    expect(await extractMobi(bytes, MP)).toBe(
      "# The Novel\n\n## Book metadata\n\n- Format: MOBI\n- Author: Jane Doe\n- Language: English\n- Publisher: Pub House\n\n## Contents\n\n# Chapter One\n\nIt was *late*.\n\nNext",
    )
  })

  it("decompresses PalmDOC records and strips trailing entries; title falls back to the file stem", async () => {
    const rec = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0xc8, 0x80, 0x31, /* multibyte */ 0x00, /* TBS entry */ 0xaa, 0x82])
    const bytes = mobiOf({ compression: 2, records: [rec], textLength: 11, extraFlags: 0b11, locale: 0x07 })
    expect(await extractMobi(bytes, MP)).toBe("# Novel\n\n## Book metadata\n\n- Format: MOBI\n- Language: German\n\n## Contents\n\nHello Hello")
  })

  it("decodes CP1252 text", async () => {
    const bytes = mobiOf({ fullName: "T", encoding: 1252, records: [new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80])] })
    expect((await extractMobi(bytes, MP)).endsWith("\n\ncafé €")).toBe(true)
  })

  it("rejects DRM, oversized text, HUFF/CDIC, empty text and non-MOBI data with the Rust messages", async () => {
    const text = [new TextEncoder().encode("x")]
    await expect(extractMobi(mobiOf({ records: text, encryption: 2 }), MP)).rejects.toBe("Encrypted/DRM-protected MOBI files are not supported")
    await expect(extractMobi(mobiOf({ records: text, textLength: 33 * 1024 * 1024 }), MP)).rejects.toBe("MOBI declares more than 32 MB of text")
    await expect(extractMobi(mobiOf({ records: text, compression: 17480 }), MP)).rejects.toMatch(`Failed to parse MOBI '${MP}': `)
    await expect(extractMobi(mobiOf({ records: [new TextEncoder().encode("   ")] }), MP)).rejects.toBe("MOBI contains no extractable text")
    await expect(extractMobi(new Uint8Array(50), MP)).rejects.toMatch(`Failed to parse MOBI '${MP}': `)
  })
})

describe("dispatcher", () => {
  it("routes .rtf and .mobi, and has a reader for every Office format", async () => {
    const { extractDocumentText, isLegacyFormat, OFFICE_EXTS } = await import("./index")
    expect(await extractDocumentText(rtf("{\\rtf1 Hi\\par}"), RP)).toBe("Hi")
    expect((await extractDocumentText(mobiOf({ fullName: "B", records: [new TextEncoder().encode("Body")] }), MP)).endsWith("\n\nBody")).toBe(true)
    for (const ext of OFFICE_EXTS) expect(isLegacyFormat(`/x/a.${ext}`)).toBe(false)
  })

  it("reads the Office 97-2003 formats and .xlsb through the dispatcher", async () => {
    const { extractDocumentText } = await import("./index")
    const { readFileSync } = await import("node:fs")
    const legacy = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/legacy/${name}`, import.meta.url)))
    expect(await extractDocumentText(legacy("sample.doc"), "/x/a.doc")).toContain("สวัสดี wiki-end")
    expect(await extractDocumentText(legacy("sample.xls"), "/x/a.xls")).toContain("| Apple | 42 | 2026-12-16 | true |")
    expect(await extractDocumentText(legacy("sample.xlsb"), "/x/a.xlsb")).toContain("| Apple | 42 | 2026-12-16 | true |")
    const slides = await extractDocumentText(legacy("sample.ppt"), "/x/a.ppt")
    expect(slides).toContain("**Legacy slides test**")
    for (const ext of ["pps", "pot"]) expect(await extractDocumentText(legacy("sample.ppt"), `/x/a.${ext}`)).toBe(slides)
  })

  it("reads a '.doc' that is really an RTF file (Word and WordPad save those)", async () => {
    const { extractDocumentText } = await import("./index")
    expect(await extractDocumentText(rtf("{\\rtf1 Saved as doc\\par}"), "/x/old.doc")).toBe("Saved as doc")
  })

  it("refuses an encrypted OOXML file (an OLE container) with the AnyDoc message", async () => {
    const { extractDocumentText } = await import("./index")
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])
    await expect(extractDocumentText(ole, "/x/secret.docx")).rejects.toBe("Encrypted or password-protected documents are not supported")
  })
})
