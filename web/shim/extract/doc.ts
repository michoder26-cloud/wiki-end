/**
 * Word 97-2003 (.doc, [MS-DOC]) → Markdown in the shape the DOCX reader gives:
 * paragraphs separated by a blank line, built-in heading styles as "#"
 * headings, tables as GFM tables (first row header, "|" escaped).
 *
 * Only the main document text is read (CP 0 .. ccpText): headers, footers,
 * footnotes, comments and text boxes live in later CP ranges and are left out,
 * as are character formats (bold / italic) and list numbering. Text deleted
 * with tracked changes (sprmCFRMarkDel in the CHPX pages) is left out, like
 * w:delText in the DOCX reader; tracked insertions are ordinary text.
 *
 * The text is rebuilt from the piece table in the CLX of the table stream:
 * each piece is a run of characters, 8-bit Windows-1252 ("compressed") or
 * UTF-16LE, somewhere in the WordDocument stream. Paragraph properties (in a
 * table, row end, style) come from the PAPX pages, and are optional: when they
 * are damaged the text is still read, tables then by a cell-mark guess.
 *
 * Everything that comes from the file (offsets, counts, sizes) is checked
 * against the data before use, so a damaged or hostile file throws a plain
 * string, like the other extractors, instead of looping or allocating
 * more than the file holds.
 */
import { openCompoundFile } from "./cfb"
import { decodeCp1252 } from "./cp1252"
import { MAX_RANGE_CELLS } from "./sheet"

const ENCRYPTED = "Encrypted or password-protected documents are not supported"
const NO_TEXT = "[Document: no extractable text found in .doc file]"
const damaged = (why: string) => `The Word 97-2003 document is damaged (${why}).`

const WORD_IDENT = 0xa5ec
const F_ENCRYPTED = 0x0100
const F_WHICH_TBL_STM = 0x0200
const FKP_SIZE = 512

// sprms (paragraph properties) that shape the output
const SPRM_P_F_IN_TABLE = 0x2416
const SPRM_P_F_TTP = 0x2417
const SPRM_P_ITAP = 0x6649
const SPRM_P_CHG_TABS = 0xc615
const SPRM_T_DEF_TABLE = 0xd608
// sprm (character property): the text is a tracked deletion
const SPRM_C_F_RMARK_DEL = 0x0800

interface Bytes {
  data: Uint8Array
  u8(at: number): number
  u16(at: number): number
  i16(at: number): number
  u32(at: number): number
  i32(at: number): number
}

function bytesOf(data: Uint8Array): Bytes {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    data,
    u8: (at) => data[at],
    u16: (at) => view.getUint16(at, true),
    i16: (at) => view.getInt16(at, true),
    u32: (at) => view.getUint32(at, true),
    i32: (at) => view.getInt32(at, true),
  }
}

/** True when [at, at + size) lies inside a buffer of `length` bytes. */
const inside = (at: number, size: number, length: number) => at >= 0 && size >= 0 && at <= length && size <= length - at

// ── FIB ──

interface Fib {
  whichTable: "0Table" | "1Table"
  ccpText: number
  fcClx: number
  lcbClx: number
  fcPlcfBteChpx: number
  lcbPlcfBteChpx: number
  fcPlcfBtePapx: number
  lcbPlcfBtePapx: number
  fcStshf: number
  lcbStshf: number
}

function readFib(word: Bytes): Fib {
  const len = word.data.length
  if (len < 34 || word.u16(0) !== WORD_IDENT) throw "This is not a Word 97-2003 document (no Word file header)."
  const flags = word.u16(0x0a)
  // fObfuscated (0x8000) only says which kind of encryption; [MS-DOC] ignores it without fEncrypted.
  if (flags & F_ENCRYPTED) throw ENCRYPTED
  // Word 97 writes nFib 0xC1; Word 6.0 / 95 (0x65-0x69) use an older FIB layout.
  if (word.u16(2) < 0xc0) throw "Word 6.0/95 documents are not supported; save the file in a newer Word format."

  const cut = damaged("the file information block is cut off")
  const csw = word.u16(32)
  const cslwAt = 34 + csw * 2
  if (!inside(cslwAt, 2, len)) throw cut
  const cslw = word.u16(cslwAt)
  const lw = cslwAt + 2
  if (cslw < 4 || !inside(lw, cslw * 4 + 2, len)) throw cut
  const cbRgFcLcb = word.u16(lw + cslw * 4)
  const rg = lw + cslw * 4 + 2
  // fcClx / lcbClx are entries 66 and 67: 34 of the 64-bit pairs are needed.
  if (cbRgFcLcb < 34 || !inside(rg, 68 * 4, len)) throw cut
  const entry = (i: number) => word.u32(rg + i * 4)
  return {
    whichTable: flags & F_WHICH_TBL_STM ? "1Table" : "0Table",
    ccpText: word.i32(lw + 12),
    fcStshf: entry(2),
    lcbStshf: entry(3),
    fcPlcfBteChpx: entry(24),
    lcbPlcfBteChpx: entry(25),
    fcPlcfBtePapx: entry(26),
    lcbPlcfBtePapx: entry(27),
    fcClx: entry(66),
    lcbClx: entry(67),
  }
}

