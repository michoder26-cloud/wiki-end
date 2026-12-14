import { describe, expect, it } from "vitest"
import { imageSize } from "./image-size"
import { extractOfficeImages } from "./office-images"
import { pngHeader, zipOf } from "./test-zip"

function gif(w: number, h: number) {
  return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 0xff, w >> 8, h & 0xff, h >> 8, 0, 0, 0])
}

function jpeg(w: number, h: number) {
  // SOI, an APP0 segment, then SOF0 with height / width.
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ])
}

function bmp(w: number, h: number) {
  const b = new Uint8Array(54)
  const dv = new DataView(b.buffer)
  b[0] = 0x42
  b[1] = 0x4d
  dv.setUint32(14, 40, true)
  dv.setInt32(18, w, true)
  dv.setInt32(22, -h, true)
  return b
}

function webp(kind: "VP8 " | "VP8L" | "VP8X", w: number, h: number) {
  const b = new Uint8Array(40)
  const dv = new DataView(b.buffer)
  b.set(new TextEncoder().encode("RIFF"), 0)
  b.set(new TextEncoder().encode("WEBP"), 8)
  b.set(new TextEncoder().encode(kind), 12)
  if (kind === "VP8 ") {
    b.set([0x9d, 0x01, 0x2a], 23)
    dv.setUint16(26, w, true)
    dv.setUint16(28, h, true)
  } else if (kind === "VP8L") {
    b[20] = 0x2f
    const bits = (w - 1) | ((h - 1) << 14)
    dv.setUint32(21, bits >>> 0, true)
  } else {
    const W = w - 1
    const H = h - 1
    b.set([W & 0xff, (W >> 8) & 0xff, W >> 16, H & 0xff, (H >> 8) & 0xff, H >> 16], 24)
  }
  return b
}

describe("image dimensions from headers", () => {
  it("reads PNG, GIF, JPEG, BMP and the three WebP variants by content", () => {
    expect(imageSize(pngHeader(640, 480))).toEqual({ width: 640, height: 480 })
    expect(imageSize(gif(300, 200))).toEqual({ width: 300, height: 200 })
    expect(imageSize(jpeg(1024, 768))).toEqual({ width: 1024, height: 768 })
    expect(imageSize(bmp(120, 90))).toEqual({ width: 120, height: 90 })
    expect(imageSize(webp("VP8 ", 500, 400))).toEqual({ width: 500, height: 400 })
    expect(imageSize(webp("VP8L", 1000, 3000))).toEqual({ width: 1000, height: 3000 })
    expect(imageSize(webp("VP8X", 70000, 2))).toEqual({ width: 70000, height: 2 })
  })

  it("returns null for unknown or truncated data", () => {
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull()
    expect(imageSize(pngHeader(10, 10).subarray(0, 20))).toBeNull()
    expect(imageSize(jpeg(10, 10).subarray(0, 24))).toBeNull()
  })
})

describe("Office images (extract_and_save_office_images rules)", () => {
  const PP = "/projects/w/raw/sources/deck.pptx"

  it("keeps png/jpg/gif/webp/bmp media of at least 100x100 in zip order, with PPTX slide numbers", async () => {
    const bytes = await zipOf({
      "ppt/presentation.xml": "<p:presentation/>",
      "ppt/slides/slide1.xml": "<p:sld/>",
      "ppt/slides/slide2.xml": "<p:sld/>",
      "ppt/slides/_rels/slide2.xml.rels":
        '<Relationships><Relationship Id="rId2" Target="../media/image1.png"/><Relationship Id="rId3" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
      "ppt/slides/_rels/slide1.xml.rels": '<Relationships><Relationship Id="rId2" Target="../media/Photo.JPEG"/></Relationships>',
      "ppt/media/image1.png": pngHeader(200, 150),
      "ppt/media/small.png": pngHeader(99, 300),
      "ppt/media/vector.emf": new Uint8Array([1, 2, 3]),
      "ppt/media/Photo.JPEG": jpeg(100, 100),
      "ppt/media/broken.gif": new Uint8Array([1, 2, 3]),
      "ppt/media/unused.gif": gif(300, 300),
      "docProps/thumbnail.jpeg": jpeg(400, 400),
    })
    const images = await extractOfficeImages(bytes, PP)
    expect(images.map(({ index, name, mimeType, ext, page, width, height }) => ({ index, name, mimeType, ext, page, width, height }))).toEqual([
      { index: 1, name: "ppt/media/image1.png", mimeType: "image/png", ext: "png", page: 2, width: 200, height: 150 },
      { index: 2, name: "ppt/media/Photo.JPEG", mimeType: "image/jpeg", ext: "jpg", page: 1, width: 100, height: 100 },
      { index: 3, name: "ppt/media/unused.gif", mimeType: "image/gif", ext: "gif", page: null, width: 300, height: 300 },
    ])
    expect(Array.from(images[0].bytes)).toEqual(Array.from(pngHeader(200, 150)))
  })

  it("has no page numbers for DOCX and reads xl/media too", async () => {
    const bytes = await zipOf({
      "word/document.xml": "<w:document/>",
      "word/media/image1.gif": gif(120, 120),
      "xl/media/image2.png": pngHeader(500, 500),
    })
    expect((await extractOfficeImages(bytes, "/p/a.docx")).map((i) => [i.index, i.page, i.ext])).toEqual([
      [1, null, "gif"],
      [2, null, "png"],
    ])
  })

  it("fails with the zip error for a non-zip", async () => {
    await expect(extractOfficeImages(new Uint8Array([1, 2]), PP)).rejects.toMatch(`Failed to read zip '${PP}': `)
  })
})
