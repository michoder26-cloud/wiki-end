/**
 * OLE compound files ([MS-CFB]): the container of the Office 97-2003 formats
 * (.doc, .xls, .ppt). A small FAT file system: 512- or 4096-byte sectors, a
 * sector allocation table (FAT) whose own sectors are listed in the DIFAT, a
 * directory of 128-byte entries (a red-black tree per storage), and a mini
 * stream with 64-byte sectors for streams under the cut-off size.
 *
 * Read-only, and every chain walk is bounded: a damaged or hostile file throws
 * a "damaged" error instead of looping or reading past its end. Errors are
 * plain strings, like the other extractors.
 */

export interface CompoundFile {
  /** Stream paths, storages joined with "/", e.g. "WordDocument" or "ObjectPool/_1/Ole". */
  names(): string[]
  has(name: string): boolean
  size(name: string): number
  startSector(name: string): number
  read(name: string): Uint8Array
}

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const HEADER_DIFAT_ENTRIES = 109
const DIR_ENTRY_SIZE = 128
const NOSTREAM = 0xffffffff
const MAXREGSECT = 0xfffffffa
const ENDOFCHAIN = 0xfffffffe
const FREESECT = 0xffffffff

const TYPE_STORAGE = 1
const TYPE_STREAM = 2
const TYPE_ROOT = 5

/** Same ceiling as one ZIP entry: no Office 97-2003 stream needs more. */
const MAX_STREAM_BYTES = 256 * 1024 * 1024

const damaged = (why: string) => `The Office 97-2003 file is damaged (${why}).`

interface Entry {
  name: string
  type: number
  left: number
  right: number
  child: number
  start: number
  size: number
}

