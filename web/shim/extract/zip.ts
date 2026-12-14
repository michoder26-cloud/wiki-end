/**
 * Zip access for the extractors: JSZip does the inflating, and a small
 * central-directory reader gives the true entry sizes and archive order
 * (needed for the EPUB safety limits and for Office image numbering, which
 * Rust takes from the zip index order).
 */
import JSZip from "jszip"

export interface ZipEntryInfo {
  name: string
  compressedSize: number
  uncompressedSize: number
  encrypted: boolean
}

export interface ZipArchive {
  /** Entries in central-directory order (directories included, like the zip crate). */
  entries: ZipEntryInfo[]
  names: string[]
  has(name: string): boolean
  readBytes(name: string): Promise<Uint8Array | null>
  /** UTF-8 text of an entry, or null when it is missing or unreadable (Rust `read_zip_file`). */
  readText(name: string): Promise<string | null>
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e
  if (e instanceof Error) return e.message
  return String(e)
}

const utf8 = new TextDecoder("utf-8")

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}
function u32(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
}
function u64(b: Uint8Array, o: number): number {
  return u32(b, o) + u32(b, o + 4) * 0x100000000
}

/** Reads the central directory. Throws a short message for anything that is not a zip. */
export function readCentralDirectory(bytes: Uint8Array): ZipEntryInfo[] {
  const len = bytes.length
  let eocd = -1
  for (let p = len - 22; p >= Math.max(0, len - 22 - 0xffff); p--) {
    if (bytes[p] === 0x50 && bytes[p + 1] === 0x4b && bytes[p + 2] === 0x05 && bytes[p + 3] === 0x06) {
      eocd = p
      break
    }
  }
  if (eocd < 0) throw "invalid Zip archive: Could not find EOCD"
  let count = u16(bytes, eocd + 10)
  let offset = u32(bytes, eocd + 16)
  if (count === 0xffff || offset === 0xffffffff) {
    const loc = eocd - 20
    if (loc >= 0 && u32(bytes, loc) === 0x07064b50) {
      const z64 = u64(bytes, loc + 8)
      if (z64 + 56 <= len && u32(bytes, z64) === 0x06064b50) {
        count = u64(bytes, z64 + 32)
        offset = u64(bytes, z64 + 48)
      }
    }
  }
  const out: ZipEntryInfo[] = []
  let p = offset
  for (let n = 0; n < count; n++) {
    if (p + 46 > len || u32(bytes, p) !== 0x02014b50) throw "invalid Zip archive: Invalid central directory header"
    const flags = u16(bytes, p + 8)
    let compressedSize = u32(bytes, p + 20)
    let uncompressedSize = u32(bytes, p + 24)
    const nameLen = u16(bytes, p + 28)
    const extraLen = u16(bytes, p + 30)
    const commentLen = u16(bytes, p + 32)
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    // Zip64 sizes live in extra field 0x0001.
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      let e = p + 46 + nameLen
      const extraEnd = e + extraLen
      while (e + 4 <= extraEnd) {
        const id = u16(bytes, e)
        const size = u16(bytes, e + 2)
        if (id === 0x0001) {
          let q = e + 4
          if (uncompressedSize === 0xffffffff) {
            uncompressedSize = u64(bytes, q)
            q += 8
          }
          if (compressedSize === 0xffffffff) compressedSize = u64(bytes, q)
          break
        }
        e += 4 + size
      }
    }
    out.push({ name, compressedSize, uncompressedSize, encrypted: (flags & 1) === 1 })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const MB = 1024 * 1024
/** Real (inflated) bytes one entry may expand to; a zip bomb lies about its declared size. */
export const MAX_ZIP_ENTRY_BYTES = 256 * MB
/** Real bytes all reads from one document may expand to (the desktop's EPUB limit). */
export const MAX_ZIP_TOTAL_BYTES = 512 * MB

export interface ZipLimits {
  maxEntryBytes?: number
  maxTotalBytes?: number
}

/** JSZip's StreamHelper (jszip/lib/stream/StreamHelper.js); not in its .d.ts. */
interface InflateStream {
  on(event: "data", cb: (chunk: Uint8Array) => void): InflateStream
  on(event: "error", cb: (e: unknown) => void): InflateStream
  on(event: "end", cb: () => void): InflateStream
  resume(): InflateStream
  pause(): InflateStream
}

const LIMIT = Symbol("zip limit")
type LimitError = { [LIMIT]: true; message: string }
const limitError = (message: string): LimitError => ({ [LIMIT]: true, message })
const isLimitError = (e: unknown): e is LimitError => typeof e === "object" && e !== null && LIMIT in e

/** Inflates one entry, counting the real bytes, and stops at the limits. */
function inflateCapped(file: JSZip.JSZipObject, name: string, maxEntry: number, budget: { left: number; max: number }) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let size = 0
    let done = false
    const stop = (e: unknown) => {
      if (done) return
      done = true
      stream.pause()
      reject(e)
    }
    const stream = (file as unknown as { internalStream(type: "uint8array"): InflateStream }).internalStream("uint8array")
    stream
      .on("data", (chunk) => {
        if (done) return
        size += chunk.length
        budget.left -= chunk.length
        if (size > maxEntry) return stop(limitError(`Zip entry '${name}' expands past the ${Math.floor(maxEntry / MB)} MB safety limit`))
        if (budget.left < 0) return stop(limitError(`Zip document expands past the ${Math.floor(budget.max / MB)} MB safety limit`))
        chunks.push(chunk)
      })
      .on("error", stop)
      .on("end", () => {
        if (done) return
        done = true
        const out = new Uint8Array(size)
        let at = 0
        for (const c of chunks) {
          out.set(c, at)
          at += c.length
        }
        resolve(out)
      })
      .resume()
  })
}

