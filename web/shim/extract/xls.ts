/**
 * Excel 97-2003 workbooks (.xls, BIFF8) → the same Markdown as the XLSX
 * reader in sheet.ts (calamine-style cells, `sheetsToMarkdown`).
 *
 * The workbook is the "Workbook" stream of an OLE compound file: a run of
 * records (2-byte id, 2-byte length, data). The globals substream comes first
 * (formats, XFs, sheet list, shared strings, 1904 flag), then one substream
 * per sheet at the offset its BOUNDSHEET record gives.
 *
 * Files come from users, so every read is checked against the data length,
 * sheets may not overlap (no N × work from repeated offsets), and the number
 * of sheets, of filled cells and each sheet's used range are capped. Errors are plain
 * strings, like the other extractors.
 */
import { openCompoundFile } from "./cfb"
import { builtinFormat, detectCustomFormat, MAX_RANGE_CELLS, put, sheetsToMarkdown, type Cell, type Sheet } from "./sheet"
import { errorText } from "./zip"

export const ENCRYPTED = "Encrypted or password-protected documents are not supported"

export interface LegacySheetLimits {
  /** Filled cells the whole workbook may have (default MAX_RANGE_CELLS). */
  maxCells?: number
}

export type NumFormat = "datetime" | "duration" | "other"

const damaged = (why: string) => `The Excel file is damaged (${why}).`

/**
 * Sheets one workbook may list. Real workbooks have tens, rarely hundreds; each sheet is
 * checked against every earlier one for overlap, so the count must stay bounded.
 */
export const MAX_SHEETS = 10_000

// ── shared with the XLSB reader ──────────────────────────────────────────

/** BIFF error codes (BErr) → the names sheet.ts gives XLSX errors (calamine `CellErrorType`). */
const ERROR_CODES: Record<number, string> = {
  0x00: "Null",
  0x07: "Div0",
  0x0f: "Value",
  0x17: "Ref",
  0x1d: "Name",
  0x24: "Num",
  0x2a: "NA",
  0x2b: "GettingData",
}

export function errorCell(code: number): Cell {
  return { kind: "error", value: ERROR_CODES[code] ?? `Unknown(0x${code.toString(16)})` }
}

const RK_VIEW = new DataView(new ArrayBuffer(8))

/** RK number: a 30-bit int or the top 30 bits of a double, optionally ÷ 100. */
export function rkNumber(rk: number): number {
  let v: number
  if (rk & 2) v = (rk | 0) >> 2
  else {
    RK_VIEW.setUint32(0, 0, true)
    RK_VIEW.setUint32(4, (rk & 0xfffffffc) >>> 0, true)
    v = RK_VIEW.getFloat64(0, true)
  }
  return rk & 1 ? v / 100 : v
}

/** A number cell: a date / time when its number format says so (as sheet.ts does for XLSX). */
export function numberCell(value: number, format: NumFormat, is1904: boolean): Cell {
  if (!Number.isFinite(value)) return { kind: "empty" }
  return format === "other" ? { kind: "float", value } : { kind: "datetime", value, duration: format === "duration", is1904 }
}

/** UTF-16LE (`wide`) or one-byte Latin-1 ("compressed" BIFF8) characters. */
export function decodeChars(b: Uint8Array, wide: boolean): string {
  const n = wide ? b.length >> 1 : b.length
  let out = ""
  for (let i = 0; i < n; i += 0x2000) {
    const m = Math.min(0x2000, n - i)
    const codes = new Array<number>(m)
    for (let k = 0; k < m; k++) codes[k] = wide ? b[2 * (i + k)] | (b[2 * (i + k) + 1] << 8) : b[i + k]
    out += String.fromCharCode(...codes)
  }
  return out
}

/** Collects the sheets of one workbook, enforcing the cell budget and the used-range cap as cells arrive. */
export class WorkbookCells {
  readonly sheets: Sheet[] = []
  private filled = 0
  private readonly maxCells: number
  private sheet: Sheet | null = null
  private minR = Infinity
  private maxR = -Infinity
  private minC = Infinity
  private maxC = -Infinity

  constructor(limits: LegacySheetLimits) {
    this.maxCells = limits.maxCells ?? MAX_RANGE_CELLS
  }

  addSheet(name: string): void {
    this.sheet = { name, cells: new Map() }
    this.sheets.push(this.sheet)
    this.minR = this.minC = Infinity
    this.maxR = this.maxC = -Infinity
  }

