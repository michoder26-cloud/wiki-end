/**
 * Image width / height from the file header (PNG, JPEG, GIF, WebP, BMP),
 * detected by content like `image::load_from_memory`. Only the header is
 * read, so a file that is truncated after its header still reports a size
 * (Rust would fail to decode it and skip it).
 */

export interface ImageSize {
  width: number
  height: number
}

const be16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1]
const le16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)
const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
const le32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
const le24 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)
const ascii = (b: Uint8Array, o: number, s: string) => {
  for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false
  return true
}

function jpegSize(b: Uint8Array): ImageSize | null {
  let p = 2
  while (p + 1 < b.length) {
    if (b[p] !== 0xff) return null
    let marker = b[p + 1]
    while (marker === 0xff && p + 2 < b.length) {
      p++
      marker = b[p + 1]
    }
    p += 2
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9 || marker === 0xda) return null
    if (p + 2 > b.length) return null
    const len = be16(b, p)
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      if (p + 7 > b.length) return null
      return { height: be16(b, p + 3), width: be16(b, p + 5) }
    }
    if (len < 2) return null
    p += len
  }
  return null
}

export function imageSize(b: Uint8Array): ImageSize | null {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, "PNG") && ascii(b, 12, "IHDR")) {
    return { width: be32(b, 16), height: be32(b, 20) }
  }
  if (b.length >= 10 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) {
    return { width: le16(b, 6), height: le16(b, 8) }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpegSize(b)
  if (b.length >= 26 && ascii(b, 0, "BM")) {
    const header = le32(b, 14)
    if (header === 12) return { width: le16(b, 18), height: le16(b, 20) }
    const w = le32(b, 18) | 0
    const h = le32(b, 22) | 0
    return { width: Math.abs(w), height: Math.abs(h) }
  }
  if (b.length >= 30 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
    if (ascii(b, 12, "VP8 ") && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff }
    }
    if (ascii(b, 12, "VP8L") && b[20] === 0x2f) {
      const bits = le32(b, 21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    if (ascii(b, 12, "VP8X")) return { width: le24(b, 24) + 1, height: le24(b, 27) + 1 }
  }
  return null
}
