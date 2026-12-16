/**
 * Spreadsheets → Markdown tables, a port of `extract_spreadsheet`
 * (fs.rs:1095-1206) with calamine-style cell reading for XLSX/XLSM and ODS.
 *
 * Cell values follow calamine's `Data`: Float, Bool, Error, String,
 * DateTime (numeric cell with a date number format), DateTimeIso /
 * DurationIso (ODS dates and times, XLSX `t="d"`).
 */
import { attr, childElements, findAll, firstChild, isElement, localName, parseXml, type XmlElement } from "./xml"
import { errorText, openZip, resolveZipPath, type ZipArchive } from "./zip"

export type Cell =
  | { kind: "empty" }
  | { kind: "string"; value: string }
  | { kind: "float"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "error"; value: string }
  | { kind: "datetime"; value: number; duration: boolean; is1904: boolean }
  | { kind: "iso"; value: string }

export interface Sheet {
  name: string
  /** Sparse cells: row → col → cell. */
  cells: Map<number, Map<number, Cell>>
}

/** Hard cap on the used range we materialise (calamine has none and would just run out of memory). */
export const MAX_RANGE_CELLS = 5_000_000

// ── formatting ───────────────────────────────────────────────────────────

const TWO_POW_63 = 2 ** 63

/** Rust `format!("{:.2}", f)`: exact binary value, ties rounded half to even. */
function fixed2(f: number): string {
  const abs = Math.abs(f)
  if (abs >= 1e21) return `${f < 0 ? "-" : ""}${BigInt(abs).toString()}.00`
  const eighths = abs * 8
  if (Number.isInteger(eighths) && eighths % 2 === 1) {
    // .125 / .375 / .625 / .875: an exact tie at two decimals.
    let n = Math.floor(abs * 100)
    if (n % 2 === 1) n += 1
    const s = `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`
    return f < 0 ? `-${s}` : s
  }
  return f.toFixed(2)
}

