export interface CompoundFile {
  names(): string[]
  has(name: string): boolean
  size(name: string): number
  startSector(name: string): number
  read(name: string): Uint8Array
}
export function openCompoundFile(_bytes: Uint8Array): CompoundFile {
  throw "not implemented"
}
