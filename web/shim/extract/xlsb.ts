/**
 * Excel binary workbooks (.xlsb, BIFF12) → the same Markdown as the XLSX
 * reader in sheet.ts (calamine-style cells, `sheetsToMarkdown`).
 *
 * An .xlsb is a zip laid out like an .xlsx, but its parts are runs of BIFF12
 * records instead of XML: a record type (1-2 bytes, 7 bits each) and a size
 * (1-4 bytes, 7 bits each), then the data. Only the relationship parts are XML.
 *
 * Files come from users: every record and string is checked against its part,
 * and the cell budget and used-range cap of the XLS reader apply (the zip
 * layer already caps how many bytes the parts may inflate to).
 */
import { openCompoundFile } from "./cfb"
import { builtinFormat, detectCustomFormat, sheetsToMarkdown, type Cell, type Sheet } from "./sheet"
import { attr, findAll, parseXml } from "./xml"
import { decodeChars, ENCRYPTED, errorCell, numberCell, rkNumber, WorkbookCells, type LegacySheetLimits, type NumFormat } from "./xls"
import { errorText, openZip, resolveZipPath } from "./zip"

const damaged = (why: string) => `The Excel file is damaged (${why}).`

// Record types ([MS-XLSB] 2.3)
const BRT_ROW_HDR = 0
const BRT_CELL_BLANK = 1
const BRT_CELL_RK = 2
const BRT_CELL_ERROR = 3
const BRT_CELL_BOOL = 4
const BRT_CELL_REAL = 5
const BRT_CELL_ST = 6
const BRT_CELL_ISST = 7
const BRT_FMLA_STRING = 8
const BRT_FMLA_NUM = 9
const BRT_FMLA_BOOL = 10
const BRT_FMLA_ERROR = 11
const BRT_SST_ITEM = 19
const BRT_FMT = 44
const BRT_XF = 47
const BRT_BEGIN_SHEET_DATA = 145
const BRT_END_SHEET_DATA = 146
const BRT_WB_PROP = 153
const BRT_BUNDLE_SH = 156
const BRT_BEGIN_SST = 159
const BRT_BEGIN_CELL_XFS = 617
const BRT_END_CELL_XFS = 618

const CELL_NAMES: Record<number, string> = {
  [BRT_CELL_BLANK]: "BrtCellBlank",
  [BRT_CELL_RK]: "BrtCellRk",
  [BRT_CELL_ERROR]: "BrtCellError",
  [BRT_CELL_BOOL]: "BrtCellBool",
  [BRT_CELL_REAL]: "BrtCellReal",
  [BRT_CELL_ST]: "BrtCellSt",
  [BRT_CELL_ISST]: "BrtCellIsst",
  [BRT_FMLA_STRING]: "BrtFmlaString",
  [BRT_FMLA_NUM]: "BrtFmlaNum",
  [BRT_FMLA_BOOL]: "BrtFmlaBool",
  [BRT_FMLA_ERROR]: "BrtFmlaError",
}

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8)
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
const f64 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset + at, 8).getFloat64(0, true)

function need(d: Uint8Array, n: number, what: string): void {
  if (d.length < n) throw damaged(`a ${what} record is too short`)
}

/** Calls `fn` for each record of a part, in order; a header or size that does not fit throws before `fn` sees it. */
function eachRecord(b: Uint8Array, part: string, fn: (id: number, data: Uint8Array) => void): void {
  const len = b.length
  const badHeader = () => damaged(`a record header in ${part} is damaged`)
  let p = 0
  while (p < len) {
    let id = b[p++]
    if (id & 0x80) {
      if (p >= len) throw badHeader()
      const hi = b[p++]
      if (hi & 0x80) throw badHeader()
      id = (id & 0x7f) | (hi << 7)
    }
    let size = 0
    for (let i = 0; ; i++) {
      if (i === 4 || p >= len) throw badHeader()
      const x = b[p++]
      size |= (x & 0x7f) << (7 * i)
      if (!(x & 0x80)) break
    }
    if (size > len - p) throw damaged(`record ${id} runs past the end of ${part}`)
    fn(id, b.subarray(p, p + size))
    p += size
  }
}

/** XLWideString (4-byte count, UTF-16LE). Returns the text and the offset after it. */
function wideString(d: Uint8Array, at: number, what: string): [string, number] {
  need(d, at + 4, what)
  const cch = u32(d, at)
  if (cch > (d.length - at - 4) / 2) throw damaged("a string runs past the end of its record")
  const end = at + 4 + cch * 2
  return [decodeChars(d.subarray(at + 4, end), true), end]
}

/** XLNullableWideString: 0xFFFFFFFF means none. */
function nullableWideString(d: Uint8Array, at: number, what: string): [string | null, number] {
  need(d, at + 4, what)
  if (u32(d, at) === 0xffffffff) return [null, at + 4]
  return wideString(d, at, what)
}

function isCompoundFile(b: Uint8Array): boolean {
  return b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1
}