/** Data::Float (fs.rs:1124-1130): `42` when the value equals its i64 cast, else `{:.2}`. */
export function formatFloat(f: number): string {
  if (f === TWO_POW_63) return "9223372036854775807" // `as i64` saturates
  if (Number.isInteger(f) && f >= -TWO_POW_63 && f < TWO_POW_63) return BigInt(f).toString()
  return fixed2(f)
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0")

/** `format_excel_datetime` (fs.rs:1175-1206) on calamine's ExcelDateTime. */
export function formatExcelDateTime(value: number, type: "datetime" | "duration", is1904: boolean): string {
  if (type === "duration") {
    let total = Math.round(value * 86_400_000)
    const sign = total < 0 ? "-" : ""
    total = Math.abs(total)
    const h = Math.floor(total / 3_600_000)
    const m = Math.floor((total % 3_600_000) / 60_000)
    const s = Math.floor((total % 60_000) / 1000)
    const ms = total % 1000
    return `${sign}${pad(h)}:${pad(m)}:${pad(s)}${ms ? `.${pad(ms, 3)}` : ""}`
  }
  // Excel serial → date: epoch 1899-12-30, with the fake 1900-02-29 below serial 60.
  let f = is1904 ? value + 1462 : value
  if (f < 60) f += 1
  const ms = Math.round(f * 86_400_000)
  const d = new Date(Date.UTC(1899, 11, 30) + ms)
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  const milli = d.getUTCMilliseconds()
  const timeMs = milli ? `${time}.${pad(milli, 3)}` : time
  if (Math.abs(value) < 1) return timeMs
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  if (time === "00:00:00" && !milli) return date
  return `${date} ${timeMs}`
}

function formatCell(c: Cell): string {
  switch (c.kind) {
    case "empty":
      return ""
    case "string":
    case "iso":
      return c.value
    case "float":
      return formatFloat(c.value)
    case "bool":
      return c.value ? "true" : "false"
    case "error":
      return `ERR:${c.value}`
    case "datetime":
      return formatExcelDateTime(c.value, c.duration ? "duration" : "datetime", c.is1904)
  }
}

export function sheetsToMarkdown(sheets: Sheet[], path: string): string {
  let result = ""
  for (const sheet of sheets) {
    if (sheet.cells.size === 0) continue
    let minR = Infinity
    let maxR = -Infinity
    let minC = Infinity
    let maxC = -Infinity
    for (const [r, row] of sheet.cells) {
      for (const c of row.keys()) {
        if (r < minR) minR = r
        if (r > maxR) maxR = r
        if (c < minC) minC = c
        if (c > maxC) maxC = c
      }
    }
    if (minR === Infinity) continue
    const width = maxC - minC + 1
    const height = maxR - minR + 1
    if (width * height > MAX_RANGE_CELLS) {
      throw `Failed to open spreadsheet '${path}': the used range of sheet '${sheet.name}' is too large (${height} × ${width} cells)`
    }
    if (sheets.length > 1) result += `## ${sheet.name}\n\n`
    for (let r = minR; r <= maxR; r++) {
      const row = sheet.cells.get(r)
      const cells: string[] = []
      for (let c = minC; c <= maxC; c++) {
        const cell = row?.get(c)
        cells.push((cell ? formatCell(cell) : "").split("|").join("\\|"))
      }
      result += `| ${cells.join(" | ")} |\n`
      if (r === minR) result += `|${" --- |".repeat(width)}\n`
    }
    result += "\n"
  }
  return result.trim() ? result : "[Could not extract data from spreadsheet]"
}

export function put(sheet: Sheet, r: number, c: number, cell: Cell): void {
  if (cell.kind === "empty") return
  let row = sheet.cells.get(r)
  if (!row) sheet.cells.set(r, (row = new Map()))
  row.set(c, cell)
}

// ── XLSX ─────────────────────────────────────────────────────────────────

/** calamine `builtin_format_by_id`. */
export function builtinFormat(id: number): "datetime" | "duration" | "other" {
  if ((id >= 14 && id <= 22) || id === 45 || id === 47) return "datetime"
  if (id === 46) return "duration"
  return "other"
}

/** calamine `detect_custom_number_format`: date letters outside quotes / brackets, `[h]` etc. = duration. */
export function detectCustomFormat(format: string): "datetime" | "duration" | "other" {
  let escaped = false
  let inQuote = false
  let brackets = 0
  let prev = " "
  let hms = false
  let ap = false
  for (const s of format) {
    if (escaped) escaped = false
    else if (s === "_" || s === "\\") escaped = true
    else if (inQuote) {
      if (s === '"') inQuote = false
    } else if (s === '"') inQuote = true
    else if (s === ";") return "other"
    else if (s === "[") brackets++
    else if (s === "]" && brackets === 1 && hms) return "duration"
    else if (s === "]") brackets = Math.max(0, brackets - 1)
    else if ((s === "a" || s === "A") && !ap && brackets === 0) ap = true
    else if (ap && brackets === 0 && "pm/PM".includes(s)) return "datetime"
    else if (!ap && brackets === 0 && "dmhysDMHYS".includes(s)) return "datetime"
    else if (!(hms && s.toLowerCase() === prev.toLowerCase())) hms = prev === "[" && "mhsMHS".includes(s)
    prev = s
  }
  return "other"
}

const ERROR_NAMES: Record<string, string> = {
  "#DIV/0!": "Div0",
  "#N/A": "NA",
  "#NAME?": "Name",
  "#NULL!": "Null",
  "#NUM!": "Num",
  "#REF!": "Ref",
  "#VALUE!": "Value",
  "#GETTING_DATA": "GettingData",
}

/** Text of `<t>` descendants, skipping phonetic runs (`rPh`). */
function richText(el: XmlElement): string {
  let out = ""
  const walk = (e: XmlElement) => {
    for (const c of e.children) {
      if (!isElement(c)) continue
      const ln = localName(c.name)
      if (ln === "rPh" || ln === "phoneticPr") continue
      if (ln === "t") out += c.children.filter((x): x is string => typeof x === "string").join("")
      else walk(c)
    }
  }
  walk(el)
  return out
}

function cellRef(ref: string): [number, number] | null {
  const m = /^\$?([A-Za-z]{1,3})\$?([0-9]+)$/.exec(ref)
  if (!m) return null
  let col = 0
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64)
  return [Number(m[2]) - 1, col - 1]
}

