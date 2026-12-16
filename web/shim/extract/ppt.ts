/**
 * PowerPoint 97-2003 (.ppt / .pps / .pot, [MS-PPT]) → Markdown in the same shape as
 * extractPptx: "## Slide N", the first paragraph as **title**, the others as "- text".
 *
 * The "PowerPoint Document" stream is a list of records (8-byte header: version and
 * instance, type, length). "Current User" names the newest UserEditAtom; the edits
 * chain back through offsetLastEdit, and each one brings a PersistDirectoryAtom that
 * maps persist ids to stream offsets (newer edits win). The DocumentContainer's
 * SlideListWithText (instance 0) lists the slides in order, each by persist id. A
 * slide's text sits in its drawing (OfficeArtClientTextbox), or for older writers in
 * the SlideListWithText itself, referenced from the drawing by OutlineTextRefAtom.
 * Masters, layouts and notes are other lists, so their placeholder text never shows.
 *
 * Every offset and length comes from the file, so each is checked: a record never
 * reaches past its parent, recursion stops at MAX_DEPTH, the edit chain may not loop.
 * Errors are plain strings, like the other extractors.
 */
import { openCompoundFile } from "./cfb"
import { decodeCp1252 } from "./cp1252"

const RT_DOCUMENT = 0x03e8
const RT_SLIDE = 0x03ee
const RT_SLIDE_PERSIST_ATOM = 0x03f3
const RT_PPDRAWING = 0x040c
const RT_OUTLINE_TEXT_REF_ATOM = 0x0f9e
const RT_TEXT_HEADER_ATOM = 0x0f9f
const RT_TEXT_CHARS_ATOM = 0x0fa0
const RT_TEXT_BYTES_ATOM = 0x0fa8
const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0
const RT_USER_EDIT_ATOM = 0x0ff5
const RT_CURRENT_USER_ATOM = 0x0ff6
const RT_PERSIST_DIRECTORY_ATOM = 0x1772
const RT_CRYPT_SESSION10_CONTAINER = 0x2f14
const RT_CLIENT_TEXTBOX = 0xf00d

const TOKEN_ENCRYPTED = 0xf3d1c4df
/** TextHeaderAtom.textType: Tx_TYPE_TITLE and Tx_TYPE_CENTERTITLE. */
const TITLE_TYPES = new Set([0, 6])
/** Real drawings nest a few levels (groups add one each); far below this. */
const MAX_DEPTH = 32

const ENCRYPTED = "Encrypted or password-protected documents are not supported"
const damaged = (why: string) => `The PowerPoint 97-2003 file is damaged (${why}).`

interface Rec {
  type: number
  inst: number
  /** Version 0xF marks a container: its data is more records. */
  container: boolean
  /** Where the header starts, where the data starts and ends. */
  at: number
  start: number
  end: number
}

interface Text {
  type: number
  text: string
}

