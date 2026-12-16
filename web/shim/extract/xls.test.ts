// Excel 97-2003 (.xls, BIFF8) → the same Markdown as the XLSX reader.
// The real files in fixtures/legacy were saved by Excel 2016 from one workbook (see the README there):
// sample.xlsx, read by the existing XLSX reader, is the oracle for sample.xls.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { openCompoundFile } from "./cfb"
import { extractSpreadsheet } from "./sheet"
import { cfbOf } from "./test-cfb"
import { extractXls, readXls } from "./xls"

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/legacy/${name}`, import.meta.url)))

const XLS = fixture("sample.xls")
const XP = "sample.xls"
const ENCRYPTED = "Encrypted or password-protected documents are not supported"

const ORACLE = `## Prices

| Item | Price | Date | Paid |
| --- | --- | --- | --- |
| Apple | 42 | 2026-12-16 | true |
| สวัสดี | 3.14 | 12:00:00 | ERR:Div0 |
| Total | 45.14 |  |  |

## Notes

| Second sheet |  |
| --- | --- |
|  | 100000 |`

// ── BIFF8 record helpers (test side) ──────────────────────────────────────

interface Rec {
  id: number
  data: Uint8Array
}

const ORIGINAL = openCompoundFile(XLS).read("Workbook")
/** Excel wrote the Workbook stream in one piece right after the 512-byte header (checked below). */
const STREAM_AT = 512

function parseRecords(stream: Uint8Array): Rec[] {
  const out: Rec[] = []
  for (let p = 0; p + 4 <= stream.length; ) {
    const id = stream[p] | (stream[p + 1] << 8)
    const len = stream[p + 2] | (stream[p + 3] << 8)
    out.push({ id, data: stream.slice(p + 4, p + 4 + len) })
    p += 4 + len
  }
  return out
}

/** Offset (in the stream) of the `nth` record with this id. */
function recordOffset(stream: Uint8Array, id: number, nth = 0): number {
  let seen = 0
  for (let p = 0; p + 4 <= stream.length; ) {
    const rid = stream[p] | (stream[p + 1] << 8)
    if (rid === id && seen++ === nth) return p
    p += 4 + (stream[p + 2] | (stream[p + 3] << 8))
  }
  throw new Error(`record ${id.toString(16)} #${nth} not found`)
}

const BOF = 0x809
const EOF = 0x0a
const BOUNDSHEET = 0x85

/** Records → stream bytes, with every BOUNDSHEET pointed at its (top-level) sheet BOF. */
function serialize(recs: Rec[]): Uint8Array {
  const starts: number[] = []
  let pos = 0
  let depth = 0
  for (const r of recs) {
    if (r.id === BOF) {
      if (depth === 0) starts.push(pos)
      depth++
    } else if (r.id === EOF) depth--
    pos += 4 + r.data.length
  }
  const out = new Uint8Array(pos)
  const dv = new DataView(out.buffer)
  let p = 0
  let sheet = 0
  for (const r of recs) {
    dv.setUint16(p, r.id, true)
    dv.setUint16(p + 2, r.data.length, true)
    out.set(r.data, p + 4)
    if (r.id === BOUNDSHEET) dv.setUint32(p + 4, starts[++sheet], true)
    p += 4 + r.data.length
  }
  return out
}

/** The real sample.xls with its Workbook stream replaced (written in place, the directory size updated). */
function withStream(stream: Uint8Array): Uint8Array {
  const file = XLS.slice()
  if (stream.length > 33 * 512) throw new Error("test stream too long for the fixture's sectors")
  file.fill(0, STREAM_AT, STREAM_AT + ORIGINAL.length)
  file.set(stream, STREAM_AT)
  const dirAt = Buffer.from(XLS).indexOf(Buffer.from("Workbook", "utf16le"))
  new DataView(file.buffer).setUint32(dirAt + 0x78, Math.max(stream.length, ORIGINAL.length), true)
  return file
}

/** The real sample.xls with bytes of its Workbook stream patched in place. */
function patched(fn: (stream: Uint8Array, dv: DataView) => void): Uint8Array {
  const stream = ORIGINAL.slice()
  fn(stream, new DataView(stream.buffer))
  return withStream(stream)
}

