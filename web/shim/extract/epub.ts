/**
 * EPUB → Markdown, a port of `extract_epub` (ebook.rs): the same safety
 * limits and messages, container.xml → OPF → spine order, a metadata header,
 * and one `## Chapter i · path` section per non-empty chapter.
 */
import { htmlToText } from "./html-text"
import { attr, childElements, findAll, findFirst, localName, parseXml, textContent } from "./xml"
import { errorText, isUnsafeZipName, normalizeZipPath, openZip, readCentralDirectory } from "./zip"

const MB = 1024 * 1024

export interface EbookLimits {
  maxFileBytes: number
  maxEntries: number
  maxExpandedBytes: number
  maxRatio: number
  maxChapterBytes: number
  maxOutputBytes: number
  maxChapters: number
}

export const EPUB_LIMITS: EbookLimits = {
  maxFileBytes: 100 * MB,
  maxEntries: 10_000,
  maxExpandedBytes: 512 * MB,
  maxRatio: 200,
  maxChapterBytes: 16 * MB,
  maxOutputBytes: 32 * MB,
  maxChapters: 10_000,
}

const mb = (n: number) => Math.floor(n / MB)

export function utf8Length(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/** Rust `char::is_control` (general category Cc). */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

/** ebook.rs `safe_inline_text`: controls → spaces, at most `max` chars, whitespace collapsed. */
export function safeInlineText(value: string, max: number): string {
  const chars = Array.from(value.replace(CONTROL, " ")).slice(0, max).join("")
  return chars.split(/\s+/).filter(Boolean).join(" ").trim()
}

export function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ""
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  return stem || "Untitled ebook"
}

const nonEmpty = (v: string | undefined) => (v !== undefined && v.trim() ? v.trim() : undefined)

export function ebookHeader(title: string, author: string | undefined, language: string | undefined, publisher: string | undefined, format: string): string {
  let out = `# ${safeInlineText(title, 500)}\n\n## Book metadata\n\n- Format: ${format.toUpperCase()}\n`
  const a = nonEmpty(author)
  const l = nonEmpty(language)
  const p = nonEmpty(publisher)
  if (a) out += `- Author: ${safeInlineText(a, 1000)}\n`
  if (l) out += `- Language: ${safeInlineText(l, 100)}\n`
  if (p) out += `- Publisher: ${safeInlineText(p, 1000)}\n`
  return out + "\n## Contents"
}

/** Appends with the 32 MB output cap (ebook.rs `push_bounded`). */
export class BoundedText {
  text: string
  private bytes: number
  constructor(start: string, private readonly max: number) {
    this.text = start
    this.bytes = utf8Length(start)
  }
  push(value: string): void {
    const n = utf8Length(value)
    if (this.bytes + n > this.max) throw `Extracted ebook text exceeds the ${mb(this.max)} MB safety limit`
    this.text += value
    this.bytes += n
  }
}

export function checkEbookSize(bytes: Uint8Array, limits: EbookLimits = EPUB_LIMITS): void {
  if (bytes.length > limits.maxFileBytes) throw `Ebook exceeds the ${mb(limits.maxFileBytes)} MB extraction limit`
}

function isTextEntry(name: string): boolean {
  return /\.(html|htm|xhtml|xml)$/i.test(name)
}

function validateArchive(bytes: Uint8Array, limits: EbookLimits): void {
  let entries
  try {
    entries = readCentralDirectory(bytes)
  } catch (e) {
    throw `Invalid EPUB ZIP container: ${errorText(e)}`
  }
  if (entries.length > limits.maxEntries) {
    throw `EPUB contains too many archive entries (${entries.length} > ${limits.maxEntries})`
  }
  let expanded = 0
  for (const entry of entries) {
    if (isUnsafeZipName(entry.name)) throw `EPUB contains an unsafe archive path: ${entry.name}`
    if (isTextEntry(entry.name) && entry.uncompressedSize > limits.maxChapterBytes) {
      throw `EPUB text entry '${entry.name}' exceeds the ${mb(limits.maxChapterBytes)} MB safety limit`
    }
    expanded += entry.uncompressedSize
    if (expanded > limits.maxExpandedBytes) throw `EPUB expanded content exceeds the ${mb(limits.maxExpandedBytes)} MB safety limit`
    if (
      entry.uncompressedSize > MB &&
      entry.compressedSize > 0 &&
      Math.floor(entry.uncompressedSize / entry.compressedSize) > limits.maxRatio
    ) {
      throw `EPUB entry has an unsafe compression ratio: ${entry.name}`
    }
  }
}