export async function extractPpt(bytes: Uint8Array, _path: string): Promise<string> {
  const cfb = openCompoundFile(bytes)
  if (cfb.has("EncryptedSummary")) throw ENCRYPTED
  if (!cfb.has("PowerPoint Document")) throw "This is not a PowerPoint 97-2003 file (no 'PowerPoint Document' stream)."
  const doc = cfb.read("PowerPoint Document")
  const view = new DataView(doc.buffer, doc.byteOffset, doc.byteLength)
  const u32 = (at: number) => view.getUint32(at, true)

  /** The record whose header starts at `at`, which must lie inside [`at`, `end`). */
  const recordAt = (at: number, end: number): Rec => {
    if (at + 8 > end) throw damaged("a record header runs past its container")
    const verInst = view.getUint16(at, true)
    const start = at + 8
    const len = u32(at + 4)
    if (len > end - start) throw damaged("a record is longer than its container")
    return { type: view.getUint16(at + 2, true), inst: verInst >> 4, container: (verInst & 0xf) === 0xf, at, start, end: start + len }
  }
  /** A top-level record named by an offset from the file. */
  const topRecord = (offset: number, what: string): Rec => {
    if (offset >= doc.length) throw damaged(`${what} points outside the document stream`)
    return recordAt(offset, doc.length)
  }
  /** The records directly inside `parent`; each one is at least 8 bytes, so this ends. */
  const children = (parent: Rec): Rec[] => {
    const out: Rec[] = []
    for (let at = parent.start; parent.end - at >= 8; ) {
      const r = recordAt(at, parent.end)
      out.push(r)
      at = r.end
    }
    return out
  }

  // ── the newest edit: from Current User, or (no such stream) the last one in the stream ──
  let editAt = -1
  if (cfb.has("Current User")) {
    const cu = cfb.read("Current User")
    if (cu.length < 20) throw damaged("the Current User stream is too short")
    const cuView = new DataView(cu.buffer, cu.byteOffset, cu.byteLength)
    if (cuView.getUint16(2, true) !== RT_CURRENT_USER_ATOM) throw damaged("no CurrentUserAtom")
    if (cuView.getUint32(12, true) === TOKEN_ENCRYPTED) throw ENCRYPTED
    editAt = cuView.getUint32(16, true)
  } else {
    for (let at = 0; doc.length - at >= 8; ) {
      const r = recordAt(at, doc.length)
      if (r.type === RT_USER_EDIT_ATOM) editAt = r.at
      at = r.end
    }
    if (editAt < 0) throw damaged("no user edit")
  }

  // ── follow the edit chain, newest first; the newest persist directory entry wins ──
  const persist = new Map<number, number>()
  const seenEdits = new Set<number>()
  // Many edits may share one directory; reading it again adds nothing (its ids are all set).
  const seenDirs = new Set<number>()
  let docRef = -1
  let cryptRef = -1
  for (let at = editAt; ; ) {
    if (seenEdits.has(at)) throw damaged("the edit chain loops")
    seenEdits.add(at)
    const edit = topRecord(at, "a user edit")
    if (edit.type !== RT_USER_EDIT_ATOM || edit.end - edit.start < 28) throw damaged("no user edit where one should be")
    if (docRef < 0) {
      docRef = u32(edit.start + 16)
      // encryptSessionPersistIdRef exists only in encrypted files.
      if (edit.end - edit.start >= 32) cryptRef = u32(edit.start + 28)
    }
    const dir = topRecord(u32(edit.start + 12), "a persist directory")
    if (dir.type !== RT_PERSIST_DIRECTORY_ATOM) throw damaged("no persist directory where one should be")
    for (let p = seenDirs.has(dir.at) ? dir.end : dir.start; dir.end - p >= 4; ) {
      const head = u32(p)
      const first = head & 0xfffff
      const count = head >>> 20
      p += 4
      if (count * 4 > dir.end - p) throw damaged("a persist directory entry is longer than its record")
      for (let k = 0; k < count; k++, p += 4) if (!persist.has(first + k)) persist.set(first + k, u32(p))
    }
    seenDirs.add(dir.at)
    const last = u32(edit.start + 8)
    if (last === 0) break
    at = last
  }
  const persisted = (id: number, type: number, what: string): Rec | null => {
    const offset = persist.get(id)
    if (offset === undefined) throw damaged(`${what} names persist id ${id}, which is not in the persist directory`)
    const r = topRecord(offset, what)
    return r.type === type ? r : null
  }
  if (cryptRef >= 0 && persist.has(cryptRef) && persisted(cryptRef, RT_CRYPT_SESSION10_CONTAINER, "the encryption header")) {
    throw ENCRYPTED
  }
  const document = persisted(docRef, RT_DOCUMENT, "the user edit")
  if (!document) throw damaged("the user edit does not point to the document")

  // ── the slide list: each SlidePersistAtom, then (older writers) that slide's text ──
  const slideList = children(document).find((r) => r.type === RT_SLIDE_LIST_WITH_TEXT && r.inst === 0)
  const slides: { ref: number; texts: Text[] }[] = []
  if (slideList) {
    let waiting = false
    for (const r of children(slideList)) {
      if (r.type === RT_SLIDE_PERSIST_ATOM) {
        if (r.end - r.start < 4) throw damaged("a slide entry is too short")
        slides.push({ ref: u32(r.start), texts: [] })
        waiting = false
      } else if (slides.length) {
        waiting = collectText(r, waiting, slides[slides.length - 1].texts)
      }
    }
  }

  /**
   * One text atom into `out`. Each TextHeaderAtom starts a text, empty until its chars or
   * bytes atom, which may be missing ([MS-PPT]: the text atom after a header is optional).
   * So `out` has one entry per header, which is what OutlineTextRefAtom.index counts.
   * Returns whether the last entry still waits for its text atom.
   */
  function collectText(r: Rec, waiting: boolean, out: Text[]): boolean {
    if (r.type === RT_TEXT_HEADER_ATOM) {
      out.push({ type: r.end - r.start >= 4 ? u32(r.start) : -1, text: "" })
      return true
    }
    let text: string
    if (r.type === RT_TEXT_CHARS_ATOM) text = new TextDecoder("utf-16le").decode(doc.subarray(r.start, r.start + ((r.end - r.start) & ~1)))
    else if (r.type === RT_TEXT_BYTES_ATOM) text = decodeCp1252(doc.subarray(r.start, r.end))
    else return waiting
    if (waiting) out[out.length - 1].text = text
    else out.push({ type: -1, text })
    return false
  }

  /** Texts of a slide's drawing in shape order, with OutlineTextRefAtoms resolved. */
  const drawingTexts = (slide: Rec, listed: Text[], used: Set<number>): Text[] => {
    const out: Text[] = []
    const walk = (parent: Rec, depth: number) => {
      if (depth > MAX_DEPTH) throw damaged("records are nested too deeply")
      let waiting = false
      for (const r of children(parent)) {
        if (parent.type === RT_CLIENT_TEXTBOX) {
          if (r.type === RT_OUTLINE_TEXT_REF_ATOM && r.end - r.start >= 4) {
            const index = u32(r.start)
            if (index < listed.length && !used.has(index)) {
              used.add(index)
              out.push(listed[index])
            }
          } else {
            waiting = collectText(r, waiting, out)
          }
        } else if (r.container) {
          walk(r, depth + 1)
        }
      }
    }
    for (const r of children(slide)) if (r.type === RT_PPDRAWING && r.container) walk(r, 1)
    return out
  }

  let result = ""
  let idx = 0
  // A slide listed again (same persist id, or another id at the same offset) is output once,
  // so the text can never be longer than the file's own text.
  const shown = new Set<number>()
  for (const s of slides) {
    const slide = persisted(s.ref, RT_SLIDE, "a slide")
    if (!slide) throw damaged(`slide persist id ${s.ref} is not a slide`)
    if (shown.has(slide.at)) continue
    shown.add(slide.at)
    idx++
    const used = new Set<number>()
    const texts = drawingTexts(slide, s.texts, used)
    s.texts.forEach((t, i) => used.has(i) || texts.push(t))
    // The title first, like the title placeholder that comes first in a .pptx slide.
    const title = texts.findIndex((t) => TITLE_TYPES.has(t.type) && paragraphsOf([t]).length > 0)
    if (title > 0) texts.unshift(...texts.splice(title, 1))
    const paragraphs = paragraphsOf(texts)
    result += `## Slide ${idx}\n\n`
    if (paragraphs.length) {
      result += `**${paragraphs[0]}**\n\n`
      for (const para of paragraphs.slice(1)) result += `- ${para}\n`
    }
    result += "\n"
  }
  return result.trim() ? result : "[Could not extract text from PPT]"
}

/**
 * 0x0D ends a paragraph; 0x0B is a line break inside one (a space here, so words do not
 * run together). Trimmed and empty paragraphs dropped, as in extractPptx.
 */
function paragraphsOf(texts: Text[]): string[] {
  const out: string[] = []
  for (const t of texts) {
    for (const para of t.text.split("\r")) {
      const trimmed = para.split("\x0b").join(" ").trim()
      if (trimmed) out.push(trimmed)
    }
  }
  return out
}
