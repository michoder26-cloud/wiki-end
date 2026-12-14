/**
 * PDF text and images with pdf.js, following `extract_pdf_markdown` and
 * `extract_and_save_pdf_images` (extract_images.rs):
 *   - per page `## Page {n}\n\n` + the page text + `\n`, pages joined by `\n\n`;
 *   - raster image objects only (not those inside Form XObjects, which PDFium
 *     does not list as page objects), at least 100×100, at most 500;
 *   - a page-sized image (≥ 90 % of width and height) is skipped only when its
 *     page has ≥ 80 non-space text characters; every image is written as PNG.
 *
 * pdf.js is passed in (`PdfjsModule`) so the browser can load it lazily with
 * its worker and the tests can use the Node legacy build.
 */
import { encodePng, type RawImageKind } from "./png"
import { errorText } from "./zip"

export interface PdfTextItem {
  str?: string
  hasEOL?: boolean
}

export interface PdfPageProxyLike {
  getTextContent(): Promise<{ items: PdfTextItem[] }>
  getOperatorList?(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>
  objs?: PdfObjectsLike
  commonObjs?: PdfObjectsLike
  view?: number[]
  cleanup?(): unknown
}

export interface PdfObjectsLike {
  get(id: string, callback: (data: unknown) => void): unknown
}

export interface PdfDocumentLike {
  numPages: number
  getPage(n: number): Promise<PdfPageProxyLike>
  destroy(): Promise<void>
}

export interface PdfjsModule {
  getDocument(src: Record<string, unknown>): { promise: Promise<PdfDocumentLike>; destroy(): Promise<void> }
  OPS: Record<string, number>
}

export const PDF_IMAGE_OPTIONS = {
  minWidth: 100,
  minHeight: 100,
  maxImages: 500,
  fullPageCoverageRatio: 0.9,
  fullPageMinTextChars: 80,
}

export interface PdfImage {
  index: number
  page: number
  width: number
  height: number
  png: Uint8Array
}

const isPasswordError = (e: unknown) => typeof e === "object" && e !== null && (e as { name?: unknown }).name === "PasswordException"

async function openPdf(bytes: Uint8Array, pdfjs: PdfjsModule): Promise<PdfDocumentLike> {
  // pdf.js transfers (detaches) the buffer it is given, so pass a copy.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    verbosity: 0,
    isEvalSupported: false,
    // Raw pixel data instead of ImageBitmaps: we write the PNGs ourselves.
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
  })
  return task.promise
}

export function pageText(items: PdfTextItem[]): string {
  let out = ""
  for (const it of items) {
    if (typeof it.str === "string") out += it.str
    if (it.hasEOL) out += "\n"
  }
  return out
}

function nonSpaceChars(text: string): number {
  let n = 0
  for (const ch of text) if (!/\s/.test(ch)) n++
  return n
}

type Matrix = [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function multiply(m: Matrix, t: Matrix): Matrix {
  return [
    m[0] * t[0] + m[2] * t[1],
    m[1] * t[0] + m[3] * t[1],
    m[0] * t[2] + m[2] * t[3],
    m[1] * t[2] + m[3] * t[3],
    m[0] * t[4] + m[2] * t[5] + m[4],
    m[1] * t[4] + m[3] * t[5] + m[5],
  ]
}

/** Width and height of the unit square under `m` (the image's placed bounds). */
function bounds(m: Matrix): [number, number] {
  const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]]
  const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]]
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
}

export function isFullPageImage(objW: number, objH: number, pageW: number, pageH: number, ratio = PDF_IMAGE_OPTIONS.fullPageCoverageRatio): boolean {
  if (objW <= 0 || objH <= 0 || pageW <= 0 || pageH <= 0) return false
  const r = Math.min(1, Math.max(0.5, ratio))
  return objW / pageW >= r && objH / pageH >= r
}

interface RawImage {
  width: number
  height: number
  kind: RawImageKind
  data: ArrayLike<number>
}

function waitForObject(store: PdfObjectsLike, id: string): Promise<unknown> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 10_000)
    try {
      store.get(id, (data) => {
        clearTimeout(timer)
        resolve(data)
      })
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

/** pdf.js image object → raw pixels (ImageBitmaps only when OffscreenCanvas exists). */
function toRawImage(obj: unknown): RawImage | null {
  if (!obj || typeof obj !== "object") return null
  const o = obj as { width?: number; height?: number; kind?: number; data?: ArrayLike<number>; bitmap?: CanvasImageSource }
  const width = Number(o.width)
  const height = Number(o.height)
  if (!(width > 0 && height > 0)) return null
  if (o.data && (o.kind === 1 || o.kind === 2 || o.kind === 3)) return { width, height, kind: o.kind, data: o.data }
  if (o.bitmap && typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.drawImage(o.bitmap, 0, 0)
    return { width, height, kind: 3, data: ctx.getImageData(0, 0, width, height).data }
  }
  return null
}

/** The page's raster images in drawing order, after the full-page rule (not the size filter). */
async function pageRasterImages(page: PdfPageProxyLike, OPS: Record<string, number>, hasMeaningfulText: boolean): Promise<(RawImage | null)[]> {
  if (!page.getOperatorList) return []
  let ops
  try {
    ops = await page.getOperatorList()
  } catch {
    return []
  }
  const view = page.view ?? [0, 0, 0, 0]
  const pageW = view[2] - view[0]
  const pageH = view[3] - view[1]
  const out: (RawImage | null)[] = []
  let ctm: Matrix = IDENTITY
  const stack: Matrix[] = []
  let formDepth = 0
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    const args = ops.argsArray[i] ?? []
    if (fn === OPS.save) stack.push(ctm)
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm
    else if (fn === OPS.transform) ctm = multiply(ctm, args.slice(0, 6) as Matrix)
    else if (fn === OPS.paintFormXObjectBegin) {
      formDepth++
      stack.push(ctm)
      if (Array.isArray(args[0]) && args[0].length >= 6) ctm = multiply(ctm, args[0].slice(0, 6) as Matrix)
    } else if (fn === OPS.paintFormXObjectEnd) {
      formDepth = Math.max(0, formDepth - 1)
      ctm = stack.pop() ?? ctm
    } else if ((fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) && formDepth === 0) {
      const [bw, bh] = bounds(ctm)
      if (hasMeaningfulText && isFullPageImage(bw, bh, pageW, pageH)) continue
      let obj: unknown = null
      if (fn === OPS.paintInlineImageXObject) obj = args[0]
      else if (typeof args[0] === "string") {
        const id = args[0]
        const store = id.startsWith("g_") ? page.commonObjs : page.objs
        if (store) obj = await waitForObject(store, id)
      }
      out.push(toRawImage(obj))
    }
  }
  return out
}

