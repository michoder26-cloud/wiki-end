/**
 * Format dispatch for browser-side text extraction: bytes + path → the
 * Markdown / text the desktop's `read_file` / `preprocess_file` would give.
 *
 * Errors are thrown as plain strings, like the Rust commands' `Err(String)`.
 */
import { extractDoc } from "./doc"
import { extractDocx } from "./docx"
import { extractEpub } from "./epub"
import { extractMobi } from "./mobi"
import { extractOdfText } from "./odf"
import { extractPdfText, type PdfjsModule } from "./pdf"
import { extractPpt } from "./ppt"
import { extractPptx } from "./pptx"
import { extractRtf } from "./rtf"
import { extractSpreadsheet } from "./sheet"
import { extractXls } from "./xls"
import { extractXlsb } from "./xlsb"

/** fs.rs OFFICE_EXTS: the cache for these needs the `.txt.parser` marker. */
export const OFFICE_EXTS = ["doc", "docx", "docm", "ppt", "pps", "pot", "pptx", "pptm", "ppsx", "ppsm", "xls", "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf"]
export const OFFICE_CACHE_FORMAT = "anydoc-0.1.6-v1"

type ZipExtractor = (bytes: Uint8Array, path: string) => Promise<string>

// (rtf and mobi are not zips, but they share this table: no pdf.js, safe in a Worker.)

/**
 * Formats with a browser parser. The macro-enabled and show variants are the
 * same OOXML packages as docx / pptx / xlsx (desktop reads them with AnyDoc).
 */
const ZIP_EXTRACTORS: Record<string, ZipExtractor> = {
  docx: extractDocx,
  docm: extractDocx,
  pptx: extractPptx,
  pptm: extractPptx,
  ppsx: extractPptx,
  ppsm: extractPptx,
  xlsx: extractSpreadsheet,
  xlsm: extractSpreadsheet,
  ods: extractSpreadsheet,
  odt: extractOdfText,
  odp: extractOdfText,
  epub: extractEpub,
  mobi: extractMobi,
  rtf: async (bytes, path) => extractRtf(bytes, path),
  // Office 97-2003 (OLE compound files) and the Excel binary workbook.
  doc: async (bytes, path) => (isRtf(bytes) ? extractRtf(bytes, path) : extractDoc(bytes, path)),
  xls: extractXls,
  xlsb: extractXlsb,
  ppt: extractPpt,
  pps: extractPpt,
  pot: extractPpt,
}

/** Word and WordPad can save RTF under a .doc name. */
function isRtf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) === "{\\rtf"
}

/** Office formats with no browser parser (none left; kept so a new format falls back to the server's message). */
const LEGACY_EXTS = new Set(OFFICE_EXTS.filter((e) => !(e in ZIP_EXTRACTORS)))

export function isLegacyFormat(path: string): boolean {
  return LEGACY_EXTS.has(extOf(path))
}

export const EXTRACTABLE_EXTS = new Set(["pdf", ...Object.keys(ZIP_EXTRACTORS)])

export function extOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ""
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

export function baseNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/** The server's wording for a format the web version cannot read. */
export function notAvailableMessage(path: string): string {
  return `Text extraction for .${extOf(path)} files is not available in the web version yet. Add a text or Markdown version of '${baseNameOf(path)}' instead.`
}

const OOXML = new Set(["docx", "docm", "pptx", "pptm", "ppsx", "ppsm", "xlsx", "xlsm"])

/** Encrypted OOXML files are OLE compound files (EncryptedPackage), not zips. */
function isCompoundFile(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 && bytes[4] === 0xa1 && bytes[5] === 0xb1
}

/** Every extractor except PDF: needs no pdf.js, so it can run in a Web Worker. */
export async function extractZipDocument(bytes: Uint8Array, path: string): Promise<string> {
  const ext = extOf(path)
  const extractor = ZIP_EXTRACTORS[ext]
  if (!extractor) throw notAvailableMessage(path)
  if (OOXML.has(ext) && isCompoundFile(bytes)) throw "Encrypted or password-protected documents are not supported"
  try {
    return await extractor(bytes, path)
  } catch (e) {
    // Readers throw plain strings. Anything else (RangeError: out of stack or memory, a TypeError
    // from a file shaped in a way no check caught) would reach the user raw: say it in words instead.
    if (typeof e === "string") throw e
    throw `Failed to read '${baseNameOf(path)}': the document is too large or damaged.`
  }
}

export async function extractDocumentText(bytes: Uint8Array, path: string, pdfjs?: () => Promise<PdfjsModule>): Promise<string> {
  if (extOf(path) === "pdf") {
    if (!pdfjs) throw notAvailableMessage(path)
    return extractPdfText(bytes, path, await pdfjs())
  }
  return extractZipDocument(bytes, path)
}
