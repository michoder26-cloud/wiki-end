/** ODT / ODP → text, a literal port of `extract_odf_text` (fs.rs:1209-1240). */
import { decodeXmlEntitiesCompat } from "./xml"
import { errorText, openZip } from "./zip"

/** Strips tags (each `>` becomes a space), decodes entities, joins non-empty trimmed lines. */
export function odfContentToText(xml: string): string {
  let result = ""
  let inTag = false
  for (const ch of xml) {
    if (ch === "<") inTag = true
    else if (ch === ">") {
      inTag = false
      result += " "
    } else if (!inTag) result += ch
  }
  const lines = decodeXmlEntitiesCompat(result)
    .split("\n")
    .map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l).trim())
    .filter((l) => l.length > 0)
  return lines.length ? lines.join("\n\n") : "[Could not extract text from this file]"
}

export async function extractOdfText(bytes: Uint8Array, path: string): Promise<string> {
  let zip
  try {
    zip = await openZip(bytes)
  } catch (e) {
    throw `Failed to read ZIP archive '${path}': ${errorText(e)}`
  }
  const xml = await zip.readText("content.xml")
  if (xml === null) throw "No content.xml found"
  return odfContentToText(xml)
}
