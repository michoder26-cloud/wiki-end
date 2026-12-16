// PowerPoint 97-2003 (.ppt) text. The oracle: sample.ppt and sample.pptx were saved by
// PowerPoint 2016 from ONE presentation (fixtures/legacy/README.md), so the legacy reader
// must give exactly what the PPTX reader gives for the modern copy.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { openCompoundFile } from "./cfb"
import { extractPpt } from "./ppt"
import { extractPptx } from "./pptx"
import { cfbOf, NOSTREAM } from "./test-cfb"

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

// ── hand-built files: a "PowerPoint Document" stream written record by record ──

const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
const utf16 = (s: string) => {
  const out = new Uint8Array(s.length * 2)
  for (let i = 0; i < s.length; i++) out.set([s.charCodeAt(i) & 0xff, s.charCodeAt(i) >> 8], 2 * i)
  return out
}
/** One record: header (version + instance, type, length), then `body`. */
const rec = (type: number, body: Uint8Array, inst = 0, container = false) => {
  const verInst = (inst << 4) | (container ? 0xf : 0)
  return cat(new Uint8Array([verInst & 0xff, verInst >> 8, type & 0xff, type >> 8]), le32(body.length), body)
}
const box = (type: number, kids: Uint8Array[], inst = 0) => rec(type, cat(...kids), inst, true)
const slidePersistAtom = (id: number) => rec(0x03f3, cat(le32(id), new Uint8Array(16)))
const textHeader = (textType: number) => rec(0x0f9f, le32(textType))
const textChars = (s: string) => rec(0x0fa0, utf16(s))
const outlineRef = (index: number) => rec(0x0f9e, le32(index))
/** A slide whose drawing has one text box (OfficeArtClientTextbox) per entry of `boxes`. */
const slideRecord = (...boxes: Uint8Array[][]) =>
  box(0x03ee, [box(0x040c, [box(0xf002, [box(0xf003, boxes.map((k) => box(0xf004, [box(0xf00d, k)])))])])])

/** PersistDirectoryAtom: ids first, first + 1, … at `offsets` (split in runs of at most 4095). */
const persistDir = (first: number, offsets: number[]) => {
  const parts: Uint8Array[] = []
  for (let k = 0; k < offsets.length; k += 0xfff) {
    const run = offsets.slice(k, k + 0xfff)
    parts.push(le32((first + k) | (run.length << 20)), ...run.map(le32))
  }
  return rec(0x1772, cat(...parts))
}
/** UserEditAtom: the previous edit (0 = none), its persist directory, the document's persist id 1. */
const userEdit = (lastEdit: number, dirAt: number) =>
  rec(0x0ff5, cat(le32(0), le32(0x03000000), le32(lastEdit), le32(dirAt), le32(1), le32(0), le32(0)))

/** A .ppt holding only the given stream (no Current User: the reader takes the last user edit). */
const pptFile = (stream: Uint8Array) =>
  cfbOf([
    { name: "Root Entry", type: 5, child: 1 },
    { name: "PowerPoint Document", type: 2, data: stream, left: NOSTREAM, right: NOSTREAM },
  ])

/**
 * DocumentContainer (its SlideListWithText holds `list`), then `slides`; persist id 1 is
 * the document, ids 2, 3, … the slides. Returns the stream so far and the offsets.
 */
function pptBody(list: Uint8Array[], slides: Uint8Array[]) {
  const document = box(0x03e8, [box(0x0ff0, list, 0)])
  const slideAt: number[] = []
  let at = document.length
  for (const s of slides) {
    slideAt.push(at)
    at += s.length
  }
  return { body: cat(document, ...slides), offsets: [0, ...slideAt] }
}
/** A whole file with one edit and one persist directory. */
function pptOf(list: Uint8Array[], slides: Uint8Array[], offsets?: (o: number[]) => number[]): Uint8Array {
  const { body, offsets: o } = pptBody(list, slides)
  const dir = persistDir(1, offsets ? offsets(o) : o)
  return pptFile(cat(body, dir, userEdit(0, body.length)))
}

const timed = async (bytes: Uint8Array) => {
  const t0 = performance.now()
  let out: unknown
  try {
    out = await extractPpt(bytes, "hostile.ppt")
  } catch (e) {
    out = e
  }
  return { out, ms: performance.now() - t0 }
}