async function readXlsx(zip: ZipArchive): Promise<Sheet[]> {
  const wbXml = await zip.readText("xl/workbook.xml")
  if (wbXml === null) throw "Cannot find workbook.xml"
  const wb = parseXml(wbXml)
  const pr = findAll(wb, "workbookPr")[0]
  const d1904 = pr ? attr(pr, "date1904") : undefined
  const is1904 = d1904 === "1" || d1904 === "true"

  const rels = new Map<string, string>()
  const relsXml = await zip.readText("xl/_rels/workbook.xml.rels")
  if (relsXml !== null) {
    for (const r of findAll(parseXml(relsXml), "Relationship")) {
      const id = attr(r, "Id")
      const target = attr(r, "Target")
      if (id && target) rels.set(id, resolveZipPath("xl/workbook.xml", target))
    }
  }

  const shared: string[] = []
  const sstXml = await zip.readText("xl/sharedStrings.xml")
  if (sstXml !== null) for (const si of findAll(parseXml(sstXml), "si")) shared.push(richText(si))

  const xfFormats: ("datetime" | "duration" | "other")[] = []
  const stylesXml = await zip.readText("xl/styles.xml")
  if (stylesXml !== null) {
    const styles = parseXml(stylesXml)
    const custom = new Map<number, string>()
    for (const nf of findAll(styles, "numFmt")) custom.set(Number(attr(nf, "numFmtId")), attr(nf, "formatCode") ?? "")
    const cellXfs = findAll(styles, "cellXfs")[0]
    if (cellXfs) {
      for (const xf of childElements(cellXfs, "xf")) {
        const id = Number(attr(xf, "numFmtId") ?? "0")
        const code = custom.get(id)
        xfFormats.push(code !== undefined ? detectCustomFormat(code) : builtinFormat(id))
      }
    }
  }

  const sheets: Sheet[] = []
  const sheetEls = findAll(wb, "sheet")
  for (let i = 0; i < sheetEls.length; i++) {
    const el = sheetEls[i]
    const name = attr(el, "name") ?? `Sheet${i + 1}`
    const rid = el.attrs["r:id"] ?? attr(el, "id")
    const target = (rid && rels.get(rid)) || `xl/worksheets/sheet${i + 1}.xml`
    const sheet: Sheet = { name, cells: new Map() }
    sheets.push(sheet)
    const xml = await zip.readText(target)
    if (xml === null) continue
    let rowIdx = -1
    for (const row of findAll(parseXml(xml), "row")) {
      const rAttr = attr(row, "r")
      rowIdx = rAttr && /^[0-9]+$/.test(rAttr) ? Number(rAttr) - 1 : rowIdx + 1
      let colIdx = -1
      for (const c of childElements(row, "c")) {
        const ref = cellRef(attr(c, "r") ?? "")
        let r = rowIdx
        if (ref) [r, colIdx] = ref
        else colIdx++
        const t = attr(c, "t") ?? "n"
        let cell: Cell = { kind: "empty" }
        if (t === "inlineStr") {
          const is = firstChild(c, "is")
          if (is) cell = { kind: "string", value: richText(is) }
        } else {
          const v = firstChild(c, "v")
          if (!v) continue
          const text = v.children.filter((x): x is string => typeof x === "string").join("")
          if (t === "s") {
            const s = shared[Number(text)]
            if (s !== undefined) cell = { kind: "string", value: s }
          } else if (t === "str") cell = { kind: "string", value: text }
          else if (t === "b") cell = { kind: "bool", value: text !== "0" }
          else if (t === "e") cell = { kind: "error", value: ERROR_NAMES[text] ?? text }
          else if (t === "d") cell = { kind: "iso", value: text }
          else {
            const f = Number(text)
            if (text.trim() === "" || !Number.isFinite(f)) continue
            const fmt = xfFormats[Number(attr(c, "s") ?? "0")] ?? "other"
            cell = fmt === "other" ? { kind: "float", value: f } : { kind: "datetime", value: f, duration: fmt === "duration", is1904 }
          }
        }
        put(sheet, r, colIdx, cell)
      }
    }
  }
  return sheets
}

// ── ODS ──────────────────────────────────────────────────────────────────