/** Opens a zip. Rejects with a plain string (the caller adds its Rust prefix). */
export async function openZip(bytes: Uint8Array, limits: ZipLimits = {}): Promise<ZipArchive> {
  const maxEntry = limits.maxEntryBytes ?? MAX_ZIP_ENTRY_BYTES
  const maxTotal = limits.maxTotalBytes ?? MAX_ZIP_TOTAL_BYTES
  const budget = { left: maxTotal, max: maxTotal }
  let entries: ZipEntryInfo[]
  let zip: JSZip
  try {
    entries = readCentralDirectory(bytes)
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false })
  } catch (e) {
    throw errorText(e)
  }
  const names = entries.map((e) => e.name)
  const set = new Set(names)
  const readBytes = async (name: string): Promise<Uint8Array | null> => {
    const f = zip.file(name)
    if (!f) return null
    try {
      return await inflateCapped(f, name, maxEntry, budget)
    } catch (e) {
      // A size limit stops the whole extraction; a damaged entry reads as
      // missing, like Rust's read_zip_file.
      if (isLimitError(e)) throw e.message
      return null
    }
  }
  return {
    entries,
    names,
    has: (name) => set.has(name),
    readBytes,
    readText: async (name) => {
      const b = await readBytes(name)
      return b === null ? null : utf8.decode(b)
    },
  }
}

/** Resolves `href` against the folder of `base` (`a/b/c.xml` + `../d.xml` → `a/d.xml`). */
export function resolveZipPath(base: string, href: string): string {
  const clean = href.split("#")[0]
  if (clean.startsWith("/")) return normalizeZipPath(clean.slice(1))
  const dir = base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : ""
  return normalizeZipPath(dir + clean)
}

export function normalizeZipPath(path: string): string {
  const out: string[] = []
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") out.pop()
    else out.push(part)
  }
  return out.join("/")
}

/** zip crate `enclosed_name()` is None for these (absolute, drive, NUL, or `..` escaping the root). */
export function isUnsafeZipName(name: string): boolean {
  if (name.includes("\0")) return true
  if (name.startsWith("/") || name.startsWith("\\") || /^[A-Za-z]:/.test(name)) return true
  let depth = 0
  for (const part of name.split(/[\\/]/)) {
    if (part === "..") {
      depth--
      if (depth < 0) return true
    } else if (part !== "" && part !== ".") {
      depth++
    }
  }
  return false
}