// ── piece table ──

interface Piece {
  cpStart: number
  cpEnd: number
  /** Byte offset of the piece's first character in WordDocument. */
  at: number
  compressed: boolean
}

function readPieces(table: Bytes, fib: Fib, wordLength: number): Piece[] {
  if (!inside(fib.fcClx, fib.lcbClx, table.data.length)) throw damaged("the piece table is outside the table stream")
  const end = fib.fcClx + fib.lcbClx
  let at = fib.fcClx
  // Prc entries: clxt 0x01, a signed 16-bit size, then that many bytes of sprms.
  while (at < end && table.u8(at) === 0x01) {
    if (at + 3 > end) throw damaged("a property modifier runs past the piece table")
    const cb = table.i16(at + 1)
    if (cb < 0 || at + 3 + cb > end) throw damaged("a property modifier runs past the piece table")
    at += 3 + cb
  }
  if (at >= end || table.u8(at) !== 0x02) throw damaged("no piece table")
  if (at + 5 > end) throw damaged("the piece table is larger than the CLX")
  const lcb = table.u32(at + 1)
  // PlcPcd: n + 1 CPs (4 bytes each) and n piece descriptors (8 bytes each).
  if (lcb < 16 || (lcb - 4) % 12 !== 0) throw damaged("the piece table size does not fit whole pieces")
  if (lcb > end - at - 5) throw damaged("the piece table is larger than the CLX")
  const plc = at + 5
  const n = (lcb - 4) / 12
  const pieces: Piece[] = []
  for (let i = 0; i < n; i++) {
    const cpStart = table.u32(plc + 4 * i)
    const cpEnd = table.u32(plc + 4 * (i + 1))
    if (cpEnd < cpStart) throw damaged("the piece positions go backwards")
    const raw = table.u32(plc + 4 * (n + 1) + 8 * i + 2)
    const compressed = (raw & 0x40000000) !== 0
    const fc = raw & 0x3fffffff
    const byteAt = compressed ? Math.floor(fc / 2) : fc
    const chars = cpEnd - cpStart
    if (!inside(byteAt, compressed ? chars : chars * 2, wordLength)) throw damaged("a piece points outside the text")
    pieces.push({ cpStart, cpEnd, at: byteAt, compressed })
  }
  return pieces
}

// ── styles (STSH): which istd is a heading, and its level ──

function headingLevels(table: Bytes, fib: Fib): Map<number, number> {
  const levels = new Map<number, number>()
  const len = table.data.length
  if (fib.lcbStshf < 2 || !inside(fib.fcStshf, fib.lcbStshf, len)) return levels
  const end = fib.fcStshf + fib.lcbStshf
  const cbStshi = table.u16(fib.fcStshf)
  const stshi = fib.fcStshf + 2
  if (cbStshi < 4 || stshi + cbStshi > end) return levels
  const cstd = table.u16(stshi)
  const cbBase = table.u16(stshi + 2)
  let p = stshi + cbStshi
  for (let istd = 0; istd < cstd && p + 2 <= end; istd++) {
    const cbStd = table.u16(p)
    const std = p + 2
    p = std + cbStd
    if (cbStd < 4 || p > end) continue
    const sti = table.u16(std) & 0x0fff
    const kind = table.u16(std + 2) & 0x000f
    if (kind !== 1) continue // paragraph styles only
    let name = ""
    const nameAt = std + cbBase
    if (cbBase >= 4 && nameAt + 2 <= p) {
      const cch = table.u16(nameAt)
      for (let i = 0; i < cch && nameAt + 2 + 2 * i + 2 <= p; i++) name += String.fromCharCode(table.u16(nameAt + 2 + 2 * i))
    }
    // Same rule as the DOCX reader (style contains "Heading"/"heading", level = first digit),
    // with the built-in heading 1-9 identifiers for files whose names are missing.
    if (sti >= 1 && sti <= 9) levels.set(istd, sti)
    else if (name.includes("Heading") || name.includes("heading")) {
      const digit = /[0-9]/.exec(name)
      levels.set(istd, digit ? Number(digit[0]) : 1)
    }
  }
  return levels
}