function safeDecodeUri(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const utf8 = new TextDecoder("utf-8")

export async function extractEpub(bytes: Uint8Array, path: string, limits: EbookLimits = EPUB_LIMITS): Promise<string> {
  checkEbookSize(bytes, limits)
  validateArchive(bytes, limits)
  const parseError = (detail: string) => `Failed to parse EPUB '${path}': ${detail}`

  let zip
  try {
    zip = await openZip(bytes)
  } catch (e) {
    throw parseError(errorText(e))
  }
  const containerXml = await zip.readText("META-INF/container.xml")
  if (containerXml === null) throw parseError("Invalid EPUB: META-INF/container.xml not found")
  const rootfile = findFirst(parseXml(containerXml), "rootfile")
  const opfPath = rootfile ? attr(rootfile, "full-path") : undefined
  if (!opfPath) throw parseError("Invalid EPUB: no rootfile in container.xml")
  const opfXml = await zip.readText(normalizeZipPath(opfPath))
  if (opfXml === null) throw parseError(`Invalid EPUB: ${opfPath} not found`)
  const opf = parseXml(opfXml)
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : ""

  const metadata = findFirst(opf, "metadata")
  const meta = (local: string): string | undefined => {
    if (!metadata) return undefined
    const el = findAll(metadata, local)[0]
    return el ? textContent(el).trim() : undefined
  }
  const title = nonEmpty(meta("title")) ?? fileStem(path)

  const manifest = new Map<string, { href: string; mediaType: string }>()
  const manifestEl = findFirst(opf, "manifest")
  if (manifestEl) {
    for (const item of childElements(manifestEl, "item")) {
      const id = attr(item, "id")
      if (id) manifest.set(id, { href: attr(item, "href") ?? "", mediaType: attr(item, "media-type") ?? "" })
    }
  }
  const spineEl = findFirst(opf, "spine")
  const spine = spineEl ? childElements(spineEl).filter((e) => localName(e.name) === "itemref").map((e) => attr(e, "idref") ?? "") : []

  const out = new BoundedText(ebookHeader(title, meta("creator"), meta("language"), meta("publisher"), "epub"), limits.maxOutputBytes)
  let extracted = 0
  const count = Math.min(spine.length, limits.maxChapters)
  for (let index = 0; index < count; index++) {
    const item = manifest.get(spine[index])
    if (!item) continue
    const href = item.href.split("#")[0]
    const chapterPath = opfDir ? `${opfDir}/${href}` : href
    const chapterBytes =
      (await zip.readBytes(normalizeZipPath(chapterPath))) ?? (await zip.readBytes(normalizeZipPath(safeDecodeUri(chapterPath))))
    if (chapterBytes === null) continue
    if (!item.mediaType.includes("html") && !item.mediaType.includes("xml")) continue
    if (chapterBytes.length > limits.maxChapterBytes) {
      throw `EPUB chapter ${index + 1} exceeds the ${mb(limits.maxChapterBytes)} MB safety limit`
    }
    const text = htmlToText(utf8.decode(chapterBytes)).trim()
    if (!text) continue
    out.push(`\n\n## Chapter ${index + 1} · ${safeInlineText(safeDecodeUri(chapterPath), 240)}\n\n${text}`)
    extracted++
  }
  if (extracted === 0) throw "EPUB contains no extractable chapter text"
  return out.text
}
