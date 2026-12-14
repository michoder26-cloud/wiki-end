// Ports of the file commands in src-tauri/src/commands/fs.rs.
// Error strings match the Rust ones, because the UI shows them as-is.
import { recordFileVersion } from "../history"
import { baseName, extOf, isWithin, normalizeVirtualPath, parentOf, PathError } from "../paths"
import { FsError, osMessage, type Vfs } from "../vfs"
import { optBool, optInt, optStr, str, type Args } from "./args"

export interface FsContext {
  vfs: Vfs
  now: () => number
  orgToMarkdown: (content: string) => string
}

// fs.rs:20-32
const OFFICE_EXTS = ["doc", "docx", "docm", "ppt", "pps", "pot", "pptx", "pptm", "ppsx", "ppsm", "xls", "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf"]
const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tiff", "tif", "avif", "heic", "heif", "svg"]
const MEDIA_EXTS = ["mp4", "webm", "mov", "avi", "mkv", "flv", "wmv", "m4v", "mp3", "wav", "ogg", "flac", "aac", "m4a", "wma"]
const EBOOK_EXTS = ["epub", "mobi"]
const LEGACY_DOC_EXTS = ["pages", "numbers", "key"]
const OFFICE_CACHE_FORMAT = "anydoc-0.1.6-v1"
const INVALID_UTF8 = "stream did not contain valid UTF-8"

/** Normalise a client path, keeping the Rust "requires an absolute path" wording. */
export function vpath(input: unknown, op: string): string {
  if (typeof input === "string" && input.length > 0 && !/^[\\/]/.test(input) && !/^[A-Za-z]:[\\/]/.test(input)) {
    throw `${op} requires an absolute path; got relative path '${input}'`
  }
  try {
    return normalizeVirtualPath(input, op)
  } catch (e) {
    throw e instanceof PathError ? e.message : String(e)
  }
}

const cachePathFor = (p: string) => `${parentOf(p)}/.cache/${baseName(p)}.txt`
const cacheFormatPathFor = (p: string) => `${cachePathFor(p)}.parser`

/** fs.rs:186-203 (read_preprocessed_cache, also used by the agent's source.search). */
export function readCache(vfs: Vfs, p: string): string | null {
  const cachePath = cachePathFor(p)
  if (OFFICE_EXTS.includes(extOf(p))) {
    try {
      if (vfs.readText(cacheFormatPathFor(p)).trim() !== OFFICE_CACHE_FORMAT) return null
    } catch {
      return null
    }
  }
  const orig = vfs.stat(p)
  const cache = vfs.stat(cachePath)
  if (!orig || !cache || cache.isDir) return null
  if (cache.mtime < orig.mtime) return null
  try {
    return vfs.readText(cachePath)
  } catch {
    return null
  }
}

/** fs.rs:215-235 */
function writeCache(vfs: Vfs, p: string, text: string): void {
  const cachePath = cachePathFor(p)
  try {
    vfs.mkdirp(parentOf(cachePath))
  } catch (e) {
    throw `Failed to create preprocessing cache directory: ${osMessage(e)}`
  }
  const office = OFFICE_EXTS.includes(extOf(p))
  if (office && vfs.exists(cacheFormatPathFor(p))) vfs.remove(cacheFormatPathFor(p))
  try {
    vfs.writeText(cachePath, text)
  } catch (e) {
    throw `Failed to write cache: ${osMessage(e)}`
  }
  if (office) vfs.writeText(cacheFormatPathFor(p), OFFICE_CACHE_FORMAT)
}

function notAvailable(ext: string, p: string): never {
  throw `Text extraction for .${ext} files is not available in the web version yet. Add a text or Markdown version of '${baseName(p)}' instead.`
}

function readOrg(ctx: FsContext, p: string): string {
  try {
    return ctx.orgToMarkdown(ctx.vfs.readText(p))
  } catch (e) {
    const msg = e instanceof TypeError ? INVALID_UTF8 : osMessage(e)
    throw `Failed to read Org file '${p}': ${msg}`
  }
}