// ── paragraph properties (PAPX pages) ──

interface Pap {
  istd: number
  inTable: boolean
  rowEnd: boolean
}

/** A run of an FKP page: its page offset, its index, and the bOffset byte stored for it. */
interface FkpRun {
  page: number
  index: number
  bOffset: number
}

/**
 * Finds the FKP run (paragraph or character run) that holds byte offset `fc` of
 * WordDocument, through a PlcfBte (fc / lcb from the FIB) and the 512-byte FKP
 * page it names. `entry` is the size of each run's entry after rgfc: 13 for PAPX
 * (BxPap), 1 for CHPX. Null when the data does not cover `fc` or is damaged.
 */
function fkpRuns(word: Bytes, table: Bytes, fcPlc: number, lcb: number, entry: number): (fc: number) => FkpRun | null {
  if (lcb < 12 || (lcb - 4) % 8 !== 0 || !inside(fcPlc, lcb, table.data.length)) return () => null
  const n = (lcb - 4) / 8
  const fcAt = (i: number) => table.u32(fcPlc + 4 * i)
  const pnAt = (i: number) => table.u32(fcPlc + 4 * (n + 1) + 4 * i) & 0x3fffff

  const runInPage = (pn: number, fc: number): FkpRun | null => {
    const page = pn * FKP_SIZE
    if (!inside(page, FKP_SIZE, word.data.length)) return null
    const crun = word.u8(page + FKP_SIZE - 1)
    if (crun === 0 || 4 * (crun + 1) + entry * crun > FKP_SIZE - 1) return null
    // rgfc: crun + 1 ascending FCs; run j covers [rgfc[j], rgfc[j+1]).
    let lo = 0
    let hi = crun - 1
    if (fc < word.u32(page) || fc >= word.u32(page + 4 * crun)) return null
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (word.u32(page + 4 * mid) <= fc) lo = mid
      else hi = mid - 1
    }
    return { page, index: lo, bOffset: word.u8(page + 4 * (crun + 1) + entry * lo) }
  }

  return (fc) => {
    if (fc < fcAt(0) || fc >= fcAt(n)) return null
    let lo = 0
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (fcAt(mid) <= fc) lo = mid
      else hi = mid - 1
    }
    return runInPage(pnAt(lo), fc)
  }
}

/**
 * Looks up the paragraph properties at a byte offset of WordDocument, or null
 * when the PAPX data does not cover it or is damaged (never throws).
 */
function paragraphProps(word: Bytes, table: Bytes, fib: Fib): (fc: number) => Pap | null {
  const runAt = fkpRuns(word, table, fib.fcPlcfBtePapx, fib.lcbPlcfBtePapx, 13)
  const cache = new Map<string, Pap | null>()
  return (fc) => {
    const run = runAt(fc)
    if (!run) return null
    const key = `${run.page}:${run.index}`
    if (cache.has(key)) return cache.get(key)!
    const pap = parsePapx(word, run.page, run.bOffset)
    cache.set(key, pap)
    return pap
  }
}

/**
 * Whether the character at a byte offset of WordDocument is a tracked deletion
 * (sprmCFRMarkDel in its CHPX); false when the CHPX data does not cover it or is
 * damaged (never throws).
 */
function deletedText(word: Bytes, table: Bytes, fib: Fib): (fc: number) => boolean {
  const runAt = fkpRuns(word, table, fib.fcPlcfBteChpx, fib.lcbPlcfBteChpx, 1)
  const cache = new Map<number, boolean>()
  return (fc) => {
    const run = runAt(fc)
    if (!run || run.bOffset === 0) return false
    const key = run.page + run.index // pages are 512 apart, a page has under 256 runs
    let deleted = cache.get(key)
    if (deleted === undefined) {
      deleted = chpxDeletes(word, run.page, run.bOffset)
      cache.set(key, deleted)
    }
    return deleted
  }
}