describe("extractPpt on hand-built files", () => {
  it("reads a hand-built file (the builder makes what the reader expects)", async () => {
    const file = pptOf([slidePersistAtom(2)], [slideRecord([textHeader(0), textChars("Hello")], [textHeader(1), textChars("World")])])
    expect(await extractPpt(file, "x.ppt")).toBe("## Slide 1\n\n**Hello**\n\n- World\n\n")
  })

  it("outputs a slide listed many times in the slide list only once", async () => {
    const big = "x".repeat(2000)
    const list = Array.from({ length: 20_000 }, () => slidePersistAtom(2))
    const { out, ms } = await timed(pptOf(list, [slideRecord([textHeader(0), textChars(big)])]))
    expect(String(out).length).toBeLessThan(3000)
    expect(out).toBe(`## Slide 1\n\n**${big}**\n\n\n`)
    expect(ms).toBeLessThan(1000)
  })

  it("outputs a slide named by several persist ids (all at one offset) only once", async () => {
    const big = "y".repeat(2000)
    const list = Array.from({ length: 4000 }, (_, i) => slidePersistAtom(2 + i))
    // ids 2 … 4001 all point at the one slide record
    const file = pptOf(list, [slideRecord([textHeader(0), textChars(big)])], (o) => [o[0], ...list.map(() => o[1])])
    const { out, ms } = await timed(file)
    expect(String(out).length).toBeLessThan(3000)
    expect(out).toBe(`## Slide 1\n\n**${big}**\n\n\n`)
    expect(ms).toBeLessThan(1000)
  })

  it("reads a persist directory shared by many user edits once", async () => {
    const { body, offsets } = pptBody([slidePersistAtom(2)], [slideRecord([textHeader(0), textChars("Shared")])])
    // ids 1, 2 are the document and the slide; then 100,000 more entries.
    const dir = persistDir(1, [...offsets, ...Array.from({ length: 100_000 }, () => 0)])
    const edits: Uint8Array[] = []
    let at = body.length + dir.length
    for (let k = 0; k < 2000; k++) {
      edits.push(userEdit(k === 0 ? 0 : at - 36, body.length))
      at += 36
    }
    const { out, ms } = await timed(pptFile(cat(body, dir, ...edits)))
    expect(out).toBe("## Slide 1\n\n**Shared**\n\n\n")
    expect(ms).toBeLessThan(1000)
  })

  it("lets the newest edit's persist directory win, also when an older edit shares it", async () => {
    const { body, offsets } = pptBody([slidePersistAtom(2)], [slideRecord([textHeader(0), textChars("Old")]), slideRecord([textHeader(0), textChars("New")])])
    const oldDir = persistDir(1, [offsets[0], offsets[1]])
    const newDir = persistDir(2, [offsets[2]])
    const oldAt = body.length
    const newAt = oldAt + oldDir.length
    const e1 = newAt + newDir.length // oldest: the new directory
    const e2 = e1 + 36 // then the old one
    const e3 = e2 + 36 // newest: the new directory again
    const stream = cat(body, oldDir, newDir, userEdit(0, newAt), userEdit(e1, oldAt), userEdit(e2, newAt))
    expect(e3).toBe(stream.length - 36)
    expect(await extractPpt(pptFile(stream), "x.ppt")).toBe("## Slide 1\n\n**New**\n\n\n")
  })

  it("counts OutlineTextRefAtom indexes by TextHeaderAtom, also for headers without a text atom", async () => {
    // The slide list holds three texts: an empty one (header only), "Alpha", "Beta".
    const list = [slidePersistAtom(2), textHeader(4), textHeader(4), textChars("Alpha"), textHeader(4), textChars("Beta")]
    const slide = slideRecord([outlineRef(1)], [outlineRef(2)])
    expect(await extractPpt(pptOf(list, [slide]), "x.ppt")).toBe("## Slide 1\n\n**Alpha**\n\n- Beta\n\n")
  })

  it("takes the first title that has text as the slide title, not an empty title placeholder", async () => {
    const slide = slideRecord([textHeader(4), textChars("Body")], [textHeader(0)], [textHeader(6), textChars("Centered title")])
    expect(await extractPpt(pptOf([slidePersistAtom(2)], [slide]), "x.ppt")).toBe("## Slide 1\n\n**Centered title**\n\n- Body\n\n")
  })
})