function odsText(el: XmlElement): string {
  let out = ""
  for (const c of el.children) {
    if (!isElement(c)) {
      out += c
      continue
    }
    const ln = localName(c.name)
    if (ln === "s") out += " ".repeat(Math.min(Number(attr(c, "c") ?? "1") || 1, 10_000))
    else if (ln === "tab") out += "\t"
    else if (ln === "line-break") out += "\n"
    else if (ln !== "annotation") out += odsText(c)
  }
  return out
}

function odsCell(c: XmlElement): Cell {
  const type = attr(c, "value-type")
  switch (type) {
    case "float":
    case "percentage":
    case "currency": {
      const f = Number(attr(c, "value"))
      return Number.isFinite(f) ? { kind: "float", value: f } : { kind: "empty" }
    }
    case "boolean":
      return { kind: "bool", value: attr(c, "boolean-value") === "true" }
    case "date":
      return { kind: "iso", value: attr(c, "date-value") ?? "" }
    case "time":
      return { kind: "iso", value: attr(c, "time-value") ?? "" }
    case "string": {
      const ps = childElements(c, "p")
      return { kind: "string", value: ps.map(odsText).join("\n") }
    }
    default:
      return { kind: "empty" }
  }
}

function odsRows(table: XmlElement): XmlElement[] {
  const out: XmlElement[] = []
  const walk = (el: XmlElement, depth: number) => {
    for (const c of childElements(el)) {
      const ln = localName(c.name)
      if (ln === "table-row") out.push(c)
      else if (depth < 8 && (ln === "table-row-group" || ln === "table-header-rows" || ln === "table-rows")) walk(c, depth + 1)
    }
  }
  walk(table, 0)
  return out
}

const TOO_MANY = `the sheet has more than ${MAX_RANGE_CELLS} filled cells`

function readOds(xml: string): Sheet[] {
  const sheets: Sheet[] = []
  const root = parseXml(xml)
  const spreadsheet = findAll(root, "spreadsheet")[0]
  if (!spreadsheet) return sheets
  let budget = MAX_RANGE_CELLS
  for (const table of childElements(spreadsheet, "table")) {
    const sheet: Sheet = { name: attr(table, "name") ?? `Sheet${sheets.length + 1}`, cells: new Map() }
    sheets.push(sheet)
    let r = 0
    for (const row of odsRows(table)) {
      const rowRepeat = Math.max(1, Number(attr(row, "number-rows-repeated") ?? "1") || 1)
      const rowCells: [number, Cell][] = []
      let c = 0
      for (const cellEl of childElements(row)) {
        const ln = localName(cellEl.name)
        if (ln !== "table-cell" && ln !== "covered-table-cell") continue
        const colRepeat = Math.max(1, Number(attr(cellEl, "number-columns-repeated") ?? "1") || 1)
        const cell = odsCell(cellEl)
        if (cell.kind !== "empty") {
          if (rowCells.length + colRepeat > budget) throw TOO_MANY
          for (let k = 0; k < colRepeat; k++) rowCells.push([c + k, cell])
        }
        c += colRepeat
      }
      if (rowCells.length) {
        const total = rowRepeat * rowCells.length
        if (total > budget) throw TOO_MANY
        budget -= total
        for (let k = 0; k < rowRepeat; k++) for (const [col, cell] of rowCells) put(sheet, r + k, col, cell)
      }
      r += rowRepeat
    }
  }
  return sheets
}

/** XLSX / XLSM / ODS bytes → Markdown (the extension of `path` picks the reader). */
export async function extractSpreadsheet(bytes: Uint8Array, path: string): Promise<string> {
  const ext = (path.split(".").pop() ?? "").toLowerCase()
  let sheets: Sheet[]
  try {
    const zip = await openZip(bytes)
    if (ext === "ods") {
      const xml = await zip.readText("content.xml")
      if (xml === null) throw "Cannot find content.xml"
      sheets = readOds(xml)
    } else {
      sheets = await readXlsx(zip)
    }
  } catch (e) {
    throw `Failed to open spreadsheet '${path}': ${errorText(e)}`
  }
  return sheetsToMarkdown(sheets, path)
}
