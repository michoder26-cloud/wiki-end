/**
 * Embedded images of PPTX / DOCX (and XLSX) files, following
 * `extract_and_save_office_images` (extract_images.rs:900-1000): media
 * entries under ppt/, word/ or xl/media/ in zip order, png/jpg/jpeg/gif/
 * webp/bmp only, at least 100×100, at most 500, original bytes kept, PPTX
 * slide numbers from `ppt/slides/_rels/slideN.xml.rels`.
 */
import { imageSize } from "./image-size"
import { PDF_IMAGE_OPTIONS } from "./pdf"
import { errorText, openZip } from "./zip"

export interface OfficeImage {
  index: number
  /** Zip entry name. */
  name: string
  mimeType: string
  /** File extension for `img-N.<ext>` (`ext_for_mime`). */
  ext: string
  page: number | null
  width: number
  height: number
  bytes: Uint8Array
}

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
}

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
}

function isMediaPath(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith("ppt/media/") || lower.startsWith("word/media/") || lower.startsWith("xl/media/")
}

function mimeFromName(name: string): string | undefined {
  const base = name.split("/").pop() ?? ""
  const dot = base.lastIndexOf(".")
  if (dot <= 0) return undefined
  return MIME_BY_EXT[base.slice(dot + 1).toLowerCase()]
}

const RELS_PREFIX = "ppt/slides/_rels/slide"
const RELS_SUFFIX = ".xml.rels"

/** `build_pptx_media_slide_map`: a substring scan for `Target="../media/…"`. */
async function pptxMediaSlides(zip: Awaited<ReturnType<typeof openZip>>): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>()
  for (const relsPath of zip.names) {
    if (!relsPath.startsWith(RELS_PREFIX) || !relsPath.endsWith(RELS_SUFFIX)) continue
    const mid = relsPath.slice(RELS_PREFIX.length, relsPath.length - RELS_SUFFIX.length)
    const slide = /^\+?[0-9]+$/.test(mid) && Number(mid) <= 0xffffffff ? Number(mid) : null
    const xml = await zip.readText(relsPath)
    if (xml === null) continue
    let from = 0
    for (;;) {
      const pos = xml.indexOf('Target="', from)
      if (pos < 0) break
      const start = pos + 'Target="'.length
      const end = xml.indexOf('"', start)
      if (end < 0) break
      const target = xml.slice(start, end)
      from = end + 1
      if (target.startsWith("../")) {
        const canonical = `ppt/${target.slice(3)}`
        if (isMediaPath(canonical)) out.set(canonical, slide)
      }
    }
  }
  return out
}

export async function extractOfficeImages(bytes: Uint8Array, path: string): Promise<OfficeImage[]> {
  let zip
  try {
    zip = await openZip(bytes)
  } catch (e) {
    throw `Failed to read zip '${path}': ${errorText(e)}`
  }
  const isPptx = zip.names.some((n) => n === "ppt/presentation.xml" || n.startsWith("ppt/slides/slide"))
  const slides = isPptx ? await pptxMediaSlides(zip) : new Map<string, number | null>()
  const out: OfficeImage[] = []
  for (const name of zip.names) {
    if (!isMediaPath(name)) continue
    const mimeType = mimeFromName(name)
    if (!mimeType) continue
    const data = await zip.readBytes(name)
    if (!data) continue
    const size = imageSize(data)
    if (!size) continue
    if (size.width < PDF_IMAGE_OPTIONS.minWidth || size.height < PDF_IMAGE_OPTIONS.minHeight) continue
    out.push({
      index: out.length + 1,
      name,
      mimeType,
      ext: EXT_BY_MIME[mimeType] ?? "bin",
      page: slides.get(name) ?? null,
      width: size.width,
      height: size.height,
      bytes: data,
    })
    if (out.length >= PDF_IMAGE_OPTIONS.maxImages) break
  }
  return out
}
