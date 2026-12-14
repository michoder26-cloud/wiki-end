/**
 * Test helper (not shipped code): builds small zip documents in memory so the
 * extractor tests can write OOXML / ODF / EPUB XML by hand.
 */
import JSZip from "jszip"

export type ZipFiles = Record<string, string | Uint8Array>

export async function zipOf(files: ZipFiles, order?: string[]): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const name of order ?? Object.keys(files)) zip.file(name, files[name])
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
}

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

/** A .docx whose word/document.xml body is `body`. */
export function docxOf(body: string, extra: ZipFiles = {}): Promise<Uint8Array> {
  return zipOf({
    "[Content_Types].xml": "<Types/>",
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W_NS}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    ...extra,
  })
}

const A_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'

/** One slide's XML with one text box per entry of `paragraphs`. */
export function slideXml(paragraphs: string[]): string {
  const paras = paragraphs.map((t) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${t}</a:t></a:r></a:p>`).join("")
  return `<?xml version="1.0"?><p:sld ${A_NS}><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
}

/** Minimal PNG header bytes for a w×h image (enough for dimension sniffing). */
export function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const dv = new DataView(b.buffer)
  dv.setUint32(16, width)
  dv.setUint32(20, height)
  b[24] = 8
  b[25] = 6
  return b
}