export function readFile(ctx: FsContext, args: Args): string {
  const p = vpath(str(args, "path", "read_file"), "read_file")
  const { vfs } = ctx
  const ext = extOf(p)
  const cached = readCache(vfs, p)
  if (cached !== null) return cached
  if (ext === "pdf" || OFFICE_EXTS.includes(ext) || EBOOK_EXTS.includes(ext)) notAvailable(ext, p)
  if (ext === "org") return readOrg(ctx, p)
  if (IMAGE_EXTS.includes(ext)) {
    const size = vfs.stat(p)?.size ?? 0
    return `[Image: ${baseName(p)} (${(size / 1024).toFixed(1)} KB)]`
  }
  if (MEDIA_EXTS.includes(ext)) {
    const size = vfs.stat(p)?.size ?? 0
    return `[Media: ${baseName(p)} (${(size / 1048576).toFixed(1)} MB)]`
  }
  if (LEGACY_DOC_EXTS.includes(ext)) {
    return `[Document: ${baseName(p)} — text extraction not supported for .${ext} format]`
  }
  const meta = vfs.stat(p)
  if (!meta) throw `File does not exist: '${p}'`
  try {
    return vfs.readText(p)
  } catch (e) {
    const msg = e instanceof TypeError ? INVALID_UTF8 : osMessage(e)
    throw `Failed to read file '${p}' as text: ${msg} (likely binary, locked, or non-UTF-8)`
  }
}

export function preprocessFile(ctx: FsContext, args: Args): string {
  const p = vpath(str(args, "path", "preprocess_file"), "preprocess_file")
  const ext = extOf(p)
  if (ext === "pdf" || OFFICE_EXTS.includes(ext) || EBOOK_EXTS.includes(ext)) notAvailable(ext, p)
  if (ext !== "org") return "no preprocessing needed"
  const text = readOrg(ctx, p)
  writeCache(ctx.vfs, p, text)
  return text
}

function ensureParentOrThrow(vfs: Vfs, p: string, original: string): void {
  try {
    vfs.ensureParent(p)
  } catch (e) {
    throw `Failed to create parent dirs for '${original}': ${osMessage(e)}`
  }
}

/** write_file and write_file_atomic share this (the VFS write is already atomic). */
function writeTextWithHistory(ctx: FsContext, op: string, args: Args, tool: string): null {
  const raw = str(args, "path", op)
  const p = vpath(raw, op)
  const contents = str(args, "contents", op)
  ensureParentOrThrow(ctx.vfs, p, raw)
  recordFileVersion(ctx.vfs, p, "baseline", `before.${tool}`, ctx.now())
  try {
    ctx.vfs.writeText(p, contents)
  } catch (e) {
    throw `Failed to write file '${raw}': ${osMessage(e)}`
  }
  recordFileVersion(ctx.vfs, p, "human", tool, ctx.now())
  return null
}

export const writeFile = (ctx: FsContext, args: Args) => writeTextWithHistory(ctx, "write_file", args, "ui.write_file")
export const writeFileAtomic = (ctx: FsContext, args: Args) =>
  writeTextWithHistory(ctx, "write_file_atomic", args, "ui.write_file_atomic")

/** STANDARD base64 with padding required (fs.rs:1270). */
export function decodeBase64Strict(input: string): Uint8Array {
  if (input.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input)) {
    throw new Error("Invalid input length or symbol")
  }
  const bin = atob(input)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function encodeBase64(bytes: Uint8Array): string {
  let bin = ""
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(bin)
}

export function writeFileBase64(ctx: FsContext, args: Args): null {
  const raw = str(args, "path", "write_file_base64")
  const p = vpath(raw, "write_file_base64")
  let bytes: Uint8Array
  try {
    bytes = decodeBase64Strict(str(args, "base64", "write_file_base64"))
  } catch (e) {
    throw `Invalid base64 for '${raw}': ${(e as Error).message}`
  }
  ensureParentOrThrow(ctx.vfs, p, raw)
  try {
    ctx.vfs.writeBytes(p, bytes)
  } catch (e) {
    throw `Failed to write binary file '${raw}': ${osMessage(e)}`
  }
  return null
}

interface FileNode {
  name: string
  path: string
  is_dir: boolean
  children?: FileNode[]
}