  put(r: number, c: number, cell: Cell): void {
    const sheet = this.sheet
    if (!sheet || cell.kind === "empty") return
    if (++this.filled > this.maxCells) throw `the workbook has more than ${this.maxCells} filled cells`
    if (r < this.minR) this.minR = r
    if (r > this.maxR) this.maxR = r
    if (c < this.minC) this.minC = c
    if (c > this.maxC) this.maxC = c
    const height = this.maxR - this.minR + 1
    const width = this.maxC - this.minC + 1
    // Same cap and words as sheetsToMarkdown, but checked here so a hostile file stops at once.
    if (width * height > MAX_RANGE_CELLS) throw `the used range of sheet '${sheet.name}' is too large (${height} × ${width} cells)`
    put(sheet, r, c, cell)
  }
}

// ── BIFF8 records ────────────────────────────────────────────────────────

const BOF = 0x0809
const EOF = 0x000a
const CONTINUE = 0x003c
const FILEPASS = 0x002f
const DATEMODE = 0x0022
const FORMAT = 0x041e
const XF = 0x00e0
const BOUNDSHEET = 0x0085
const SST = 0x00fc
const FORMULA = 0x0006
const STRING = 0x0207
const NUMBER = 0x0203
const RK = 0x027e
const MULRK = 0x00bd
const LABELSST = 0x00fd
const LABEL = 0x0204
const RSTRING = 0x00d6
const BOOLERR = 0x0205

const OLD_FORMAT = "This Excel file is in an older format; only Excel 97-2003 (BIFF8) workbooks are supported."

interface Rec {
  id: number
  data: Uint8Array
  next: number
}

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8)
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
const f64 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset + at, 8).getFloat64(0, true)

/** The record at byte `p`, or null at the end of the stream. */
function recordAt(s: Uint8Array, p: number): Rec | null {
  if (p + 4 > s.length) return null
  const id = u16(s, p)
  const len = u16(s, p + 2)
  if (p + 4 + len > s.length) throw damaged(`record 0x${id.toString(16).padStart(4, "0")} at byte ${p} runs past the end of the stream`)
  return { id, data: s.subarray(p + 4, p + 4 + len), next: p + 4 + len }
}

function need(d: Uint8Array, n: number, what: string): void {
  if (d.length < n) throw damaged(`a ${what} record is too short`)
}

/** XLUnicodeString (cch, flags, chars) inside one record. `cchBytes` is 1 for ShortXLUnicodeString. */
function xlString(d: Uint8Array, at: number, what: string, cchBytes: 1 | 2 = 2): string {
  need(d, at + cchBytes + 1, what)
  const cch = cchBytes === 2 ? u16(d, at) : d[at]
  const wide = (d[at + cchBytes] & 1) === 1
  const start = at + cchBytes + 1
  const end = start + cch * (wide ? 2 : 1)
  if (end > d.length) throw damaged(`a ${what} string runs past the end of its record`)
  return decodeChars(d.subarray(start, end), wide)
}

/** The data of a record and the CONTINUE records after it, read as one: character runs restart with a flag byte. */
class Segments {
  private i = 0
  private p = 0
  constructor(
    private readonly segs: Uint8Array[],
    private readonly short: string,
  ) {}

  atEnd(): boolean {
    while (this.i < this.segs.length && this.p >= this.segs[this.i].length) {
      this.i++
      this.p = 0
    }
    return this.i >= this.segs.length
  }

  byte(): number {
    if (this.atEnd()) throw damaged(this.short)
    return this.segs[this.i][this.p++]
  }

  u16(): number {
    return this.byte() | (this.byte() << 8)
  }

  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0
  }

  skip(n: number): void {
    while (n > 0) {
      if (this.atEnd()) throw damaged(this.short)
      const take = Math.min(n, this.segs[this.i].length - this.p)
      this.p += take
      n -= take
    }
  }

  chars(cch: number, wide: boolean): string {
    let out = ""
    let left = cch
    while (left > 0) {
      const seg = this.segs[this.i]
      if (!seg || this.p >= seg.length) {
        // The characters go on in the next CONTINUE record, which starts with a new fHighByte flag.
        this.i++
        this.p = 0
        const next = this.segs[this.i]
        if (!next || next.length === 0) throw damaged(this.short)
        wide = (next[this.p++] & 1) === 1
        continue
      }
      const width = wide ? 2 : 1
      const avail = Math.floor((seg.length - this.p) / width)
      if (avail === 0) throw damaged(this.short) // half a UTF-16 unit at a record end
      const take = Math.min(avail, left)
      out += decodeChars(seg.subarray(this.p, this.p + take * width), wide)
      this.p += take * width
      left -= take
    }
    return out
  }
}