const rec = (id: number, ...parts: (number[] | Uint8Array)[]): Rec => {
  const bytes: number[] = []
  for (const p of parts) bytes.push(...p)
  return { id, data: new Uint8Array(bytes) }
}
const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff]
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const utf16 = (s: string) => [...new Uint8Array(Buffer.from(s, "utf16le"))]
/** XLUnicodeString: compressed (Latin-1) when every char fits in a byte. */
const xlString = (s: string) => {
  const wide = [...s].some((c) => c.charCodeAt(0) > 0xff)
  return [...u16(s.length), wide ? 1 : 0, ...(wide ? utf16(s) : [...s].map((c) => c.charCodeAt(0)))]
}
const cellHead = (row: number, col: number, xf: number) => [...u16(row), ...u16(col), ...u16(xf)]
const rkInt = (n: number, x100 = false) => u32(((n << 2) | 2 | (x100 ? 1 : 0)) >>> 0)

// ── the oracle ───────────────────────────────────────────────────────────

describe("extractXls on the real Excel 2016 file", () => {
  it("gives exactly what the XLSX reader gives for the same workbook saved as .xlsx", async () => {
    const fromXlsx = await extractSpreadsheet(fixture("sample.xlsx"), "sample.xlsx")
    expect(fromXlsx.trim()).toBe(ORACLE) // the oracle itself has not moved
    expect(await extractXls(XLS, XP)).toBe(fromXlsx)
  })

  it("reads text (SST), RK and NUMBER numbers, a date formula, a time format, a bool and a #DIV/0! formula", async () => {
    const out = await extractXls(XLS, XP)
    expect(out).toContain("| Apple | 42 | 2026-12-16 | true |")
    expect(out).toContain("| สวัสดี | 3.14 | 12:00:00 | ERR:Div0 |")
    expect(out).toContain("| Total | 45.14 |  |  |")
    expect(out).toContain("|  | 100000 |")
  })

  it("test helpers: the Workbook stream sits in one piece at byte 512, and rebuilding it changes nothing", async () => {
    expect(XLS.subarray(STREAM_AT, STREAM_AT + ORIGINAL.length)).toEqual(ORIGINAL)
    expect(serialize(parseRecords(ORIGINAL))).toEqual(ORIGINAL)
    expect(await extractXls(withStream(serialize(parseRecords(ORIGINAL))), XP)).toBe(ORACLE + "\n\n")
  })
})

// ── BIFF8 cases the fixture does not have ────────────────────────────────

