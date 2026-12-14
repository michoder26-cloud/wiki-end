/**
 * Test helper (not shipped code): writes tiny PDFs by hand — Helvetica text
 * lines and uncompressed DeviceRGB image XObjects placed with a `cm` matrix.
 */

export interface PdfImage {
  width: number
  height: number
  /** The `cm` matrix placing the unit square: [a b c d e f]. */
  cm: [number, number, number, number, number, number]
  /** Optional: wrap the image in a Form XObject (PDFium does not list those as page images). */
  inForm?: boolean
}

export interface PdfPage {
  lines?: string[]
  images?: PdfImage[]
}

export function imagePixels(width: number, height: number, seed = 0): Uint8Array {
  const px = new Uint8Array(width * height * 3)
  for (let i = 0; i < px.length; i++) px[i] = (i * 7 + seed) % 251
  return px
}

export function makePdf(pages: PdfPage[]): Uint8Array {
  const enc = new TextEncoder()
  const objects: (string | Uint8Array[])[] = []
  const add = (o: string | Uint8Array[]) => {
    objects.push(o)
    return objects.length
  }
  add("<< /Type /Catalog /Pages 2 0 R >>")
  add("PAGES")
  const fontId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
  const pageIds: number[] = []
  pages.forEach((page, p) => {
    const xobjects: string[] = []
    let content = ""
    let y = 700
    for (const line of page.lines ?? []) {
      content += `BT /F1 12 Tf 72 ${y} Td (${line}) Tj ET\n`
      y -= 16
    }
    ;(page.images ?? []).forEach((img, i) => {
      const px = imagePixels(img.width, img.height, p * 10 + i)
      const imgId = add([
        enc.encode(
          `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${px.length} >>\nstream\n`,
        ),
        px,
        enc.encode("\nendstream"),
      ])
      if (img.inForm) {
        const formContent = `q ${img.cm.join(" ")} cm /Im Do Q`
        const formId = add(
          `<< /Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /XObject << /Im ${imgId} 0 R >> >> /Length ${formContent.length} >>\nstream\n${formContent}\nendstream`,
        )
        xobjects.push(`/Fm${i} ${formId} 0 R`)
        content += `/Fm${i} Do\n`
      } else {
        xobjects.push(`/Im${i} ${imgId} 0 R`)
        content += `q ${img.cm.join(" ")} cm /Im${i} Do Q\n`
      }
    })
    const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    pageIds.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> /XObject << ${xobjects.join(" ")} >> >> /Contents ${contentId} 0 R >>`,
      ),
    )
  })
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`

  const chunks: Uint8Array[] = []
  let len = 0
  const push = (b: Uint8Array | string) => {
    const bytes = typeof b === "string" ? enc.encode(b) : b
    chunks.push(bytes)
    len += bytes.length
  }
  push("%PDF-1.4\n")
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(len)
    push(`${i + 1} 0 obj\n`)
    if (typeof o === "string") push(o)
    else for (const part of o) push(part)
    push("\nendobj\n")
  })
  const xref = len
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`)
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  const out = new Uint8Array(len)
  let p = 0
  for (const c of chunks) {
    out.set(c, p)
    p += c.length
  }
  return out
}
