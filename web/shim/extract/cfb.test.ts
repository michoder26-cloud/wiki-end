// OLE compound files (MS-CFB): the container of .doc, .xls and .ppt.
// The real files in fixtures/legacy were saved by Microsoft Office (see the README there).
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { openCompoundFile } from "./cfb"
import { cfbOf, type CfbEntry } from "./test-cfb"

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/legacy/${name}`, import.meta.url)))

describe("openCompoundFile", () => {
  it("lists the streams of a real Word 97-2003 file", () => {
    const cfb = openCompoundFile(fixture("sample.doc"))
    expect(cfb.has("WordDocument")).toBe(true)
    expect(cfb.has("0Table") || cfb.has("1Table")).toBe(true)
  })

  it("reads a big stream (regular sectors) whole", () => {
    const cfb = openCompoundFile(fixture("sample.doc"))
    const word = cfb.read("WordDocument")
    // FIB: wIdent 0xA5EC at the start of the WordDocument stream.
    expect(word[0] | (word[1] << 8)).toBe(0xa5ec)
    expect(word.length).toBeGreaterThanOrEqual(4096)
  })

  it("reads a small stream (mini stream) whole", () => {
    const cfb = openCompoundFile(fixture("sample.doc"))
    const small = cfb.names().map((n) => ({ n, size: cfb.size(n) })).filter((s) => s.size > 0 && s.size < 4096)
    expect(small.length).toBeGreaterThan(0)
    for (const s of small) expect(cfb.read(s.n).length).toBe(s.size)
  })

  it("finds the Excel workbook and the PowerPoint document streams", () => {
    expect(openCompoundFile(fixture("sample.xls")).has("Workbook")).toBe(true)
    const ppt = openCompoundFile(fixture("sample.ppt"))
    expect(ppt.has("PowerPoint Document")).toBe(true)
    expect(ppt.has("Current User")).toBe(true)
  })

  it("matches stream names whatever their case, like Windows does", () => {
    expect(openCompoundFile(fixture("sample.xls")).has("workbook")).toBe(true)
  })

  it("names streams inside storages with their storage path", () => {
    const names = openCompoundFile(fixture("sample.ppt")).names()
    expect(names.every((n) => !n.startsWith("/") && !n.includes("//"))).toBe(true)
  })

  it("refuses a file that is not a compound file", () => {
    expect(() => openCompoundFile(new TextEncoder().encode("plain text, not Office"))).toThrow(/not an Office 97-2003 file/)
    expect(() => openCompoundFile(new Uint8Array(0))).toThrow(/not an Office 97-2003 file/)
  })

  it("refuses a cut-off file instead of reading past its end", () => {
    const whole = fixture("sample.doc")
    expect(() => openCompoundFile(whole.slice(0, 1024)).read("WordDocument")).toThrow(/damaged/)
  })

  it("stops on a sector chain that loops back on itself", () => {
    const bytes = fixture("sample.xls").slice()
    const cfb = openCompoundFile(bytes)
    const looped = corruptFirstFatEntryOf(bytes, cfb.startSector("Workbook"))
    expect(() => openCompoundFile(looped).read("Workbook")).toThrow(/damaged/)
  })

  it("throws a clear error for a stream that is not there", () => {
    expect(() => openCompoundFile(fixture("sample.xls")).read("Nope")).toThrow(/Nope/)
  })
})

// ── hostile files: small inputs that must not cost far more than their size ──

/** Runs `fn`, returns what it threw (a plain string is expected) and how long it took. */
function thrown(fn: () => unknown): { error: unknown; ms: number } {
  const t0 = performance.now()
  try {
    fn()
  } catch (error) {
    return { error, ms: performance.now() - t0 }
  }
  return { error: undefined, ms: performance.now() - t0 }
}

describe("openCompoundFile on hostile files", () => {
  it("test helper: a built file opens, and its streams read back", () => {
    const data = new Uint8Array(5000).map((_, i) => i & 0xff)
    const cfb = openCompoundFile(cfbOf([{ name: "Root Entry", type: 5, child: 1 }, { name: "Big", type: 2, data }]))
    expect(cfb.names()).toEqual(["Big"])
    expect(cfb.read("Big")).toEqual(data)
  })

  it("keeps the real files' stream order (characterised before the walk became iterative)", () => {
    const names = (f: string) => openCompoundFile(fixture(f)).names()
    expect(names("sample.doc")).toEqual(["Data", "1Table", "\u0001CompObj", "WordDocument", "\u0005SummaryInformation", "\u0005DocumentSummaryInformation"])
    expect(names("sample.xls")).toEqual(["Workbook", "\u0005SummaryInformation", "\u0005DocumentSummaryInformation"])
    expect(names("sample.ppt")).toEqual(["Pictures", "Current User", "\u0005SummaryInformation", "PowerPoint Document", "\u0005DocumentSummaryInformation"])
  })

  it("walks a tree in order: left, the entry (a storage's children first), then right", () => {
    // root → B; B.left = A, B.right = C; B is a storage holding X (X.left = W); C.left = nothing, C.right = D
    const entries: CfbEntry[] = [
      { name: "Root Entry", type: 5, child: 2 },
      { name: "A", type: 2 },
      { name: "B", type: 1, left: 1, right: 3, child: 5 },
      { name: "C", type: 2, right: 6 },
      { name: "W", type: 2 },
      { name: "X", type: 2, left: 4 },
      { name: "D", type: 2 },
    ]
    expect(openCompoundFile(cfbOf(entries)).names()).toEqual(["A", "B/W", "B/X", "C", "D"])
  })

  it("still refuses a directory tree that points back at itself", () => {
    const entries: CfbEntry[] = [
      { name: "Root Entry", type: 5, child: 1 },
      { name: "A", type: 2, right: 2 },
      { name: "B", type: 1, child: 1 }, // a storage whose child is its own left sibling
    ]
    expect(thrown(() => openCompoundFile(cfbOf(entries))).error).toBe("The Office 97-2003 file is damaged (the directory tree is broken).")
  })

  it("reads a 20,000-entry left chain without running out of stack", () => {
    // The tree's depth comes from the file: a recursive walk dies with RangeError (Maximum call stack size exceeded).
    const n = 20_000
    const entries: CfbEntry[] = [{ name: "Root Entry", type: 5, child: n }]
    for (let i = 1; i <= n; i++) entries.push({ name: `s${i}`, type: 2, left: i > 1 ? i - 1 : undefined })
    const file = cfbOf(entries)
    let names: string[] = []
    const { error, ms } = thrown(() => (names = openCompoundFile(file).names()))
    expect(error).toBeUndefined()
    expect(names.length).toBe(n)
    expect(names.slice(0, 3)).toEqual(["s1", "s2", "s3"])
    expect(names[n - 1]).toBe(`s${n}`)
    expect(ms).toBeLessThan(2000)
  })

  it("refuses storages nested deeper than any real file (each path repeats every storage name above it)", () => {
    // 1,000 storages one inside the next, a stream in each: 16 million path characters from a 259 KB file
    // (2,000 levels: 64 million; 4,000 levels, 1 MB: 256 million, ~0.5 GB and over a second).
    const levels = 1_000
    const name = "x".repeat(31)
    const entries: CfbEntry[] = [{ name: "Root Entry", type: 5, child: 1 }]
    for (let k = 1; k <= levels; k++) {
      entries.push({ name, type: 1, child: 2 * k })
      entries.push({ name, type: 2, left: k < levels ? 2 * k + 1 : undefined })
    }
    const { error, ms } = thrown(() => openCompoundFile(cfbOf(entries)))
    expect(error).toBe("The Office 97-2003 file is damaged (storages are nested too deep).")
    expect(ms).toBeLessThan(1000)
  })

  it("reads storages nested a few levels deep, as embedded objects are", () => {
    const entries: CfbEntry[] = [{ name: "Root Entry", type: 5, child: 1 }]
    for (let k = 1; k <= 10; k++) entries.push({ name: `L${k}`, type: 1, child: k < 10 ? k + 1 : 11 })
    entries.push({ name: "Ole", type: 2 })
    expect(openCompoundFile(cfbOf(entries)).names()).toEqual(["L1/L2/L3/L4/L5/L6/L7/L8/L9/L10/Ole"])
  })

  it("refuses a FAT sector list longer than the file can need (one FAT sector listed 109 times)", () => {
    // Before: 109 + 127 × (sectors) entries, each allocating a FAT sector's worth of table, before any check.
    const file = fixture("sample.xls").slice()
    const dv = new DataView(file.buffer)
    const fatSector = dv.getUint32(0x4c, true)
    dv.setUint32(0x2c, 109, true)
    for (let i = 0; i < 109; i++) dv.setUint32(0x4c + 4 * i, fatSector, true)
    const { error, ms } = thrown(() => openCompoundFile(file))
    expect(error).toBe("The Office 97-2003 file is damaged (too many FAT sectors).")
    expect(ms).toBeLessThan(1000)
  })

  it("refuses a huge FAT sector count fed by a DIFAT chain of the same sector over and over", () => {
    // 2 MB of DIFAT sectors that all list FAT sector 0: 4,000 × 127 entries → a 260 MB table before the fix.
    const sectors = 4_000
    const file = new Uint8Array(512 * (1 + sectors + 1))
    file.set(fixture("sample.xls").subarray(0, 512))
    const dv = new DataView(file.buffer)
    dv.setUint32(0x2c, 0xffffffff, true) // FAT sector count
    for (let i = 0; i < 109; i++) dv.setUint32(0x4c + 4 * i, 0, true)
    dv.setUint32(0x44, 1, true) // first DIFAT sector
    dv.setUint32(0x48, sectors, true)
    for (let s = 1; s <= sectors; s++) {
      const at = 512 * (s + 1)
      for (let i = 0; i < 127; i++) dv.setUint32(at + 4 * i, 0, true)
      dv.setUint32(at + 4 * 127, s < sectors ? s + 1 : 0xfffffffe, true)
    }
    const { error, ms } = thrown(() => openCompoundFile(file))
    expect(error).toBe("The Office 97-2003 file is damaged (too many FAT sectors).")
    expect(ms).toBeLessThan(1000)
  })
})

/** Makes FAT entry `sector` point back at itself, so its chain never ends. */
function corruptFirstFatEntryOf(bytes: Uint8Array, sector: number): Uint8Array {
  const out = bytes.slice()
  const view = new DataView(out.buffer)
  const sectorShift = view.getUint16(0x1e, true)
  const sectorSize = 1 << sectorShift
  const perFatSector = sectorSize / 4
  const fatSector = view.getUint32(0x4c + 4 * Math.floor(sector / perFatSector), true)
  const at = (fatSector + 1) * sectorSize + 4 * (sector % perFatSector)
  view.setUint32(at, sector, true)
  return out
}
