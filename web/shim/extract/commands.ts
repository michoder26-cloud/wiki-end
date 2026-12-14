/**
 * Browser-side handlers for the desktop's document commands. The main session
 * registers them in web/shim/core.ts in front of the server round trip:
 *
 *   const handler = EXTRACT_COMMANDS[cmd]
 *   if (handler) return handler(args, serverInvoke)
 *
 * `next(cmd, args)` must reach the SERVER (POST /api/invoke) and must not go
 * through EXTRACT_COMMANDS again. It is used for: the command itself
 * (read_file / preprocess_file, for the cache check and every non-document
 * path), read_file_as_base64 (download), write_file_base64 (cache and image
 * files) and delete_file (the stale `.txt.parser` marker).
 *
 * Commands:
 *   read_file {path, extractImages?}, preprocess_file {path}
 *     → string, as fs.rs; documents are extracted here when the server answers
 *       "Text extraction for .<ext> files is not available in the web version"
 *   extract_and_save_pdf_images_cmd, extract_and_save_office_images_cmd
 *     {sourcePath, destDir, relTo} → SavedImage[] (extract_images.rs)
 *
 * The cache is written with write_file_base64, not write_file: write_file also
 * records a file-history version, and the desktop's write_cache does not.
 */
import { EXTRACTABLE_EXTS, extOf, extractDocumentText, OFFICE_CACHE_FORMAT, OFFICE_EXTS, baseNameOf } from "./index"
import { extractOfficeImages } from "./office-images"
import { extractPdfImages, extractPdfMarkdown, extractPdfText, type PdfjsModule } from "./pdf"
import { loadPdfjs } from "./pdfjs-loader"
import { extractZipInWorker } from "./worker-client"
import { errorText } from "./zip"

export type InvokeArgs = Record<string, unknown>
/** Forwards a command to the server; rejects with the server's error string. */
export type InvokeNext = (cmd: string, args: InvokeArgs) => Promise<unknown>
export type ExtractCommand = (args: InvokeArgs, next: InvokeNext) => Promise<unknown>

export interface SavedImage {
  index: number
  mimeType: string
  page: number | null
  width: number
  height: number
  relPath: string
  absPath: string
  sha256: string
}

export interface ExtractDeps {
  loadPdfjs: () => Promise<PdfjsModule>
  /** Run DOCX / PPTX / XLSX / ODF / EPUB parsing in a module Web Worker when possible. */
  runInWorker: boolean
}

const NOT_AVAILABLE = /^Text extraction for \.[^\s]+ files is not available in the web version/

export function isExtractable(path: string): boolean {
  return EXTRACTABLE_EXTS.has(extOf(path))
}

// ── helpers ──────────────────────────────────────────────────────────────

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource))
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")
}

const parentOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/"))) || "/"
const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p)

async function download(path: string, next: InvokeNext): Promise<Uint8Array> {
  const file = (await next("read_file_as_base64", { path })) as { base64?: unknown } | null
  if (!file || typeof file.base64 !== "string") throw `Failed to read '${path}': invalid response`
  return base64ToBytes(file.base64)
}

/** write_cache (fs.rs:215-235): marker removed first, text, then the marker for Office files. */
async function writeCache(path: string, text: string, next: InvokeNext): Promise<void> {
  const cachePath = `${parentOf(path)}/.cache/${baseNameOf(path)}.txt`
  const markerPath = `${cachePath}.parser`
  const office = OFFICE_EXTS.includes(extOf(path))
  if (office) {
    // Rust ignores this failure too (`let _ = fs::remove_file`): usually "not found".
    await next("delete_file", { path: markerPath }).catch(() => {})
  }
  await next("write_file_base64", { path: cachePath, base64: bytesToBase64(new TextEncoder().encode(text)) })
  if (office) {
    await next("write_file_base64", { path: markerPath, base64: bytesToBase64(new TextEncoder().encode(OFFICE_CACHE_FORMAT)) })
  }
}

/** `<root>/wiki/media/<stem>` for a PDF directly in `<root>/raw/sources/` (fs.rs extract_pdf_text). */
function pdfMediaDir(path: string): string | null {
  const parts = path.split("/")
  const name = parts.pop() ?? ""
  if (parts.length < 3 || parts[parts.length - 1] !== "sources" || parts[parts.length - 2] !== "raw") return null
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  if (!stem) return null
  const root = parts.slice(0, -2).join("/")
  return `${root}/wiki/media/${stem}`
}