/** The sheets of an .xlsb workbook. */
export async function readXlsb(bytes: Uint8Array, limits: LegacySheetLimits = {}): Promise<Sheet[]> {
  if (isCompoundFile(bytes)) {
    // A password-protected .xlsb is an OLE file holding the encrypted zip.
    let encrypted = false
    try {
      const cfb = openCompoundFile(bytes)
      encrypted = cfb.has("EncryptedPackage") || cfb.has("EncryptionInfo")
    } catch {
      // not a readable OLE file either: fall through to the generic message
    }
    if (encrypted) throw ENCRYPTED
    throw "This is an Office 97-2003 file, not an Excel binary workbook (.xlsb)"
  }
  const zip = await openZip(bytes)

  // ── workbook: sheet names, relationship ids, the 1904 flag ──
  const wbBin = await zip.readBytes("xl/workbook.bin")
  if (wbBin === null) throw "Cannot find workbook.bin"
  let is1904 = false
  const bundles: { name: string; rid: string | null }[] = []
  eachRecord(wbBin, "xl/workbook.bin", (id, d) => {
    if (id === BRT_WB_PROP) {
      need(d, 4, "BrtWbProp")
      is1904 = (d[0] & 1) === 1
    } else if (id === BRT_BUNDLE_SH) {
      const [rid, at] = nullableWideString(d, 8, "BrtBundleSh")
      const [name] = wideString(d, at, "BrtBundleSh")
      bundles.push({ name, rid })
    }
  })

  const rels = new Map<string, string>()
  const relsXml = await zip.readText("xl/_rels/workbook.bin.rels")
  if (relsXml !== null) {
    for (const r of findAll(parseXml(relsXml), "Relationship")) {
      const id = attr(r, "Id")
      const target = attr(r, "Target")
      if (id && target) rels.set(id, resolveZipPath("xl/workbook.bin", target))
    }
  }

  // ── shared strings ──
  const shared: string[] = []
  const sstBin = await zip.readBytes("xl/sharedStrings.bin")
  if (sstBin !== null) {
    eachRecord(sstBin, "xl/sharedStrings.bin", (id, d) => {
      if (id === BRT_BEGIN_SST) {
        need(d, 8, "BrtBeginSst")
        const count = u32(d, 4)
        // Every BrtSSTItem takes at least 7 bytes: a bigger count is a lie.
        if (count * 7 > sstBin.length) throw damaged(`the shared string table lists ${count} strings but has only ${sstBin.length} bytes`)
      } else if (id === BRT_SST_ITEM) {
        need(d, 1, "BrtSSTItem")
        shared.push(wideString(d, 1, "BrtSSTItem")[0]) // rich-text runs and phonetics after it are not text
      }
    })
  }

  // ── styles: cell XF → number format kind ──
  const xfFormats: NumFormat[] = []
  const stylesBin = await zip.readBytes("xl/styles.bin")
  if (stylesBin !== null) {
    const custom = new Map<number, string>()
    const xfIds: number[] = []
    let inCellXfs = false
    eachRecord(stylesBin, "xl/styles.bin", (id, d) => {
      if (id === BRT_FMT) {
        need(d, 2, "BrtFmt")
        custom.set(u16(d, 0), wideString(d, 2, "BrtFmt")[0])
      } else if (id === BRT_BEGIN_CELL_XFS) inCellXfs = true
      else if (id === BRT_END_CELL_XFS) inCellXfs = false
      else if (id === BRT_XF && inCellXfs) {
        need(d, 4, "BrtXF")
        xfIds.push(u16(d, 2))
      }
    })
    for (const fmt of xfIds) {
      const code = custom.get(fmt)
      xfFormats.push(code !== undefined ? detectCustomFormat(code) : builtinFormat(fmt))
    }
  }
  const num = (value: number, style: number) => numberCell(value, xfFormats[style] ?? "other", is1904)

  // ── sheets ──
  const out = new WorkbookCells(limits)
  for (let i = 0; i < bundles.length; i++) {
    const { name, rid } = bundles[i]
    out.addSheet(name)
    const target = (rid && rels.get(rid)) || `xl/worksheets/sheet${i + 1}.bin`
    const bin = await zip.readBytes(target)
    if (bin === null) continue
    let row = 0
    let inData = false
    eachRecord(bin, target, (id, d) => {
      if (id === BRT_BEGIN_SHEET_DATA) inData = true
      else if (id === BRT_END_SHEET_DATA) inData = false
      else if (!inData) return
      else if (id === BRT_ROW_HDR) {
        need(d, 4, "BrtRowHdr")
        row = u32(d, 0)
      } else if (id >= BRT_CELL_BLANK && id <= BRT_FMLA_ERROR) {
        const what = CELL_NAMES[id]
        need(d, 8, what) // Cell: column, then the style index in the low 24 bits
        const col = u32(d, 0)
        const style = u32(d, 4) & 0xffffff
        out.put(row, col, cellOf(id, d, style, what, shared, num))
      }
    })
  }
  return out.sheets
}

function cellOf(id: number, d: Uint8Array, style: number, what: string, shared: string[], num: (value: number, style: number) => Cell): Cell {
  switch (id) {
    case BRT_CELL_RK:
      need(d, 12, what)
      return num(rkNumber(u32(d, 8)), style)
    case BRT_CELL_REAL:
    case BRT_FMLA_NUM:
      need(d, 16, what)
      return num(f64(d, 8), style)
    case BRT_CELL_ERROR:
    case BRT_FMLA_ERROR:
      need(d, 9, what)
      return errorCell(d[8])
    case BRT_CELL_BOOL:
    case BRT_FMLA_BOOL:
      need(d, 9, what)
      return { kind: "bool", value: d[8] !== 0 }
    case BRT_CELL_ST:
    case BRT_FMLA_STRING:
      return { kind: "string", value: wideString(d, 8, what)[0] }
    case BRT_CELL_ISST: {
      need(d, 12, what)
      const s = shared[u32(d, 8)]
      return s === undefined ? { kind: "empty" } : { kind: "string", value: s }
    }
    default:
      return { kind: "empty" } // BrtCellBlank
  }
}

/** .xlsb bytes → Markdown, through the XLSX reader's table writer. */
export async function extractXlsb(bytes: Uint8Array, path: string): Promise<string> {
  let sheets: Sheet[]
  try {
    sheets = await readXlsb(bytes)
  } catch (e) {
    if (e === ENCRYPTED) throw e
    throw `Failed to open spreadsheet '${path}': ${errorText(e)}`
  }
  return sheetsToMarkdown(sheets, path)
}
