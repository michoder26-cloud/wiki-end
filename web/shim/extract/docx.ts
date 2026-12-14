/**
 * DOCX → Markdown, a port of the desktop compat path (fs.rs:689-1021):
 * the docx-rs walk first, then the raw XML scanner when that finds nothing.
 *
 * Deliberate extension: runs inside w:hyperlink / w:ins / w:smartTag and
 * w:sdt content are read too (docx-rs drops them; AnyDoc, which the desktop
 * tries first, keeps such text).
 */
import { attr, childElements, decodeXmlEntitiesCompat, firstChild, localName, parseXml, type XmlElement } from "./xml"
import { errorText, openZip } from "./zip"

const RUN_CONTAINERS = new Set(["hyperlink", "ins", "smartTag", "customXml", "fldSimple"])

function isOn(el: XmlElement | undefined): boolean {
  if (!el) return false
  const v = attr(el, "val")
  return v !== "0" && v !== "false"
}

/** Runs of a paragraph in order, looking through hyperlinks and similar wrappers. */
function runsOf(p: XmlElement): XmlElement[] {
  const out: XmlElement[] = []
  const walk = (el: XmlElement, depth: number) => {
    for (const c of childElements(el)) {
      const ln = localName(c.name)
      if (ln === "r") out.push(c)
      else if (depth < 8 && RUN_CONTAINERS.has(ln)) walk(c, depth + 1)
      else if (depth < 8 && ln === "sdt") {
        const content = firstChild(c, "sdtContent")
        if (content) walk(content, depth + 1)
      }
    }
  }
  walk(p, 0)
  return out
}

function runTexts(run: XmlElement): string[] {
  return childElements(run, "t").map((t) => t.children.filter((c): c is string => typeof c === "string").join(""))
}

function paragraphMarkdown(p: XmlElement): string {
  const pPr = firstChild(p, "pPr")
  const style = pPr ? firstChild(pPr, "pStyle") : undefined
  const styleVal = style ? attr(style, "val") ?? "" : ""
  let isHeading = false
  let level = 1
  if (styleVal.includes("Heading") || styleVal.includes("heading")) {
    isHeading = true
    const digit = /[0-9]/.exec(styleVal)
    if (digit) level = Number(digit[0])
  }
  const isList = pPr !== undefined && firstChild(pPr, "numPr") !== undefined

  let text = ""
  for (const run of runsOf(p)) {
    const rPr = firstChild(run, "rPr")
    const bold = rPr ? isOn(firstChild(rPr, "b")) : false
    const italic = rPr ? isOn(firstChild(rPr, "i")) : false
    for (const t of runTexts(run)) {
      if (bold && italic) text += `***${t}***`
      else if (bold) text += `**${t}**`
      else if (italic) text += `*${t}*`
      else text += t
    }
  }
  text = text.trim()
  if (!text) return ""
  if (isHeading) return `${"#".repeat(level)} ${text}\n\n`
  if (isList) return `- ${text}\n`
  return `${text}\n\n`
}

function tableMarkdown(tbl: XmlElement): string {
  const rows: string[][] = []
  for (const tr of childElements(tbl, "tr")) {
    const cells: string[] = []
    for (const tc of childElements(tr, "tc")) {
      let cellText = ""
      for (const p of childElements(tc, "p")) for (const run of runsOf(p)) cellText += runTexts(run).join("")
      cells.push(cellText.trim().split("|").join("\\|"))
    }
    rows.push(cells)
  }
  if (!rows.length) return ""
  const maxCols = Math.max(0, ...rows.map((r) => r.length))
  let out = ""
  rows.forEach((row, i) => {
    const padded = [...row]
    while (padded.length < maxCols) padded.push("")
    out += `| ${padded.join(" | ")} |\n`
    if (i === 0) out += `|${" --- |".repeat(maxCols)}\n`
  })
  return out + "\n"
}

function bodyBlocks(body: XmlElement, depth = 0): string {
  let out = ""
  for (const child of childElements(body)) {
    const ln = localName(child.name)
    if (ln === "p") out += paragraphMarkdown(child)
    else if (ln === "tbl") out += tableMarkdown(child)
    else if (ln === "sdt" && depth < 8) {
      const content = firstChild(child, "sdtContent")
      if (content) out += bodyBlocks(content, depth + 1)
    }
  }
  return out
}