function chpxDeletes(word: Bytes, page: number, bOffset: number): boolean {
  const pageEnd = page + FKP_SIZE - 1
  const off = page + 2 * bOffset
  if (off >= pageEnd) return false
  const start = off + 1
  const end = start + word.u8(off)
  if (end > pageEnd) return false
  let deleted = false
  forEachSprm(word, start, end, (sprm, p) => {
    // A Bool8 / ToggleOperand: 1 and 0x81 (the opposite of the style, which never deletes) mean deleted.
    if (sprm === SPRM_C_F_RMARK_DEL) deleted = (word.u8(p) & 0x7f) === 1
  })
  return deleted
}

/**
 * Calls `fn` with each sprm of the grpprl [start, end) and where its operand starts;
 * stops at the first one whose operand would run past `end`.
 */
function forEachSprm(word: Bytes, start: number, end: number, fn: (sprm: number, operandAt: number) => void): void {
  let p = start
  while (p + 2 <= end) {
    const sprm = word.u16(p)
    p += 2
    let operand: number
    switch (sprm >> 13) {
      case 0:
      case 1:
        operand = 1
        break
      case 2:
      case 4:
      case 5:
        operand = 2
        break
      case 3:
        operand = 4
        break
      case 7:
        operand = 3
        break
      default:
        if (p >= end) return
        if (sprm === SPRM_T_DEF_TABLE) {
          if (p + 2 > end) return
          operand = word.u16(p) + 1
        } else if (sprm === SPRM_P_CHG_TABS && word.u8(p) === 255) {
          return // the long form of tab changes; nothing after it matters here
        } else {
          operand = word.u8(p) + 1
        }
    }
    if (p + operand > end) return
    fn(sprm, p)
    p += operand
  }
}

function parsePapx(word: Bytes, page: number, bOffset: number): Pap | null {
  const pap: Pap = { istd: 0, inTable: false, rowEnd: false }
  if (bOffset === 0) return pap // no properties stored: Normal style, not in a table
  const pageEnd = page + FKP_SIZE - 1
  const off = page + 2 * bOffset
  if (off >= pageEnd) return null
  const cb = word.u8(off)
  let start: number
  let size: number
  if (cb !== 0) {
    start = off + 1
    size = 2 * cb - 1
  } else {
    if (off + 1 >= pageEnd) return null
    start = off + 2
    size = 2 * word.u8(off + 1)
  }
  if (size < 2 || start + size > pageEnd) return null
  pap.istd = word.u16(start)
  forEachSprm(word, start + 2, start + size, (sprm, p) => {
    if (sprm === SPRM_P_F_IN_TABLE) pap.inTable = word.u8(p) !== 0
    else if (sprm === SPRM_P_F_TTP) pap.rowEnd = word.u8(p) !== 0
    else if (sprm === SPRM_P_ITAP && word.u32(p) > 0) pap.inTable = true
  })
  return pap
}

// ── Markdown ──

/**
 * Every row is padded to the widest one, so a few characters (one wide row, many
 * one-cell rows) could ask for rows × columns cells. Like a spreadsheet's used range,
 * that is capped at MAX_RANGE_CELLS, for one table and for all tables together.
 */
function tableMarkdown(rows: string[][], budget: { cells: number }): string {
  if (!rows.length) return ""
  let maxCols = 0
  for (const r of rows) maxCols = Math.max(maxCols, r.length)
  const cells = rows.length * maxCols
  if (cells > MAX_RANGE_CELLS) throw `A table in the Word 97-2003 document is too large (${rows.length} × ${maxCols} cells).`
  if (cells > budget.cells) throw `The tables in the Word 97-2003 document are too large (more than ${MAX_RANGE_CELLS} cells together).`
  budget.cells -= cells
  let out = ""
  rows.forEach((row, i) => {
    const padded = row.map((c) => c.split("|").join("\\|"))
    while (padded.length < maxCols) padded.push("")
    out += `| ${padded.join(" | ")} |\n`
    if (i === 0) out += `|${" --- |".repeat(maxCols)}\n`
  })
  return out + "\n"
}

function decodeUtf16(data: Uint8Array): string {
  const units = data.length >> 1
  let out = ""
  for (let first = 0; first < units; first += 0x2000) {
    const codes = new Array<number>(Math.min(0x2000, units - first))
    for (let k = 0; k < codes.length; k++) {
      const j = 2 * (first + k)
      codes[k] = data[j] | (data[j + 1] << 8)
    }
    out += String.fromCharCode(...codes)
  }
  return out
}

