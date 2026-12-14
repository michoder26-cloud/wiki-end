/** PPTX → Markdown, a literal port of `extract_pptx_markdown` (fs.rs:1024-1092). */
import { decodeXmlEntitiesCompat } from "./xml"
import { errorText, openZip } from "./zip"

const PREFIX = "ppt/slides/slide"

/** Rust `parse::<u32>().unwrap_or(0)` on the part between the prefix and `.xml`. */
function slideNumber(name: string): number {
  const mid = name.slice(PREFIX.length, name.length - ".xml".length)
  return /^\+?[0-9]+$/.test(mid) && Number(mid) <= 0xffffffff ? Number(mid) : 0
}

/** Paragraph texts of one slide, split on `<a:p` / `<a:t` exactly like Rust. */
export function slideParagraphs(xml: string): string[] {
  const paragraphs: string[] = []
  for (const paraPart of xml.split("<a:p")) {
    let paraText = ""
    for (const tPart of paraPart.split("<a:t")) {
      const closePos = tPart.indexOf("</a:t>")
      if (closePos < 0) continue
      const gtPos = tPart.indexOf(">")
      if (gtPos >= 0 && gtPos < closePos) paraText += decodeXmlEntitiesCompat(tPart.slice(gtPos + 1, closePos))
    }
    const trimmed = paraText.trim()
    if (trimmed) paragraphs.push(trimmed)
  }
  return paragraphs
}

export async function extractPptx(bytes: Uint8Array, path: string): Promise<string> {
  let zip
  try {
    zip = await openZip(bytes)
  } catch (e) {
    throw `Failed to read ZIP archive '${path}': ${errorText(e)}`
  }
  const slideNames = zip.names
    .filter((n) => n.startsWith(PREFIX) && n.endsWith(".xml"))
    .map((name, index) => ({ name, index, num: slideNumber(name) }))
    // Array.prototype.sort is stable, like Rust's sort_by.
    .sort((a, b) => a.num - b.num)
    .map((s) => s.name)

  let result = ""
  let idx = 0
  for (const slideName of slideNames) {
    idx++
    const xml = await zip.readText(slideName)
    if (xml === null) continue
    result += `## Slide ${idx}\n\n`
    const paragraphs = slideParagraphs(xml)
    if (paragraphs.length) {
      result += `**${paragraphs[0]}**\n\n`
      for (const para of paragraphs.slice(1)) result += `- ${para}\n`
    }
    result += "\n"
  }
  return result.trim() ? result : "[Could not extract text from PPTX]"
}