describe("extractXls: BIFF8 records", () => {
  it("reads shared strings split over CONTINUE records (flag byte repeated, compressed ↔ UTF-16 switch, split at a string start)", async () => {
    const recs = parseRecords(ORIGINAL)
    const i = recs.findIndex((r) => r.id === 0xfc)
    const sst = recs[i].data
    // SST data: header 8, Item 8..15, Price ..23, Date ..30, Paid ..37, Apple ..45, สวัสดี 45..60 (chars from 48), Total 60..68, Second sheet 68..83
    expect(sst.length).toBe(83)
    const parts: Rec[] = [
      { id: 0xfc, data: sst.slice(0, 54) }, // ends after 3 of the 6 Thai chars
      rec(0x3c, [1], sst.slice(54, 65)), // fHighByte=1: the rest of the Thai chars, then "Total" header and "To" (compressed)
      rec(0x3c, [1], utf16("tal")), // "Total" goes on in UTF-16
      rec(0x3c, sst.slice(68)), // a new string starts the record: no flag byte
    ]
    recs.splice(i, 1, ...parts)
    expect(await extractXls(withStream(serialize(recs)), XP)).toBe(ORACLE + "\n\n")
  })

  it("reads LABEL, MULRK (int, ×100, date), formula string (STRING record), bool, error and empty-string results, BOOLERR errors", async () => {
    const recs = parseRecords(ORIGINAL)
    const notesBof = recs.map((r, k) => (r.id === BOF ? k : -1)).filter((k) => k >= 0)[2]
    const notesEof = recs.findIndex((r, k) => k > notesBof && r.id === EOF)
    const formula = (row: number, col: number, result: number[]) => rec(0x06, cellHead(row, col, 15), result, u16(0), u32(0), u16(0))
    const cells: Rec[] = [
      rec(0x204, cellHead(0, 0, 15), xlString("Label text")),
      formula(0, 1, [0, 0, 0, 0, 0, 0, 0xff, 0xff]),
      rec(0x221, [0, 0, 0, 0, 0, 0]), // an ARRAY record may sit between FORMULA and STRING
      rec(0x207, xlString("from formula สวัสดี")),
      rec(0xbd, u16(1), u16(0), u16(15), rkInt(7), u16(15), rkInt(1234, true), u16(62), rkInt(46372), u16(2)),
      formula(2, 0, [1, 0, 1, 0, 0, 0, 0xff, 0xff]),
      formula(2, 1, [2, 0, 0x2a, 0, 0, 0, 0xff, 0xff]),
      formula(2, 2, [3, 0, 0, 0, 0, 0, 0xff, 0xff]),
      rec(0x205, cellHead(3, 0, 15), [0x17, 1]),
      rec(0x201, cellHead(3, 1, 15)), // BLANK: no value
    ]
    recs.splice(notesBof + 1, notesEof - notesBof - 1, ...cells)
    const out = await extractXls(withStream(serialize(recs)), XP)
    expect(out.split("## Notes\n\n")[1]).toBe(
      "| Label text | from formula สวัสดี |  |\n| --- | --- | --- |\n| 7 | 12.34 | 2026-12-16 |\n| true | ERR:NA |  |\n| ERR:Ref |  |  |\n\n",
    )
  })

  it("follows DATEMODE: a 1904 workbook moves the date by 1462 days, the time of day stays", async () => {
    const file = patched((s, dv) => dv.setUint16(recordOffset(s, 0x22) + 4, 1, true))
    const out = await extractXls(file, XP)
    expect(out).toContain("| Apple | 42 | 2030-12-17 | true |")
    expect(out).toContain("| 12:00:00 |")
  })

  it("skips an embedded chart substream (its own BOF … EOF) inside a sheet and keeps reading the cells after it", async () => {
    const recs = parseRecords(ORIGINAL)
    const at = recs.findIndex((r) => r.id === 0x27e) // the first RK cell of Prices
    recs.splice(at, 0, rec(BOF, u16(0x600), u16(0x20), u32(0), u32(0), u32(0)), rec(0xfd, cellHead(9, 9, 15), u32(0)), rec(EOF))
    expect(await extractXls(withStream(serialize(recs)), XP)).toBe(ORACLE + "\n\n")
  })

  it("refuses an encrypted workbook (FILEPASS) with the shared message", async () => {
    const recs = parseRecords(ORIGINAL)
    recs.splice(1, 0, rec(0x2f, u16(1), new Uint8Array(52)))
    await expect(extractXls(withStream(serialize(recs)), XP)).rejects.toBe(ENCRYPTED)
  })

  it("wraps other failures like extractSpreadsheet does", async () => {
    await expect(extractXls(new Uint8Array(10), XP)).rejects.toBe(
      "Failed to open spreadsheet 'sample.xls': This is not an Office 97-2003 file (no compound file header).",
    )
    await expect(extractXls(fixture("sample.doc"), XP)).rejects.toBe(
      "Failed to open spreadsheet 'sample.xls': The Office 97-2003 file has no 'Workbook' stream.",
    )
  })
})

// ── safeguards: damaged or hostile files throw a clear string ────────────

