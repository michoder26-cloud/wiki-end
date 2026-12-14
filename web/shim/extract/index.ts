/**
 * Format dispatch for browser-side text extraction: bytes + path → the
 * Markdown / text the desktop's `read_file` / `preprocess_file` would give.
 *
 * Errors are thrown as plain strings, like the Rust commands' `Err(String)`.
 */
import { extractDocx } from "./docx"
import { extractEpub } from "./epub"
import { extractOdfText } from "./odf"
import { extractPdfText, type PdfjsModule } from "./pdf"
import { extractPptx } from "./pptx"
import { extractSpreadsheet } from "./sheet"

/** fs.rs OFFICE_EXTS: the cache for these needs the `.txt.parser` marker. */
export const OFFICE_EXTS = ["doc", "docx", "docm", "ppt", "pps", "pot", "pptx", "pptm", "ppsx", "ppsm", "xls", "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf"]
export const OFFICE_CACHE_FORMAT = "anydoc-0.1.6-v1"

type ZipExtractor = (bytes: Uint8Array, path: string) => Promise<string>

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

/** Extractors that need no pdf.js (safe to run in a Web Worker). */
export async function extractZipDocument(bytes: Uint8Array, path: string): Promise<string> {
  const ext = extOf(path)
  const extractor = ZIP_EXTRACTORS[ext]
  if (!extractor) throw notAvailableMessage(path)
  if (OOXML.has(ext) && isCompoundFile(bytes)) throw "Encrypted or password-protected documents are not supported"
  return extractor(bytes, path)
}

export async function extractDocumentText(bytes: Uint8Array, path: string, pdfjs?: () => Promise<PdfjsModule>): Promise<string> {
  if (extOf(path) === "pdf") {
    if (!pdfjs) throw notAvailableMessage(path)
    return extractPdfText(bytes, path, await pdfjs())
  }
  return extractZipDocument(bytes, path)
}
