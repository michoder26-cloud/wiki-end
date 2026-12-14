import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs"
import { describe, expect, it } from "vitest"
import { extractPdfImages, extractPdfMarkdown, extractPdfText, type PdfjsModule } from "./pdf"
import { encodePng } from "./png"
import { imagePixels, makePdf } from "./test-pdf"

const PP = "/projects/w/raw/sources/paper.pdf"
const lib = pdfjs as unknown as PdfjsModule

/** Reads IHDR and inflates IDAT of a PNG we wrote (filter byte 0 on every row). */
async function decodePng(png: Uint8Array) {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  let p = 8
  let width = 0
  let height = 0
  let colorType = -1
  const idat: Uint8Array[] = []
  while (p < png.length) {
    const len = dv.getUint32(p)
    const type = String.fromCharCode(...png.subarray(p + 4, p + 8))
    const data = png.subarray(p + 8, p + 8 + len)
    if (type === "IHDR") {
      width = dv.getUint32(p + 8)
      height = dv.getUint32(p + 12)
      colorType = png[p + 17]
    }
    if (type === "IDAT") idat.push(data)
    p += 12 + len
  }
  const stream = new Blob(idat as BlobPart[]).stream().pipeThrough(new DecompressionStream("deflate"))
  const raw = new Uint8Array(await new Response(stream).arrayBuffer())
  return { width, height, colorType, raw }
}

describe("PDF text (pdf.js; fs.rs extract_pdf_text without images)", () => {
  it("writes '## Page n' blocks with each page's text; empty pages keep their heading", async () => {
    const bytes = makePdf([{ lines: ["Hello world", "Second line"] }, {}, { lines: ["Page three"] }])
    expect(await extractPdfText(bytes, PP, lib)).toBe(
      "## Page 1\n\nHello world\nSecond line\n\n\n## Page 2\n\n\n\n\n## Page 3\n\nPage three\n",
    )
  })

  it("maps a password error and an open failure to the Rust messages", async () => {
    const locked: PdfjsModule = {
      getDocument: () => ({ promise: Promise.reject(Object.assign(new Error("No password given"), { name: "PasswordException" })), destroy: async () => {} }),
      OPS: pdfjs.OPS,
    }
    await expect(extractPdfText(new Uint8Array(1), PP, locked)).rejects.toBe(`PDF is password-protected and cannot be read: '${PP}'`)
    await expect(extractPdfText(new TextEncoder().encode("not a pdf"), PP, lib)).rejects.toMatch(new RegExp(`^Failed to open PDF '${PP}': .+`))
  })

  it("fails the whole file when one page's text cannot be read", async () => {
    const doc = {
      numPages: 2,
      getPage: async (n: number) => ({
        getTextContent: async () => {
          if (n === 2) throw new Error("boom")
          return { items: [{ str: "ok", hasEOL: false }] }
        },
      }),
      destroy: async () => {},
    }
    const broken = { getDocument: () => ({ promise: Promise.resolve(doc), destroy: async () => {} }), OPS: pdfjs.OPS } as unknown as PdfjsModule
    await expect(extractPdfText(new Uint8Array(1), PP, broken)).rejects.toBe(`Page 2 text extraction failed in '${PP}': boom`)
  })
})

describe("PDF images (extract_images.rs rules)", () => {
  const filler = Array.from({ length: 6 }, (_, i) => `Line ${i} with enough characters to count as text`)

  it("returns raster images over 100x100 as PNG with their page, numbered across the document", async () => {
    const bytes = makePdf([
      { lines: ["Hi"], images: [{ width: 120, height: 110, cm: [200, 0, 0, 150, 100, 300] }, { width: 50, height: 50, cm: [50, 0, 0, 50, 0, 0] }] },
      { images: [{ width: 100, height: 100, cm: [100, 0, 0, 100, 0, 0] }, { width: 130, height: 130, cm: [10, 0, 0, 10, 0, 0], inForm: true }] },
    ])
    const images = await extractPdfImages(bytes, PP, lib)
    expect(images.map((i) => [i.index, i.page, i.width, i.height])).toEqual([
      [1, 1, 120, 110],
      [2, 2, 100, 100],
    ])
    const png = await decodePng(images[0].png)
    expect([png.width, png.height, png.colorType]).toEqual([120, 110, 2])
    const px = imagePixels(120, 110, 0)
    expect(png.raw.length).toBe(110 * (1 + 120 * 3))
    expect(Array.from(png.raw.subarray(1, 1 + 360))).toEqual(Array.from(px.subarray(0, 360)))
    expect(png.raw[0]).toBe(0)
  })

  it("skips a page-sized image only when the page also has 80+ characters of text", async () => {
    const full: [number, number, number, number, number, number] = [600, 0, 0, 780, 6, 6]
    const bytes = makePdf([
      { lines: filler, images: [{ width: 120, height: 120, cm: full }] },
      { lines: ["p. 2"], images: [{ width: 120, height: 120, cm: full }] },
    ])
    expect((await extractPdfImages(bytes, PP, lib)).map((i) => i.page)).toEqual([2])
  })

  it("interleaves ![](prefix/img-N.png) lines after each page's text and saves each PNG", async () => {
    const saved: string[] = []
    const bytes = makePdf([{ lines: ["Hi"], images: [{ width: 120, height: 110, cm: [200, 0, 0, 150, 100, 300] }] }, { lines: ["Two"] }])
    const md = await extractPdfMarkdown(bytes, PP, lib, {
      urlPrefix: "/projects/w/wiki/media/paper/",
      save: async (name, png) => {
        expect(png[1]).toBe(0x50)
        saved.push(name)
      },
    })
    expect(md).toBe("## Page 1\n\nHi\n\n![](/projects/w/wiki/media/paper/img-1.png)\n\n\n## Page 2\n\nTwo\n")
    expect(saved).toEqual(["img-1.png"])
  })
})

describe("PNG encoder", () => {
  it("writes grayscale 1-bit, RGB and RGBA images", async () => {
    for (const [kind, bytesPerRow, colorType] of [
      [1, 2, 0],
      [2, 30, 2],
      [3, 40, 6],
    ] as const) {
      const data = new Uint8Array(bytesPerRow * 3).map((_, i) => i)
      const out = await decodePng(await encodePng(10, 3, kind, data))
      expect([out.width, out.height, out.colorType]).toEqual([10, 3, colorType])
      expect(out.raw.length).toBe(3 * (1 + bytesPerRow))
      expect(Array.from(out.raw.subarray(1, 1 + bytesPerRow))).toEqual(Array.from(data.subarray(0, bytesPerRow)))
    }
  })
})
