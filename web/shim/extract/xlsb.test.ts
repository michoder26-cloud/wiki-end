// Excel binary workbook (.xlsb, BIFF12) → the same Markdown as the XLSX reader.
// sample.xlsb and sample.xlsx in fixtures/legacy were saved by Excel 2016 from one workbook
// (see the README there); the XLSX reader on sample.xlsx is the oracle.
import { readFileSync } from "node:fs"
import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { extractSpreadsheet } from "./sheet"
import { zipOf } from "./test-zip"
import { extractXlsb, readXlsb } from "./xlsb"

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/legacy/${name}`, import.meta.url)))

const XLSB = fixture("sample.xlsb")
const XP = "sample.xlsb"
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

// ── BIFF12 helpers (test side) ───────────────────────────────────────────

interface Rec {
  id: number
  data: Uint8Array
}

function parseRecords(b: Uint8Array): Rec[] {
  const out: Rec[] = []
  let p = 0
  while (p < b.length) {
    let id = b[p++]
    if (id & 0x80) id = (id & 0x7f) | (b[p++] << 7)
    let size = 0
    for (let i = 0; ; i++) {
      const x = b[p++]
      size |= (x & 0x7f) << (7 * i)
      if (!(x & 0x80)) break
    }
    out.push({ id, data: b.slice(p, p + size) })
    p += size
  }
  return out
}

function serialize(recs: Rec[]): Uint8Array {
  const out: number[] = []
  for (const r of recs) {
    if (r.id < 0x80) out.push(r.id)
    else out.push((r.id & 0x7f) | 0x80, r.id >> 7)
    let size = r.data.length
    do {
      const x = size & 0x7f
      size >>>= 7
      out.push(size ? x | 0x80 : x)
    } while (size)
    out.push(...r.data)
  }
  return new Uint8Array(out)
}

async function parts(): Promise<Record<string, Uint8Array>> {
  const zip = await JSZip.loadAsync(XLSB)
  const out: Record<string, Uint8Array> = {}
  for (const name of Object.keys(zip.files)) {
    const f = zip.files[name]
    if (!f.dir) out[name] = await f.async("uint8array")
  }
  return out
}

/** The real sample.xlsb with some of its parts changed. */
async function withParts(edit: (p: Record<string, Uint8Array>) => void): Promise<Uint8Array> {
  const p = await parts()
  edit(p)
  return zipOf(p)
}

/** Edits the records of one part. */
const editRecords = (p: Record<string, Uint8Array>, name: string, fn: (recs: Rec[]) => void) => {
  const recs = parseRecords(p[name])
  fn(recs)
  p[name] = serialize(recs)
}

const rec = (id: number, ...bytes: (number[] | Uint8Array)[]): Rec => {
  const all: number[] = []
  for (const b of bytes) all.push(...b)
  return { id, data: new Uint8Array(all) }
}
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const f64 = (f: number) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setFloat64(0, f, true)
  return [...b]
}
const wide = (s: string) => [...u32(s.length), ...new Uint8Array(Buffer.from(s, "utf16le"))]
const cell = (col: number, style: number) => [...u32(col), ...u32(style)]
const rkInt = (n: number, x100 = false) => u32(((n << 2) | 2 | (x100 ? 1 : 0)) >>> 0)
const rowHdr = (row: number) => rec(0, u32(row), u32(0), [0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0])

const SHEET2 = "xl/worksheets/sheet2.bin"

// ── the oracle ───────────────────────────────────────────────────────────

describe("extractXlsb on the real Excel 2016 file", () => {
  it("gives exactly what the XLSX reader gives for the same workbook saved as .xlsx", async () => {
    const fromXlsx = await extractSpreadsheet(fixture("sample.xlsx"), "sample.xlsx")
    expect(fromXlsx.trim()).toBe(ORACLE)
    expect(await extractXlsb(XLSB, XP)).toBe(fromXlsx)
  })

  it("reads shared strings, RK and real numbers, a date formula, a time format, a bool and a #DIV/0! formula", async () => {
    const out = await extractXlsb(XLSB, XP)
    expect(out).toContain("| Apple | 42 | 2026-12-16 | true |")
    expect(out).toContain("| สวัสดี | 3.14 | 12:00:00 | ERR:Div0 |")
    expect(out).toContain("| Total | 45.14 |  |  |")
    expect(out).toContain("|  | 100000 |")
  })

  it("test helpers: re-zipping the parts and re-encoding the records changes nothing", async () => {
    const file = await withParts((p) => {
      for (const name of Object.keys(p)) if (name.endsWith(".bin")) p[name] = serialize(parseRecords(p[name]))
    })
    expect(await extractXlsb(file, XP)).toBe(ORACLE + "\n\n")
  })
})

// ── BIFF12 cases the fixture does not have ───────────────────────────────

describe("extractXlsb: BIFF12 records", () => {
  it("reads inline strings, formula strings / bools / errors, bools, error cells, RK ints and ×100, blanks", async () => {
    const file = await withParts((p) => {
      p[SHEET2] = serialize([
        rec(129),
        rec(145), // BrtBeginSheetData
        rowHdr(0),
        rec(6, cell(0, 0), wide("Inline text")),
        rec(8, cell(1, 0), wide("from formula สวัสดี"), [0, 0], u32(0)),
        rec(1, cell(2, 0)),
        rowHdr(1),
        rec(2, cell(0, 0), rkInt(7)),
        rec(2, cell(1, 0), rkInt(1234, true)),
        rec(5, cell(2, 1), f64(46372)), // style 1: number format 14, a date
        rowHdr(2),
        rec(10, cell(0, 0), [1], [0, 0], u32(0)),
        rec(11, cell(1, 0), [0x2a], [0, 0], u32(0)),
        rec(4, cell(2, 0), [0]),
        rowHdr(3),
        rec(3, cell(0, 0), [0x17]),
        rec(146),
        rec(130),
      ])
    })
    const out = await extractXlsb(file, XP)
    expect(out.split("## Notes\n\n")[1]).toBe(
      "| Inline text | from formula สวัสดี |  |\n| --- | --- | --- |\n| 7 | 12.34 | 2026-12-16 |\n| true | ERR:NA | false |\n| ERR:Ref |  |  |\n\n",
    )
  })

  it("ignores cell-like records outside the sheet data (e.g. a chartsheet)", async () => {
    const file = await withParts((p) => {
      p[SHEET2] = serialize([rec(129), rowHdr(0), rec(7, cell(0, 0), u32(0)), rec(145), rowHdr(1), rec(7, cell(1, 0), u32(1)), rec(146), rec(130)])
    })
    const out = await extractXlsb(file, XP)
    expect(out.split("## Notes\n\n")[1]).toBe("| Price |\n| --- |\n\n")
  })

  it("follows BrtWbProp f1904: the date moves by 1462 days, the time of day stays", async () => {
    const file = await withParts((p) =>
      editRecords(p, "xl/workbook.bin", (recs) => {
        const pr = recs.find((r) => r.id === 153)!
        pr.data[0] |= 1
      }),
    )
    const out = await extractXlsb(file, XP)
    expect(out).toContain("| Apple | 42 | 2030-12-17 | true |")
    expect(out).toContain("| 12:00:00 |")
  })

  it("keeps a sheet whose part is missing (as the XLSX reader does) and reads the rest", async () => {
    const file = await withParts((p) => {
      delete p[SHEET2]
    })
    expect(await extractXlsb(file, XP)).toBe(ORACLE.split("\n\n## Notes")[0] + "\n\n")
  })

  it("refuses an encrypted workbook (an OLE EncryptedPackage, not a zip) with the shared message", async () => {
    // the real sample.xls with its "Workbook" stream renamed "EncryptedPackage"
    const ole = fixture("sample.xls")
    const at = Buffer.from(ole).indexOf(Buffer.from("Workbook", "utf16le"))
    ole.set(Buffer.from("EncryptedPackage\0", "utf16le"), at)
    new DataView(ole.buffer).setUint16(at + 0x40, 34, true)
    await expect(extractXlsb(ole, XP)).rejects.toBe(ENCRYPTED)
  })

  it("wraps other failures like extractSpreadsheet does", async () => {
    await expect(extractXlsb(new Uint8Array(30), XP)).rejects.toMatch(/^Failed to open spreadsheet 'sample\.xlsb': invalid Zip archive/)
    await expect(extractXlsb(fixture("sample.xlsx"), XP)).rejects.toBe("Failed to open spreadsheet 'sample.xlsb': Cannot find workbook.bin")
  })
})

// ── safeguards ───────────────────────────────────────────────────────────

describe("extractXlsb safeguards", () => {
  const fails = async (edit: (p: Record<string, Uint8Array>) => void) => expect(extractXlsb(await withParts(edit), XP)).rejects

  it("a record size that runs past the end of the part", async () => {
    // the last record of sheet2.bin (BrtEndSheet, size 0) claims 127 bytes
    ;(await fails((p) => (p[SHEET2] = Uint8Array.from([...p[SHEET2].slice(0, -1), 0x7f])))).toMatch(
      /^Failed to open spreadsheet 'sample\.xlsb': .*record 130 runs past the end of xl\/worksheets\/sheet2\.bin/,
    )
  })

  it("a record size written with more than 4 bytes", async () => {
    ;(await fails((p) => (p[SHEET2] = Uint8Array.from([...p[SHEET2].slice(0, -1), 0xff, 0xff, 0xff, 0xff, 0x01])))).toMatch(
      /record header in xl\/worksheets\/sheet2\.bin is damaged/,
    )
  })

  it("an SST string count far larger than the data", async () => {
    ;(
      await fails((p) =>
        editRecords(p, "xl/sharedStrings.bin", (recs) => {
          recs[0].data.set(u32(0x7fffffff), 4)
        }),
      )
    ).toMatch(/shared string table lists 2147483647 strings but has only 160 bytes/)
  })

  it("a string length that runs past its record", async () => {
    ;(
      await fails((p) =>
        editRecords(p, "xl/sharedStrings.bin", (recs) => {
          recs[8].data.set(u32(0x7fffffff), 1) // "Second sheet"
        }),
      )
    ).toMatch(/a string runs past the end of its record/)
  })

  it("a used range over MAX_RANGE_CELLS", async () => {
    // Notes B2 moved to row 1048575, column 16383
    ;(
      await fails((p) =>
        editRecords(p, SHEET2, (recs) => {
          const rows = recs.filter((r) => r.id === 0)
          rows[1].data.set(u32(0xfffff), 0)
          recs.find((r) => r.id === 2)!.data.set(u32(0x3fff), 0)
        }),
      )
    ).toBe("Failed to open spreadsheet 'sample.xlsb': the used range of sheet 'Notes' is too large (1048576 × 16384 cells)")
  })

  it("stops reading at the cell that makes the range too large (before the damaged record after it)", async () => {
    ;(
      await fails((p) => {
        editRecords(p, SHEET2, (recs) => {
          recs.filter((r) => r.id === 0)[1].data.set(u32(0xfffff), 0)
          recs.find((r) => r.id === 2)!.data.set(u32(0x3fff), 0)
        })
        p[SHEET2] = Uint8Array.from([...p[SHEET2].slice(0, -1), 0x7f])
      })
    ).toMatch(/the used range of sheet 'Notes' is too large/)
  })

  it("a cell record too short for its fields", async () => {
    ;(
      await fails((p) =>
        editRecords(p, SHEET2, (recs) => {
          const i = recs.findIndex((r) => r.id === 2)
          recs[i] = { id: 2, data: recs[i].data.slice(0, 9) }
        }),
      )
    ).toMatch(/a BrtCellRk record is too short/)
  })

  it("more filled cells than the budget", async () => {
    await expect(readXlsb(XLSB, { maxCells: 10 })).rejects.toBe("the workbook has more than 10 filled cells")
    expect((await readXlsb(XLSB, { maxCells: 16 })).length).toBe(2)
  })
})
