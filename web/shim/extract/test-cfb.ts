/**
 * Test helper (not shipped code): builds small OLE compound files in memory so
 * the cfb / xls tests can make hostile directory trees and big streams that the
 * real fixtures do not have.
 *
 * 512-byte sectors, FAT sectors first, then the directory, then each stream in
 * one run of sectors. The mini stream is never used (cut-off 0), so every
 * stream lives in regular sectors. No DIFAT sectors: up to 109 FAT sectors.
 */

export interface CfbEntry {
  name: string
  /** 1 storage, 2 stream, 5 root (entry 0 must be the root). */
  type: number
  left?: number
  right?: number
  child?: number
  data?: Uint8Array
}

export const NOSTREAM = 0xffffffff
const ENDOFCHAIN = 0xfffffffe
const FREESECT = 0xffffffff
const FATSECT = 0xfffffffd
const SECTOR = 512
const PER_SECTOR = SECTOR / 4

export function cfbOf(entries: CfbEntry[]): Uint8Array {
  const dirSectors = Math.ceil((entries.length * 128) / SECTOR)
  const streamSectors = entries.map((e) => Math.ceil((e.data?.length ?? 0) / SECTOR))
  const dataSectors = dirSectors + streamSectors.reduce((a, b) => a + b, 0)
  let fatSectors = 1
  while (fatSectors * PER_SECTOR < fatSectors + dataSectors) fatSectors++
  if (fatSectors > 109) throw new Error("test file too big for a header-only DIFAT")
  const total = fatSectors + dataSectors
  const out = new Uint8Array(SECTOR * (1 + total))
  const dv = new DataView(out.buffer)

  // header
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  dv.setUint16(0x18, 0x3e, true)
  dv.setUint16(0x1a, 3, true)
  dv.setUint16(0x1c, 0xfffe, true)
  dv.setUint16(0x1e, 9, true)
  dv.setUint16(0x20, 6, true)
  dv.setUint32(0x2c, fatSectors, true)
  dv.setUint32(0x30, fatSectors, true) // first directory sector
  dv.setUint32(0x38, 0, true) // mini stream cut-off: nothing goes in the mini stream
  dv.setUint32(0x3c, ENDOFCHAIN, true)
  dv.setUint32(0x40, 0, true)
  dv.setUint32(0x44, ENDOFCHAIN, true)
  dv.setUint32(0x48, 0, true)
  for (let i = 0; i < 109; i++) dv.setUint32(0x4c + 4 * i, i < fatSectors ? i : FREESECT, true)

  // FAT
  const fat = new Uint32Array(fatSectors * PER_SECTOR).fill(FREESECT)
  for (let i = 0; i < fatSectors; i++) fat[i] = FATSECT
  const run = (start: number, n: number) => {
    for (let k = 0; k < n; k++) fat[start + k] = k === n - 1 ? ENDOFCHAIN : start + k + 1
  }
  run(fatSectors, dirSectors)
  const starts: number[] = []
  let next = fatSectors + dirSectors
  entries.forEach((_, i) => {
    starts.push(streamSectors[i] ? next : ENDOFCHAIN)
    run(next, streamSectors[i])
    next += streamSectors[i]
  })
  fat.forEach((v, i) => dv.setUint32(SECTOR + 4 * i, v, true))

  // directory (padded with empty entries)
  const dirAt = SECTOR * (1 + fatSectors)
  for (let i = 0; i < (dirSectors * SECTOR) / 128; i++) {
    const at = dirAt + 128 * i
    const e = entries[i]
    dv.setUint32(at + 0x44, e?.left ?? NOSTREAM, true)
    dv.setUint32(at + 0x48, e?.right ?? NOSTREAM, true)
    dv.setUint32(at + 0x4c, e?.child ?? NOSTREAM, true)
    if (!e) continue
    const name = e.name.slice(0, 31)
    for (let k = 0; k < name.length; k++) dv.setUint16(at + 2 * k, name.charCodeAt(k), true)
    dv.setUint16(at + 0x40, (name.length + 1) * 2, true)
    out[at + 0x42] = e.type
    dv.setUint32(at + 0x74, starts[i], true)
    dv.setUint32(at + 0x78, e.data?.length ?? 0, true)
  }

  // stream data
  entries.forEach((e, i) => {
    if (e.data?.length) out.set(e.data, SECTOR * (1 + starts[i]))
  })
  return out
}
