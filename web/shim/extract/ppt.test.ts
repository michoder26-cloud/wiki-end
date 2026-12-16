// PowerPoint 97-2003 (.ppt) text. The oracle: sample.ppt and sample.pptx were saved by
// PowerPoint 2016 from ONE presentation (fixtures/legacy/README.md), so the legacy reader
// must give exactly what the PPTX reader gives for the modern copy.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { openCompoundFile } from "./cfb"
import { extractPpt } from "./ppt"
import { extractPptx } from "./pptx"

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/legacy/${name}`, import.meta.url)))

const ENCRYPTED = "Encrypted or password-protected documents are not supported"

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8)
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
const le32 = (n: number) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff])

interface Rec {
  at: number
  type: number
  inst: number
  len: number
}
/** The records directly inside [start, end) of a stream. */
function records(b: Uint8Array, start: number, end: number): Rec[] {
  const out: Rec[] = []
  for (let at = start; at + 8 <= end; at += 8 + u32(b, at + 4)) {
    out.push({ at, type: u16(b, at + 2), inst: u16(b, at) >> 4, len: u32(b, at + 4) })
  }
  return out
}

const sample = fixture("sample.ppt")
const cfb = openCompoundFile(sample)
const doc = cfb.read("PowerPoint Document")
const currentUser = cfb.read("Current User")
const editAt = u32(currentUser, 16) // CurrentUserAtom.offsetToCurrentEdit
const top = records(doc, 0, doc.length)
const slides = top.filter((r) => r.type === 0x03ee)
const docContainer = top.find((r) => r.type === 0x03e8)!
const slideList = records(doc, docContainer.at + 8, docContainer.at + 8 + docContainer.len).find(
  (r) => r.type === 0x0ff0 && r.inst === 0,
)!

/**
 * A copy of sample.ppt with bytes of one stream replaced. The stream bytes around the
 * patch are found in the file (they must occur exactly once and be contiguous there).
 */
function patched(stream: "PowerPoint Document" | "Current User", offset: number, bytes: Uint8Array): Uint8Array {
  const data = stream === "Current User" ? currentUser : doc
  const pattern = data.subarray(offset, offset + Math.max(bytes.length, 48))
  const file = sample.slice()
  const hits: number[] = []
  outer: for (let i = 0; i + pattern.length <= file.length; i++) {
    for (let k = 0; k < pattern.length; k++) if (file[i + k] !== pattern[k]) continue outer
    hits.push(i)
  }
  expect(hits.length, `bytes at ${stream}+${offset} must occur exactly once in the file`).toBe(1)
  file.set(bytes, hits[0])
  return file
}

const fails = async (bytes: Uint8Array): Promise<unknown> => {
  try {
    await extractPpt(bytes, "sample.ppt")
  } catch (e) {
    return e
  }
  return "(no error)"
}

describe("extractPpt on the real PowerPoint 2016 file", () => {
  it("gives exactly what extractPptx gives for the same presentation saved as .pptx", async () => {
    const expected = await extractPptx(fixture("sample.pptx"), "sample.pptx")
    expect(await extractPpt(sample, "sample.ppt")).toBe(expected)
  })

  it("keeps the Thai text and the slide order", async () => {
    const text = await extractPpt(sample, "sample.ppt")
    expect(text).toContain("- Subtitle สวัสดี\n")
    const order = ["## Slide 1", "**Legacy slides test**", "- Subtitle", "## Slide 2", "**Second slide**", "- First point", "- Second point 42"]
    const at = order.map((s) => text.indexOf(s))
    expect(at.every((n) => n >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it("leaves out master and layout placeholder text", async () => {
    const text = await extractPpt(sample, "sample.ppt")
    expect(text).not.toContain("Click to edit")
    expect(text).not.toContain("Master")
  })

  it("reads .pps and .pot names the same way", async () => {
    const text = await extractPpt(sample, "sample.ppt")
    expect(await extractPpt(sample, "deck.pps")).toBe(text)
    expect(await extractPpt(sample, "deck.pot")).toBe(text)
  })

  it("says so when there are no slides", async () => {
    // Make the slide list (instance 0) look like the master list (instance 1).
    const verInst = u16(doc, slideList.at) | (1 << 4)
    const file = patched("PowerPoint Document", slideList.at, new Uint8Array([verInst & 0xff, verInst >> 8]))
    expect(await extractPpt(file, "sample.ppt")).toBe("[Could not extract text from PPT]")
  })

  it("rejects a file that is not a compound file", async () => {
    expect(String(await fails(new TextEncoder().encode("hello, not a presentation")))).toMatch(/not an Office 97-2003 file/)
  })
})

describe("extractPpt on encrypted files", () => {
  it("refuses a file whose Current User header token says encrypted", async () => {
    const file = patched("Current User", 12, le32(0xf3d1c4df))
    expect(await fails(file)).toBe(ENCRYPTED)
  })

  it("refuses a file with an EncryptedSummary stream", async () => {
    // Rename the "\x05SummaryInformation" directory entry to "EncryptedSummary".
    const old = "\x05SummaryInformation"
    const find = new Uint8Array(old.length * 2)
    for (let i = 0; i < old.length; i++) find[2 * i] = old.charCodeAt(i)
    const file = sample.slice()
    let entry = -1
    outer: for (let i = 0; i + find.length <= file.length; i += 128) {
      for (let k = 0; k < find.length; k++) if (file[i + k] !== find[k]) continue outer
      entry = i
    }
    expect(entry).toBeGreaterThan(0)
    const name = "EncryptedSummary"
    file.fill(0, entry, entry + 64)
    for (let i = 0; i < name.length; i++) file[entry + 2 * i] = name.charCodeAt(i)
    file[entry + 0x40] = (name.length + 1) * 2
    file[entry + 0x41] = 0
    expect(openCompoundFile(file).has("EncryptedSummary")).toBe(true)
    expect(await fails(file)).toBe(ENCRYPTED)
  })
})

describe("extractPpt on damaged files (every length and offset comes from the file)", () => {
  it("throws when the user edit chain loops", async () => {
    // UserEditAtom.offsetLastEdit (data +8) pointing at the atom itself.
    const file = patched("PowerPoint Document", editAt + 8 + 8, le32(editAt))
    expect(String(await fails(file))).toMatch(/damaged \(the edit chain loops\)/)
  })

  it("throws when the current edit offset is outside the stream", async () => {
    const file = patched("Current User", 16, le32(0x7ffffff0))
    expect(String(await fails(file))).toMatch(/damaged \(.*outside the document stream\)/)
  })

  it("throws when the persist directory offset is outside the stream", async () => {
    const file = patched("PowerPoint Document", editAt + 8 + 12, le32(doc.length + 100))
    expect(String(await fails(file))).toMatch(/damaged \(.*outside the document stream\)/)
  })

  it("throws when a persist directory entry claims more offsets than its record holds", async () => {
    const dirAt = u32(doc, editAt + 8 + 12)
    const first = u32(doc, dirAt + 8)
    const file = patched("PowerPoint Document", dirAt + 8, le32((first & 0xfffff) | (0xfff << 20)))
    expect(String(await fails(file))).toMatch(/damaged \(a persist directory entry is longer than its record\)/)
  })

  it("throws when a slide names a persist id the directory does not have", async () => {
    const persist = records(doc, slideList.at + 8, slideList.at + 8 + slideList.len).find((r) => r.type === 0x03f3)!
    const file = patched("PowerPoint Document", persist.at + 8, le32(0xffff0))
    expect(String(await fails(file))).toMatch(/damaged \(a slide names persist id 1048560, which is not in the persist directory\)/)
  })

  it("throws when a record is longer than its parent", async () => {
    const drawing = records(doc, slides[0].at + 8, slides[0].at + 8 + slides[0].len).find((r) => r.type === 0x040c)!
    const file = patched("PowerPoint Document", drawing.at + 4, le32(drawing.len + 4096))
    expect(String(await fails(file))).toMatch(/damaged \(a record is longer than its container\)/)
  })

  it("throws instead of recursing without end on deeply nested containers", async () => {
    // Fill slide 1's drawing with containers nested one inside the next.
    const drawing = records(doc, slides[0].at + 8, slides[0].at + 8 + slides[0].len).find((r) => r.type === 0x040c)!
    const nest = new Uint8Array(drawing.len)
    for (let i = 0; i + 8 <= nest.length; i += 8) {
      nest.set([0x0f, 0x00, 0x03, 0xf0], i) // OfficeArtSpgrContainer, ver 0xF
      nest.set(le32(nest.length - i - 8), i + 4)
    }
    expect(nest.length / 8).toBeGreaterThan(64)
    const file = patched("PowerPoint Document", drawing.at + 8, nest)
    expect(String(await fails(file))).toMatch(/damaged \(records are nested too deeply\)/)
  })
})