/**
 * The fallback scanner (fs.rs:839-1021), ported literally: a single pass over
 * the raw XML with heading / list / bold / italic / table state.
 */
export function scanDocxXml(xml: string): string {
  let result = ""
  let i = 0
  const len = xml.length
  let paragraphText = ""
  let isHeading = false
  let headingLevel = 1
  let isBold = false
  let isItalic = false
  let inTable = false
  let tableRow: string[] = []
  let tableCellText = ""
  let inCell = false
  let isFirstTableRow = true
  let inListItem = false

  while (i < len) {
    if (xml[i] !== "<") {
      i++
      continue
    }
    i++
    const isClosing = i < len && xml[i] === "/"
    if (isClosing) i++
    let tagName = ""
    while (i < len && xml[i] !== ">" && xml[i] !== " " && xml[i] !== "/") tagName += xml[i++]
    let tagContent = ""
    while (i < len && xml[i] !== ">") tagContent += xml[i++]
    if (i < len) i++

    switch (tagName) {
      case "w:p":
        if (!isClosing) {
          paragraphText = ""
          isHeading = false
          inListItem = false
        } else {
          const text = paragraphText.trim()
          if (text) {
            if (inTable && inCell) tableCellText = text
            else if (isHeading) result += `${"#".repeat(headingLevel)} ${text}\n\n`
            else if (inListItem) result += `- ${text}\n`
            else result += `${text}\n\n`
          }
          paragraphText = ""
        }
        break
      case "w:pStyle":
        if (!isClosing) {
          if (tagContent.includes("Heading") || tagContent.includes("heading")) {
            isHeading = true
            const pos = tagContent.indexOf("Heading")
            if (pos >= 0) {
              const ch = tagContent[pos + 7]
              if (ch !== undefined && ch >= "0" && ch <= "9") headingLevel = Number(ch)
            }
          }
          if (tagContent.includes("ListParagraph") || tagContent.includes("listParagraph")) inListItem = true
        }
        break
      case "w:b":
        if (!isClosing && !tagContent.includes('w:val="0"') && !tagContent.includes('w:val="false"')) isBold = true
        break
      case "w:i":
        if (!isClosing && !tagContent.includes('w:val="0"') && !tagContent.includes('w:val="false"')) isItalic = true
        break
      case "w:r":
        if (isClosing) {
          isBold = false
          isItalic = false
        }
        break
      case "w:t":
        if (!isClosing) {
          let text = ""
          while (i < len && xml[i] !== "<") text += xml[i++]
          const decoded = decodeXmlEntitiesCompat(text)
          if (isBold && isItalic) paragraphText += `***${decoded}***`
          else if (isBold) paragraphText += `**${decoded}**`
          else if (isItalic) paragraphText += `*${decoded}*`
          else paragraphText += decoded
        }
        break
      case "w:tbl":
        if (!isClosing) {
          inTable = true
          isFirstTableRow = true
        } else {
          inTable = false
          result += "\n"
        }
        break
      case "w:tr":
        if (!isClosing) tableRow = []
        else if (tableRow.length) {
          result += `| ${tableRow.join(" | ")} |\n`
          if (isFirstTableRow) {
            result += `|${" --- |".repeat(tableRow.length)}\n`
            isFirstTableRow = false
          }
        }
        break
      case "w:tc":
        if (!isClosing) {
          inCell = true
          tableCellText = ""
        } else {
          tableRow.push(tableCellText.trim())
          inCell = false
          tableCellText = ""
        }
        break
    }
  }
  return result.trim() ? result : "[Could not extract structured text from DOCX]"
}

export async function extractDocx(bytes: Uint8Array, path: string): Promise<string> {
  let xml: string | null
  try {
    const zip = await openZip(bytes)
    xml = await zip.readText("word/document.xml")
  } catch (e) {
    throw `Failed to parse DOCX '${path}': ${errorText(e)}`
  }
  if (xml === null) throw `Failed to parse DOCX '${path}': word/document.xml not found`
  const root = parseXml(xml)
  const docEl = childElements(root).find((e) => localName(e.name) === "document")
  const body = docEl ? firstChild(docEl, "body") : undefined
  const result = body ? bodyBlocks(body) : ""
  return result.trim() ? result : scanDocxXml(xml)
}