export async function extractDoc(bytes: Uint8Array, _path: string): Promise<string> {
  const cfb = openCompoundFile(bytes)
  const word = bytesOf(cfb.read("WordDocument"))
  const fib = readFib(word)
  const table = bytesOf(cfb.read(fib.whichTable))
  const pieces = readPieces(table, fib, word.data.length)

  if (fib.ccpText < 0) throw damaged("the text length is negative")
  const lastCp = pieces.length ? pieces[pieces.length - 1].cpEnd : 0
  if (fib.ccpText > lastCp) throw damaged("the text is longer than the piece table")
  // Every character takes at least one byte of WordDocument; more means pieces reuse bytes.
  if (fib.ccpText > word.data.length) throw damaged("the text is longer than the WordDocument stream")

  const papAt = paragraphProps(word, table, fib)
  const deletedAt = deletedText(word, table, fib)
  const headings = headingLevels(table, fib)

  let out = ""
  let para = ""
  let cellParts: string[] = []
  let row: string[] = []
  let rows: string[][] = []
  let lastMarkWasCell = false
  // Fields: 0x13 code 0x14 result 0x15. A frame is "hidden" while in its code part.
  const fieldInResult: boolean[] = []
  let hiddenFrames = 0
  const tableCells = { cells: MAX_RANGE_CELLS }

  const flushTable = () => {
    if (cellParts.length) {
      row.push(cellText())
      cellParts = []
    }
    if (row.length) rows.push(row)
    out += tableMarkdown(rows, tableCells)
    rows = []
    row = []
  }
  const cellText = () => cellParts.join(" ").replace(/\s+/g, " ").trim()
  const endParagraph = (pap: Pap | null) => {
    const text = para.trim()
    para = ""
    if (!text) return
    const level = pap ? headings.get(pap.istd) : undefined
    out += level ? `${"#".repeat(level)} ${text}\n\n` : `${text}\n\n`
  }

  for (const piece of pieces) {
    if (piece.cpStart >= fib.ccpText) break
    const count = Math.min(piece.cpEnd, fib.ccpText) - piece.cpStart
    const step = piece.compressed ? 1 : 2
    const raw = word.data.subarray(piece.at, piece.at + count * step)
    const text = piece.compressed ? decodeCp1252(raw) : decodeUtf16(raw)
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i)
      const fc = piece.at + i * step
      switch (ch) {
        case 0x0d: {
          const pap = papAt(fc)
          if (pap?.inTable) {
            cellParts.push(para)
            para = ""
          } else {
            if (rows.length || row.length || cellParts.length) flushTable()
            endParagraph(pap)
          }
          lastMarkWasCell = false
          break
        }
        case 0x07: {
          const pap = papAt(fc)
          // Without paragraph properties: a mark right after a cell mark, with nothing between, ends the row.
          const rowEnd = pap ? pap.rowEnd : lastMarkWasCell && !para.trim() && !cellParts.length
          if (rowEnd) {
            if (cellParts.length) row.push(cellText())
            rows.push(row)
            row = []
            cellParts = []
            para = ""
            lastMarkWasCell = false
          } else {
            cellParts.push(para)
            para = ""
            row.push(cellText())
            cellParts = []
            lastMarkWasCell = true
          }
          break
        }
        case 0x0c: // page or section break
        case 0x0e: {
          // column break
          const pap = papAt(fc)
          if (pap?.inTable) para += " "
          else {
            if (rows.length || row.length || cellParts.length) flushTable()
            endParagraph(pap)
          }
          break
        }
        case 0x13:
          fieldInResult.push(false)
          hiddenFrames++
          break
        case 0x14:
          if (fieldInResult.length && !fieldInResult[fieldInResult.length - 1]) {
            fieldInResult[fieldInResult.length - 1] = true
            hiddenFrames--
          }
          break
        case 0x15:
          if (fieldInResult.length && !fieldInResult.pop()) hiddenFrames--
          break
        default: {
          // Only text is dropped from a tracked deletion: paragraph, cell and field marks keep
          // the structure, as the DOCX reader keeps a w:p whose mark is deleted.
          if (hiddenFrames > 0 || deletedAt(fc)) break
          if (ch === 0x0b) para += "\n" // line break
          else if (ch === 0x09) para += "\t"
          else if (ch === 0x1e) para += "-" // non-breaking hyphen
          else if (ch >= 0x20) para += text[i]
          // 0x1F optional hyphen, 0x01 / 0x08 picture and drawing anchors, other controls: dropped
        }
      }
    }
  }
  if (rows.length || row.length || cellParts.length) flushTable()
  endParagraph(null)
  return out.trim() ? out : NO_TEXT
}