async function readPageText(page: PdfPageProxyLike): Promise<string> {
  return pageText((await page.getTextContent()).items)
}

/** Text only: `extract_pdf_markdown(path, None, …)` — what preprocess_file and ingest use. */
export function extractPdfText(bytes: Uint8Array, path: string, pdfjs: PdfjsModule): Promise<string> {
  return extractPdfMarkdown(bytes, path, pdfjs)
}

export interface PdfMarkdownImages {
  /** Markdown link prefix, e.g. the absolute media folder. A trailing slash is dropped. */
  urlPrefix: string
  /** Writes `img-N.png`; a rejection skips that image (Rust logs and continues). */
  save(fileName: string, png: Uint8Array): Promise<void>
}

/**
 * Text, plus image links after each page when `images` is given (read_file
 * with extractImages for a file in raw/sources).
 *
 * Difference from Rust: after 500 saved images Rust also stops reading page
 * TEXT; here the text of the remaining pages is kept and only images stop.
 */
export async function extractPdfMarkdown(bytes: Uint8Array, path: string, pdfjs: PdfjsModule, images?: PdfMarkdownImages): Promise<string> {
  let doc: PdfDocumentLike
  try {
    doc = await openPdf(bytes, pdfjs)
  } catch (e) {
    if (isPasswordError(e)) throw `PDF is password-protected and cannot be read: '${path}'`
    throw `Failed to open PDF '${path}': ${errorText(e)}`
  }
  const prefix = images ? images.urlPrefix.replace(/\/+$/, "") : ""
  const opts = PDF_IMAGE_OPTIONS
  try {
    let out = ""
    let idx = 0
    let saved = 0
    for (let n = 1; n <= doc.numPages; n++) {
      if (out) out += "\n\n"
      out += `## Page ${n}\n\n`
      let text: string
      let page: PdfPageProxyLike
      try {
        page = await doc.getPage(n)
        text = await readPageText(page)
      } catch (e) {
        throw `Page ${n} text extraction failed in '${path}': ${errorText(e)}`
      }
      out += text + "\n"
      if (!images || saved >= opts.maxImages) continue
      const lines: string[] = []
      for (const img of await pageRasterImages(page, pdfjs.OPS, nonSpaceChars(text) >= opts.fullPageMinTextChars)) {
        if (!img || img.width < opts.minWidth || img.height < opts.minHeight) continue
        let png: Uint8Array
        try {
          png = await encodePng(img.width, img.height, img.kind, img.data)
        } catch {
          continue
        }
        idx++
        const fileName = `img-${idx}.png`
        try {
          await images.save(fileName, png)
        } catch {
          continue
        }
        saved++
        lines.push(`![](${prefix}/${fileName})`)
        if (saved >= opts.maxImages) break
      }
      if (lines.length) out += "\n" + lines.map((l) => `${l}\n`).join("")
      page.cleanup?.()
    }
    return out
  } finally {
    await doc.destroy().catch(() => {})
  }
}

/** `extract_and_save_pdf_images` minus the writing: the images to save, numbered 1…N. */
export async function extractPdfImages(bytes: Uint8Array, path: string, pdfjs: PdfjsModule): Promise<PdfImage[]> {
  let doc: PdfDocumentLike
  try {
    doc = await openPdf(bytes, pdfjs)
  } catch (e) {
    throw `Failed to open PDF '${path}': ${errorText(e)}`
  }
  const opts = PDF_IMAGE_OPTIONS
  const out: PdfImage[] = []
  try {
    for (let n = 1; n <= doc.numPages && out.length < opts.maxImages; n++) {
      let page: PdfPageProxyLike
      try {
        page = await doc.getPage(n)
      } catch {
        continue
      }
      // A text failure only means "no meaningful text" (keeps the image), as in Rust.
      const text = await readPageText(page).catch(() => "")
      for (const img of await pageRasterImages(page, pdfjs.OPS, nonSpaceChars(text) >= opts.fullPageMinTextChars)) {
        if (!img || img.width < opts.minWidth || img.height < opts.minHeight) continue
        let png: Uint8Array
        try {
          png = await encodePng(img.width, img.height, img.kind, img.data)
        } catch {
          continue
        }
        out.push({ index: out.length + 1, page: n, width: img.width, height: img.height, png })
        if (out.length >= opts.maxImages) break
      }
      page.cleanup?.()
    }
    return out
  } finally {
    await doc.destroy().catch(() => {})
  }
}