describe("extractXls safeguards", () => {
  const fails = (file: Uint8Array) => expect(extractXls(file, XP)).rejects

  it("a record length that runs past the end of the stream", async () => {
    // the last record (the Notes EOF) claims 0x100 bytes
    const file = patched((s, dv) => dv.setUint16(s.length - 4 + 2, 0x100, true))
    await fails(file).toMatch(/^Failed to open spreadsheet 'sample\.xls': .*record .* runs past the end of the stream/)
  })

  it("a sheet offset outside the stream", async () => {
    const file = patched((s, dv) => dv.setUint32(recordOffset(s, BOUNDSHEET, 1) + 4, 0x7fffffff, true))
    await fails(file).toMatch(/sheet 'Notes' starts at byte 2147483647, outside the workbook stream/)
  })

  it("two sheets that point at the same data (no N × work)", async () => {
    const file = patched((s, dv) => dv.setUint32(recordOffset(s, BOUNDSHEET, 1) + 4, dv.getUint32(recordOffset(s, BOUNDSHEET, 0) + 4, true), true))
    await fails(file).toMatch(/sheet 'Notes' overlaps another part of the workbook/)
  })

  it("an SST string count far larger than the data", async () => {
    const file = patched((s, dv) => dv.setUint32(recordOffset(s, 0xfc) + 4 + 4, 0x7fffffff, true))
    await fails(file).toMatch(/shared string table lists 2147483647 strings but has only 83 bytes/)
  })

  it("a shared string whose characters run past the string table", async () => {
    // "Second sheet" (the last string, at SST offset 68) claims 200 chars
    const file = patched((s, dv) => dv.setUint16(recordOffset(s, 0xfc) + 4 + 68, 200, true))
    await fails(file).toMatch(/shared string table ends in the middle of a string/)
  })

  it("a cell record too short for its fields", async () => {
    const recs = parseRecords(ORIGINAL)
    const at = recs.findIndex((r) => r.id === 0x203) // NUMBER (14 bytes)
    recs[at] = { id: 0x203, data: recs[at].data.slice(0, 9) }
    await fails(withStream(serialize(recs))).toMatch(/a NUMBER record is too short/)
  })

  it("a used range over MAX_RANGE_CELLS", async () => {
    // Notes B2 (the third RK) moved to row 65535, column 255: 65536 × 256 cells
    const file = patched((s, dv) => {
      const at = recordOffset(s, 0x27e, 2) + 4 // RKs: Prices B2, Prices C3, Notes B2
      dv.setUint16(at, 0xffff, true)
      dv.setUint16(at + 2, 0xff, true)
    })
    await fails(file).toBe("Failed to open spreadsheet 'sample.xls': the used range of sheet 'Notes' is too large (65536 × 256 cells)")
  })

  it("stops reading at the cell that makes the range too large (before the damaged record after it)", async () => {
    const file = patched((s, dv) => {
      const at = recordOffset(s, 0x27e, 2) + 4 // RKs: Prices B2, Prices C3, Notes B2
      dv.setUint16(at, 0xffff, true)
      dv.setUint16(at + 2, 0xff, true)
      dv.setUint16(s.length - 4 + 2, 0x100, true) // the record after it is broken too
    })
    await fails(file).toMatch(/the used range of sheet 'Notes' is too large/)
  })

  it("more filled cells than the budget", () => {
    let caught: unknown
    try {
      readXls(XLS, { maxCells: 10 })
    } catch (e) {
      caught = e
    }
    expect(caught).toBe("the workbook has more than 10 filled cells")
    expect(readXls(XLS, { maxCells: 16 }).length).toBe(2)
  })

  it("a stream that is not BIFF8", async () => {
    const file = patched((_s, dv) => dv.setUint16(4, 0x500, true)) // BOF vers: BIFF5
    await fails(file).toMatch(/only Excel 97-2003 \(BIFF8\) workbooks are supported/)
  })

  it("a sheet list far longer than any real workbook (each sheet checked against every earlier one)", async () => {
    // 10,001 empty sheets (BOF + EOF each) in a 0.4 MB file. Unchecked, 40,000 of them take ~2.6 s,
    // and ~12 MB of them outlast the worker's 120 s timeout.
    const file = manySheets(10_001)
    const t0 = performance.now()
    await fails(file).toBe("Failed to open spreadsheet 'sample.xls': the workbook has more than 10000 sheets")
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  it("many sheets under the cap still read, in their order", async () => {
    const sheets = readXls(manySheets(300))
    expect(sheets.length).toBe(300)
    expect(sheets[0].name).toBe("S1")
    expect(sheets[299].name).toBe("S300")
  })
})

/** A compound file whose Workbook stream has `n` empty worksheets, S1 … Sn. */
function manySheets(n: number): Uint8Array {
  const bof = (dt: number) => rec(BOF, u16(0x600), u16(dt), u16(0), u16(0), u32(0), u32(0x600))
  const recs: Rec[] = [bof(0x5)]
  for (let i = 1; i <= n; i++) {
    const name = `S${i}`
    recs.push(rec(BOUNDSHEET, u32(0), [0, 0], [name.length, 0], [...name].map((c) => c.charCodeAt(0))))
  }
  recs.push(rec(EOF))
  for (let i = 1; i <= n; i++) recs.push(bof(0x10), rec(EOF))
  return cfbOf([{ name: "Root Entry", type: 5, child: 1 }, { name: "Workbook", type: 2, data: serialize(recs) }])
}