async function saveImage(bytes: Uint8Array, destDir: string, relTo: string, fileName: string, next: InvokeNext): Promise<[string, string]> {
  const abs = `${trimSlash(destDir)}/${fileName}`
  try {
    await next("write_file_base64", { path: abs, base64: bytesToBase64(bytes) })
  } catch (e) {
    throw `write '${abs}': ${errorText(e)}`
  }
  const base = trimSlash(relTo)
  const rel = abs.startsWith(`${base}/`) ? abs.slice(base.length + 1) : base === "/" && abs.startsWith("/") ? abs.slice(1) : fileName
  return [rel, abs]
}

function imageArgs(args: InvokeArgs, cmd: string): { sourcePath: string; destDir: string; relTo: string } {
  const get = (k: string) => {
    const v = args[k]
    if (typeof v !== "string") throw `invalid args \`${k}\` for command \`${cmd}\`: expected a string`
    return v
  }
  return { sourcePath: get("sourcePath"), destDir: get("destDir"), relTo: get("relTo") }
}

// ── commands ─────────────────────────────────────────────────────────────

export function createExtractCommands(overrides: Partial<ExtractDeps> = {}): Record<string, ExtractCommand> {
  const deps: ExtractDeps = { loadPdfjs, runInWorker: true, ...overrides }

  const extractText = (bytes: Uint8Array, path: string): Promise<string> =>
    extOf(path) !== "pdf" && deps.runInWorker ? extractZipInWorker(bytes, path) : extractDocumentText(bytes, path, deps.loadPdfjs)

  /** Asks the server first; returns undefined when it said the format needs the browser. */
  const askServer = async (cmd: string, args: InvokeArgs, next: InvokeNext): Promise<{ result: unknown } | undefined> => {
    try {
      return { result: await next(cmd, args) }
    } catch (e) {
      if (typeof e === "string" && NOT_AVAILABLE.test(e)) return undefined
      throw e
    }
  }

  return {
    async read_file(args, next) {
      const path = args.path
      if (typeof path !== "string" || !isExtractable(path)) return next("read_file", args)
      const server = await askServer("read_file", args, next)
      if (server) return server.result
      const bytes = await download(path, next)
      const mediaDir = extOf(path) === "pdf" && args.extractImages !== false ? pdfMediaDir(path) : null
      if (mediaDir) {
        // Like Rust: images are written next to the wiki and the result is not cached.
        return extractPdfMarkdown(bytes, path, await deps.loadPdfjs(), {
          urlPrefix: mediaDir,
          save: async (fileName, png) => {
            await next("write_file_base64", { path: `${mediaDir}/${fileName}`, base64: bytesToBase64(png) })
          },
        })
      }
      const text = await extractText(bytes, path)
      // Rust's read_file never writes the cache; doing it here saves a second
      // download, so a failure must not fail the read.
      await writeCache(path, text, next).catch(() => {})
      return text
    },

    async preprocess_file(args, next) {
      const path = args.path
      if (typeof path !== "string" || !isExtractable(path)) return next("preprocess_file", args)
      const server = await askServer("preprocess_file", args, next)
      if (server) return server.result
      const bytes = await download(path, next)
      const text = extOf(path) === "pdf" ? await extractPdfText(bytes, path, await deps.loadPdfjs()) : await extractText(bytes, path)
      await writeCache(path, text, next)
      return text
    },

    async extract_and_save_pdf_images_cmd(args, next) {
      const { sourcePath, destDir, relTo } = imageArgs(args, "extract_and_save_pdf_images_cmd")
      const bytes = await download(sourcePath, next)
      const images = await extractPdfImages(bytes, sourcePath, await deps.loadPdfjs())
      const out: SavedImage[] = []
      for (const img of images) {
        const [relPath, absPath] = await saveImage(img.png, destDir, relTo, `img-${img.index}.png`, next)
        out.push({ index: img.index, mimeType: "image/png", page: img.page, width: img.width, height: img.height, relPath, absPath, sha256: await sha256Hex(img.png) })
      }
      return out
    },

    async extract_and_save_office_images_cmd(args, next) {
      const { sourcePath, destDir, relTo } = imageArgs(args, "extract_and_save_office_images_cmd")
      const bytes = await download(sourcePath, next)
      const out: SavedImage[] = []
      for (const img of await extractOfficeImages(bytes, sourcePath)) {
        const [relPath, absPath] = await saveImage(img.bytes, destDir, relTo, `img-${img.index}.${img.ext}`, next)
        out.push({ index: img.index, mimeType: img.mimeType, page: img.page, width: img.width, height: img.height, relPath, absPath, sha256: await sha256Hex(img.bytes) })
      }
      return out
    },
  }
}

/** The handlers with browser defaults (lazy pdf.js, module worker for zip formats). */
export const EXTRACT_COMMANDS: Record<string, ExtractCommand> = createExtractCommands()