/** fs.rs:1568-1657 */
export function listDirectory(ctx: FsContext, args: Args): FileNode[] {
  const raw = str(args, "path", "list_directory")
  const includeHidden = optBool(args, "includeHidden") ?? false
  const maxDepth = Math.min(Math.max(optInt(args, "maxDepth") ?? 30, 1), 30)
  let p: string
  try {
    p = normalizeVirtualPath(raw, "list_directory")
  } catch {
    throw `Path does not exist: '${raw}'`
  }
  const meta = ctx.vfs.stat(p)
  if (!meta) throw `Path does not exist: '${raw}'`
  if (!meta.isDir) throw `Path is not a directory: '${raw}'`
  const build = (dir: string, depth: number): FileNode[] => {
    if (depth >= maxDepth) return []
    const nodes: FileNode[] = []
    for (const e of ctx.vfs.sortedChildren(dir)) {
      if (!includeHidden && e.name.startsWith(".")) continue
      const node: FileNode = { name: e.name, path: e.path, is_dir: e.isDir }
      if (e.isDir) {
        const kids = build(e.path, depth + 1)
        if (kids.length) node.children = kids
      }
      nodes.push(node)
    }
    return nodes
  }
  return build(p, 0)
}

export function copyFile(ctx: FsContext, args: Args): null {
  const source = str(args, "source", "copy_file")
  const destination = str(args, "destination", "copy_file")
  const fail = (e: unknown): never => {
    throw `Failed to copy '${source}' to '${destination}': ${typeof e === "string" ? e : osMessage(e)}`
  }
  let src = ""
  let dst = ""
  try {
    src = normalizeVirtualPath(source, "copy_file")
    dst = normalizeVirtualPath(destination, "copy_file")
  } catch (e) {
    fail((e as Error).message)
  }
  try {
    ctx.vfs.ensureParent(dst)
  } catch (e) {
    throw `Failed to create parent dirs: ${osMessage(e)}`
  }
  try {
    ctx.vfs.writeBytes(dst, ctx.vfs.readBytes(src))
  } catch (e) {
    fail(e)
  }
  return null
}

/** fs.rs:1682-1734. Order follows the stored listing (Rust read_dir order is unspecified). */
export function copyDirectory(ctx: FsContext, args: Args): string[] {
  const source = str(args, "source", "copy_directory")
  const destination = str(args, "destination", "copy_directory")
  let src: string
  let dst: string
  try {
    src = normalizeVirtualPath(source, "copy_directory")
    dst = normalizeVirtualPath(destination, "copy_directory")
  } catch (e) {
    throw (e as Error).message
  }
  if (!ctx.vfs.stat(src)?.isDir) throw `'${source}' is not a directory`
  if (isWithin(dst, src)) throw `Failed to create dir '${dst}': cannot copy a directory into itself`
  const copied: string[] = []
  const walk = (from: string, to: string) => {
    try {
      ctx.vfs.mkdirp(to)
    } catch (e) {
      throw `Failed to create dir '${to}': ${osMessage(e)}`
    }
    for (const e of ctx.vfs.sortedChildren(from)) {
      if (e.name.startsWith(".")) continue
      const target = `${to}/${e.name}`
      if (e.isDir) {
        walk(e.path, target)
      } else {
        try {
          ctx.vfs.writeBytes(target, ctx.vfs.readBytes(e.path))
        } catch (err) {
          throw `Failed to copy '${e.path}': ${osMessage(err)}`
        }
        copied.push(target)
      }
    }
  }
  walk(src, dst)
  return copied
}

export function deleteFile(ctx: FsContext, args: Args): null {
  const raw = str(args, "path", "delete_file")
  let p: string
  try {
    p = normalizeVirtualPath(raw, "delete_file")
  } catch (e) {
    throw `Failed to delete file '${raw}': ${(e as Error).message}`
  }
  const meta = ctx.vfs.stat(p)
  if (!meta) throw `Failed to delete file '${raw}': No such file or directory (os error 2)`
  // Deleting a root would wipe every wiki at once; a single project folder is fine.
  if (p === "/projects" || p === "/uploads") {
    throw `Failed to delete directory '${raw}': refusing to delete a storage root`
  }
  ctx.vfs.remove(p)
  return null
}

export function createDirectory(ctx: FsContext, args: Args): null {
  const raw = str(args, "path", "create_directory")
  const p = vpath(raw, "create_directory")
  try {
    ctx.vfs.mkdirp(p)
  } catch (e) {
    throw `Failed to create directory '${raw}': ${osMessage(e)}`
  }
  return null
}

export function fileExists(ctx: FsContext, args: Args): boolean {
  const raw = optStr(args, "path")
  if (raw === undefined) return false
  try {
    return ctx.vfs.exists(normalizeVirtualPath(raw))
  } catch {
    return false
  }
}