/** The data of `rec` plus every CONTINUE record right after it. */
function withContinues(s: Uint8Array, rec: Rec): Uint8Array[] {
  const segs = [rec.data]
  for (let r = recordAt(s, rec.next); r && r.id === CONTINUE; r = recordAt(s, r.next)) segs.push(r.data)
  return segs
}

function readSst(segs: Uint8Array[]): string[] {
  let total = 0
  for (const s of segs) total += s.length
  if (total < 8) throw damaged("the shared string table is too short")
  const r = new Segments(segs, "the shared string table ends in the middle of a string")
  r.u32() // cstTotal
  const count = r.u32()
  // Every string takes at least 3 bytes (cch + flags): a bigger count is a lie, not a reason to loop.
  if (count * 3 > total - 8) throw damaged(`the shared string table lists ${count} strings but has only ${total} bytes`)
  const out: string[] = []
  for (let k = 0; k < count && !r.atEnd(); k++) {
    const cch = r.u16()
    const flags = r.byte()
    const runs = flags & 0x08 ? r.u16() : 0
    const ext = flags & 0x04 ? r.u32() : 0
    out.push(r.chars(cch, (flags & 1) === 1))
    r.skip(runs * 4) // rich-text runs
    r.skip(ext) // phonetic data
  }
  return out
}

interface SheetEntry {
  name: string
  pos: number
  type: number
}

/** The sheets of a BIFF8 workbook (sync: the compound file is already in memory). */
export function readXls(bytes: Uint8Array, limits: LegacySheetLimits = {}): Sheet[] {
  const cfb = openCompoundFile(bytes)
  if (!cfb.has("Workbook") && cfb.has("Book")) throw OLD_FORMAT
  const s = cfb.read("Workbook")

  const bof = recordAt(s, 0)
  if (!bof || bof.id !== BOF) throw damaged("the workbook stream does not start with a BOF record")
  need(bof.data, 4, "BOF")
  if (u16(bof.data, 0) !== 0x0600) throw OLD_FORMAT

  // ── globals ──
  let is1904 = false
  const formats = new Map<number, string>()
  const xfFormatIds: number[] = []
  const entries: SheetEntry[] = []
  let shared: string[] = []
  let p = bof.next
  for (let rec = recordAt(s, p); rec; rec = recordAt(s, p)) {
    p = rec.next
    const d = rec.data
    if (rec.id === EOF) break
    switch (rec.id) {
      case FILEPASS:
        throw ENCRYPTED
      case DATEMODE:
        need(d, 2, "DATEMODE")
        is1904 = u16(d, 0) !== 0
        break
      case FORMAT:
        need(d, 2, "FORMAT")
        formats.set(u16(d, 0), xlString(d, 2, "FORMAT"))
        break
      case XF:
        need(d, 4, "XF")
        xfFormatIds.push(u16(d, 2))
        break
      case BOUNDSHEET:
        need(d, 6, "BOUNDSHEET")
        if (entries.length >= MAX_SHEETS) throw `the workbook has more than ${MAX_SHEETS} sheets`
        entries.push({ pos: u32(d, 0), type: d[5], name: xlString(d, 6, "BOUNDSHEET", 1) })
        break
      case SST:
        shared = readSst(withContinues(s, rec))
        break
    }
  }
  const globalsEnd = p

  const xfFormats: NumFormat[] = xfFormatIds.map((id) => {
    const code = formats.get(id)
    return code !== undefined ? detectCustomFormat(code) : builtinFormat(id)
  })
  const num = (value: number, xf: number) => numberCell(value, xfFormats[xf] ?? "other", is1904)

  // ── sheets ──
  const out = new WorkbookCells(limits)
  const used: [number, number][] = [[0, globalsEnd]]
  const overlaps = (a: number, b: number) => used.some(([x, y]) => a < y && x < b)
  for (const e of entries) {
    out.addSheet(e.name)
    // 0 worksheet / dialog, 1 macro sheet: cells. 2 chart, 6 VB module: an empty sheet, as in XLSX.
    if (e.type !== 0 && e.type !== 1) continue
    if (e.pos >= s.length) throw damaged(`sheet '${e.name}' starts at byte ${e.pos}, outside the workbook stream`)
    // Disjoint substreams keep the work linear: no sheet list pointing N times at one big sheet.
    if (overlaps(e.pos, e.pos + 1)) throw damaged(`sheet '${e.name}' overlaps another part of the workbook`)
    const end = readSheet(s, e, out, shared, num)
    if (overlaps(e.pos, end)) throw damaged(`sheet '${e.name}' overlaps another part of the workbook`)
    used.push([e.pos, end])
  }
  return out.sheets
}