export function openCompoundFile(bytes: Uint8Array): CompoundFile {
  if (bytes.length < 512 || SIGNATURE.some((b, i) => bytes[i] !== b)) {
    throw "This is not an Office 97-2003 file (no compound file header)."
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)

  const sectorShift = u16(0x1e)
  const miniShift = u16(0x20)
  if (sectorShift !== 9 && sectorShift !== 12) throw damaged("unknown sector size")
  if (miniShift !== 6) throw damaged("unknown mini sector size")
  const sectorSize = 1 << sectorShift
  const miniSize = 1 << miniShift
  const perSector = sectorSize / 4
  const sectorCount = Math.max(0, Math.floor((bytes.length - sectorSize) / sectorSize))
  const fatSectorCount = u32(0x2c)
  const firstDirSector = u32(0x30)
  const miniCutoff = u32(0x38)
  const firstMiniFat = u32(0x3c)
  const miniFatCount = u32(0x40)
  const firstDifat = u32(0x44)
  const difatCount = u32(0x48)

  const sectorOffset = (sector: number) => {
    if (sector > MAXREGSECT || sector >= sectorCount) throw damaged(`sector ${sector} is outside the file`)
    return (sector + 1) * sectorSize
  }

  // ── FAT: its sectors come from the header DIFAT, then the DIFAT chain ──
  const fatSectors: number[] = []
  for (let i = 0; i < HEADER_DIFAT_ENTRIES && fatSectors.length < fatSectorCount; i++) {
    const s = u32(0x4c + 4 * i)
    if (s === FREESECT) break
    fatSectors.push(s)
  }
  let difat = firstDifat
  const seenDifat = new Set<number>()
  for (let n = 0; n < difatCount && difat <= MAXREGSECT && fatSectors.length < fatSectorCount; n++) {
    if (seenDifat.has(difat)) throw damaged("the sector list loops")
    seenDifat.add(difat)
    const at = sectorOffset(difat)
    for (let i = 0; i < perSector - 1 && fatSectors.length < fatSectorCount; i++) {
      const s = u32(at + 4 * i)
      if (s !== FREESECT) fatSectors.push(s)
    }
    difat = u32(at + 4 * (perSector - 1))
  }
  const fat = new Uint32Array(fatSectors.length * perSector)
  fatSectors.forEach((s, i) => {
    const at = sectorOffset(s)
    for (let j = 0; j < perSector; j++) fat[i * perSector + j] = u32(at + 4 * j)
  })

  /** Follows a chain in `table`; each sector at most once, and never more than `limit` of them. */
  const chain = (table: Uint32Array, start: number, limit: number): number[] => {
    const out: number[] = []
    const seen = new Set<number>()
    for (let s = start; s !== ENDOFCHAIN; s = table[s]) {
      if (s > MAXREGSECT || s >= table.length) throw damaged(`a sector chain points to ${s}`)
      if (seen.has(s)) throw damaged("a sector chain loops")
      if (out.length >= limit) throw damaged("a sector chain is longer than the file")
      seen.add(s)
      out.push(s)
    }
    return out
  }

  const readChain = (start: number, size: number): Uint8Array => {
    if (size > MAX_STREAM_BYTES) throw damaged("a stream is too large")
    if (size === 0) return new Uint8Array(0)
    const sectors = chain(fat, start, sectorCount)
    if (sectors.length * sectorSize < size) throw damaged("a stream is shorter than its size")
    const out = new Uint8Array(size)
    let written = 0
    for (const s of sectors) {
      if (written >= size) break
      const at = sectorOffset(s)
      const take = Math.min(sectorSize, size - written)
      out.set(bytes.subarray(at, at + take), written)
      written += take
    }
    return out
  }

  // ── directory ──
  const dirSectors = chain(fat, firstDirSector, sectorCount)
  const entries: Entry[] = []
  for (const s of dirSectors) {
    const base = sectorOffset(s)
    for (let at = base; at < base + sectorSize; at += DIR_ENTRY_SIZE) {
      // The name length counts its closing NUL; at most 32 UTF-16 units (64 bytes).
      const nameBytes = Math.min(u16(at + 0x40), 64)
      let name = ""
      for (let i = 0; i + 2 < nameBytes; i += 2) name += String.fromCharCode(u16(at + i))
      entries.push({
        name,
        type: bytes[at + 0x42],
        left: u32(at + 0x44),
        right: u32(at + 0x48),
        child: u32(at + 0x4c),
        start: u32(at + 0x74),
        // Version 3 files keep only the low 32 bits meaningful.
        size: u32(at + 0x78),
      })
    }
  }
  const root = entries[0]
  if (!root || root.type !== TYPE_ROOT) throw damaged("no root entry")

  // ── mini stream and mini FAT, loaded on first use ──
  let miniFat: Uint32Array | null = null
  let miniStream: Uint8Array = new Uint8Array(0)
  const loadMini = () => {
    if (miniFat) return
    const miniFatSectors = chain(fat, firstMiniFat, Math.min(miniFatCount || sectorCount, sectorCount))
    const table = new Uint32Array(miniFatSectors.length * perSector)
    miniFatSectors.forEach((s, i) => {
      const at = sectorOffset(s)
      for (let j = 0; j < perSector; j++) table[i * perSector + j] = u32(at + 4 * j)
    })
    miniStream = readChain(root.start, root.size)
    miniFat = table
  }
  const readMini = (start: number, size: number): Uint8Array => {
    if (size === 0) return new Uint8Array(0)
    loadMini()
    const sectors = chain(miniFat!, start, Math.ceil(miniStream.length / miniSize))
    if (sectors.length * miniSize < size) throw damaged("a small stream is shorter than its size")
    const out = new Uint8Array(size)
    let written = 0
    for (const s of sectors) {
      if (written >= size) break
      const at = s * miniSize
      const take = Math.min(miniSize, size - written)
      if (at + take > miniStream.length) throw damaged("a small stream points outside the mini stream")
      out.set(miniStream.subarray(at, at + take), written)
      written += take
    }
    return out
  }

  // ── walk the storage trees into "a/b/c" paths ──
  const streams = new Map<string, Entry>()
  const shown: string[] = []
  const visited = new Set<number>()
  const walk = (id: number, prefix: string) => {
    if (id === NOSTREAM) return
    if (id >= entries.length || visited.has(id)) throw damaged("the directory tree is broken")
    visited.add(id)
    const e = entries[id]
    walk(e.left, prefix)
    const path = prefix ? `${prefix}/${e.name}` : e.name
    if (e.type === TYPE_STREAM) {
      streams.set(path.toUpperCase(), e)
      shown.push(path)
    } else if (e.type === TYPE_STORAGE) {
      walk(e.child, path)
    }
    walk(e.right, prefix)
  }
  walk(root.child, "")

  const entryOf = (name: string): Entry => {
    const e = streams.get(name.toUpperCase())
    if (!e) throw `The Office 97-2003 file has no '${name}' stream.`
    return e
  }

  return {
    names: () => [...shown],
    has: (name) => streams.has(name.toUpperCase()),
    size: (name) => entryOf(name).size,
    startSector: (name) => entryOf(name).start,
    read: (name) => {
      const e = entryOf(name)
      return e.size < miniCutoff ? readMini(e.start, e.size) : readChain(e.start, e.size)
    },
  }
}