function statOrThrow(ctx: FsContext, raw: string, prefix: string) {
  let p: string
  try {
    p = normalizeVirtualPath(raw)
  } catch (e) {
    throw `${prefix} '${raw}': ${(e as Error).message}`
  }
  const meta = ctx.vfs.stat(p)
  if (!meta) throw `${prefix} '${raw}': No such file or directory (os error 2)`
  return { p, meta }
}

export function getFileModifiedTime(ctx: FsContext, args: Args): number {
  return statOrThrow(ctx, str(args, "path", "get_file_modified_time"), "Failed to get metadata for").meta.mtime
}

export function getFileSize(ctx: FsContext, args: Args): number {
  const { meta } = statOrThrow(ctx, str(args, "path", "get_file_size"), "Failed to get metadata for")
  return meta.isDir ? 0 : meta.size
}

export function getFileMd5(ctx: FsContext, args: Args): string {
  const raw = str(args, "path", "get_file_md5")
  const { meta } = statOrThrow(ctx, raw, "Failed to open file")
  if (meta.isDir || !meta.md5) throw `Failed to read file '${raw}': Is a directory (os error 21)`
  return meta.md5
}

/** fs.rs:1970-2001 */
const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  tiff: "image/tiff",
  tif: "image/tiff",
  svg: "image/svg+xml",
  pdf: "application/pdf",
}

export function mimeFor(path: string): string {
  return MIME_BY_EXT[extOf(path)] ?? "application/octet-stream"
}

/**
 * Types GET /api/file serves with (wiki-end only). Wider than `mimeFor`, which
 * copies the Rust table used by read_file_as_base64: the app also points
 * <video>, <audio> and its sandboxed HTML preview at /api/file.
 */
const SERVE_EXTRA: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
}

export function serveMimeFor(path: string): string {
  return SERVE_EXTRA[extOf(path)] ?? mimeFor(path)
}

export function readFileAsBase64(ctx: FsContext, args: Args): { base64: string; mimeType: string } {
  const raw = str(args, "path", "read_file_as_base64")
  let bytes: Uint8Array
  try {
    bytes = ctx.vfs.readBytes(normalizeVirtualPath(raw))
  } catch (e) {
    throw `Failed to read '${raw}': ${e instanceof FsError ? e.message : (e as Error).message}`
  }
  return { base64: encodeBase64(bytes), mimeType: mimeFor(raw) }
}

/** fs.rs:1346-1384 */
export function applyTextSelectionEdit(ctx: FsContext, args: Args): string {
  const op = "apply_text_selection_edit"
  const projectRaw = str(args, "projectPath", op)
  const fileRaw = str(args, "filePath", op)
  const prefix = str(args, "prefix", op)
  const selectedText = str(args, "selectedText", op)
  const suffix = str(args, "suffix", op)
  const replacement = str(args, "replacement", op)
  let project: string
  let file: string
  try {
    project = normalizeVirtualPath(projectRaw)
  } catch (e) {
    throw `Failed to resolve project path: ${(e as Error).message}`
  }
  if (!ctx.vfs.exists(project)) throw "Failed to resolve project path: No such file or directory (os error 2)"
  try {
    file = normalizeVirtualPath(fileRaw)
  } catch (e) {
    throw `Failed to resolve selected file: ${(e as Error).message}`
  }
  const meta = ctx.vfs.stat(file)
  if (!meta) throw "Failed to resolve selected file: No such file or directory (os error 2)"
  if (!isWithin(file, project) || meta.isDir) {
    throw "Selection edit target must be an existing file inside the project"
  }
  let current: string
  try {
    current = ctx.vfs.readText(file)
  } catch (e) {
    throw `Failed to read selection edit target: ${e instanceof TypeError ? INVALID_UTF8 : osMessage(e)}`
  }
  if (current !== prefix + selectedText + suffix) {
    throw "The file changed after the selection was captured. Re-select the text before applying the Agent suggestion."
  }
  const updated = prefix + replacement + suffix
  recordFileVersion(ctx.vfs, file, "baseline", "before.agent.selection_edit", ctx.now())
  try {
    ctx.vfs.writeText(file, updated)
  } catch (e) {
    throw `Failed to apply Agent selection edit: ${osMessage(e)}`
  }
  recordFileVersion(ctx.vfs, file, "agent", "agent.selection_edit", ctx.now())
  return updated
}