/** Reads one sheet substream into `out`; returns the byte after its EOF. */
function readSheet(s: Uint8Array, e: SheetEntry, out: WorkbookCells, shared: string[], num: (value: number, xf: number) => Cell): number {
  const bof = recordAt(s, e.pos)
  if (!bof || bof.id !== BOF) throw damaged(`sheet '${e.name}' does not start with a BOF record`)
  let p = bof.next
  let depth = 1
  /** A FORMULA whose string result comes in the next STRING record. */
  let pending: [number, number] | null = null
  while (depth > 0) {
    const rec = recordAt(s, p)
    if (!rec) break
    p = rec.next
    if (rec.id === BOF || rec.id === EOF) {
      // An embedded chart has its own BOF … EOF: its records are skipped.
      depth += rec.id === BOF ? 1 : -1
      continue
    }
    if (depth !== 1) continue
    const d = rec.data
    switch (rec.id) {
      case NUMBER:
        need(d, 14, "NUMBER")
        out.put(u16(d, 0), u16(d, 2), num(f64(d, 6), u16(d, 4)))
        break
      case RK:
        need(d, 10, "RK")
        out.put(u16(d, 0), u16(d, 2), num(rkNumber(u32(d, 6)), u16(d, 4)))
        break
      case MULRK: {
        // row, first column, (xf, rk) × n, last column
        need(d, 6, "MULRK")
        if ((d.length - 6) % 6 !== 0) throw damaged("a MULRK record has a broken length")
        const row = u16(d, 0)
        const first = u16(d, 2)
        for (let k = 0, at = 4; at + 6 <= d.length - 2; k++, at += 6) out.put(row, first + k, num(rkNumber(u32(d, at + 2)), u16(d, at)))
        break
      }
      case LABELSST: {
        need(d, 10, "LABELSST")
        const str = shared[u32(d, 6)]
        if (str !== undefined) out.put(u16(d, 0), u16(d, 2), { kind: "string", value: str })
        break
      }
      case LABEL:
      case RSTRING:
        need(d, 6, "LABEL")
        out.put(u16(d, 0), u16(d, 2), { kind: "string", value: xlString(d, 6, "LABEL") })
        break
      case BOOLERR:
        need(d, 8, "BOOLERR")
        out.put(u16(d, 0), u16(d, 2), d[7] ? errorCell(d[6]) : { kind: "bool", value: d[6] !== 0 })
        break
      case FORMULA: {
        need(d, 20, "FORMULA")
        pending = null
        const row = u16(d, 0)
        const col = u16(d, 2)
        if (d[12] === 0xff && d[13] === 0xff) {
          // Not a number: the first byte of the cached result says what it is.
          if (d[6] === 0x00) pending = [row, col]
          else if (d[6] === 0x01) out.put(row, col, { kind: "bool", value: d[8] !== 0 })
          else if (d[6] === 0x02) out.put(row, col, errorCell(d[8]))
          else if (d[6] === 0x03) out.put(row, col, { kind: "string", value: "" })
        } else {
          out.put(row, col, num(f64(d, 6), u16(d, 4)))
        }
        break
      }
      case STRING:
        if (pending) {
          const r = new Segments(withContinues(s, rec), "a formula string runs past the end of its record")
          const cch = r.u16()
          const wide = (r.byte() & 1) === 1
          out.put(pending[0], pending[1], { kind: "string", value: r.chars(cch, wide) })
          pending = null
        }
        break
    }
  }
  return p
}

/** .xls bytes → Markdown, through the XLSX reader's table writer. */
export async function extractXls(bytes: Uint8Array, path: string): Promise<string> {
  let sheets: Sheet[]
  try {
    sheets = readXls(bytes)
  } catch (e) {
    if (e === ENCRYPTED) throw e
    throw `Failed to open spreadsheet '${path}': ${errorText(e)}`
  }
  return sheetsToMarkdown(sheets, path)
}
