/**
 * Minimal PNG writer for decoded PDF images (no canvas needed, so it works in
 * a Web Worker and in Node). Deflate comes from CompressionStream.
 */

/** pdf.js ImageKind: 1 = 1-bit grayscale (set bit = white), 2 = RGB, 3 = RGBA. */
export type RawImageKind = 1 | 2 | 3

let crcTable: Uint32Array | null = null

function crc32(parts: Uint8Array[]): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (const part of parts) for (let i = 0; i < part.length; i++) crc = crcTable[(crc ^ part[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length)
  const typeBytes = new TextEncoder().encode(type)
  out.set(typeBytes, 4)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32([typeBytes, data]))
  return out
}

export function rowBytes(width: number, kind: RawImageKind): number {
  return kind === 1 ? Math.ceil(width / 8) : width * (kind === 2 ? 3 : 4)
}

export async function encodePng(width: number, height: number, kind: RawImageKind, data: ArrayLike<number>): Promise<Uint8Array> {
  const stride = rowBytes(width, kind)
  if (width <= 0 || height <= 0 || data.length < stride * height) throw new Error("image data is shorter than its size")
  const raw = new Uint8Array((stride + 1) * height)
  const src = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : Uint8Array.from(data)
  for (let y = 0; y < height; y++) raw.set(src.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  const ihdr = new Uint8Array(13)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, width)
  dv.setUint32(4, height)
  ihdr[8] = kind === 1 ? 1 : 8
  ihdr[9] = kind === 1 ? 0 : kind === 2 ? 2 : 6
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", await zlibDeflate(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let p = 0
  for (const part of parts) {
    out.set(part, p)
    p += part.length
  }
  return out
}
