// OLE compound files (MS-CFB): the container of .doc, .xls and .ppt.
// The real files in fixtures/legacy were saved by Microsoft Office (see the README there).
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { openCompoundFile } from "./cfb"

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
