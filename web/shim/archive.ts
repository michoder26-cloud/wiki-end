/**
 * Project export and import for the web build (desktop: project_maintenance.rs).
 *
 * The ZIP is built and read in the browser, because a Worker has too little
 * CPU for compression. Files travel through the existing file commands.
 *  - export_project_archive {projectPath, destination}: every file and folder
 *    of the project (hidden ones included) goes into a Deflate ZIP with
 *    project-relative names and explicit `dir/` entries; the browser downloads
 *    it under the destination's file name. Returns null.
 *  - import_project_archive {archivePath, destination}: the uploaded ZIP is
 *    checked first (entry count, symbolic links, unsafe names, expanded size,
 *    wiki/index.md present, destination empty), then written. Returns the
 *    destination.
 * Errors are bare strings with the desktop's wording.
 */
import JSZip from "jszip"

export interface ArchiveDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
  fetchBytes: (virtualPath: string) => Promise<Uint8Array>
  download: (fileName: string, bytes: Uint8Array) => Promise<void> | void
  /** Test hooks; the desktop limits are the defaults. */
  maxEntries?: number
  maxExpandedBytes?: number
  maxEntryBytes?: number
}

const MAX_ARCHIVE_ENTRIES = 100_000
const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024
/** The web store's per-file limit (web/worker/src/vfs.ts MAX_FILE_BYTES); the desktop has none. */
const MAX_ENTRY_BYTES = 25 * 1024 * 1024
const TOO_BIG = "Project archive exceeds 4 GB expanded limit"
const entryTooBig = (rel: string) => `Archive file is too large for the web version (at most 25 MB per file): ${rel}`
/** The desktop's LanceDB folder: the web version keeps vectors in its own store, so these files are dead weight. */
const isLanceDb = (rel: string) => rel === ".llm-wiki/lancedb" || rel.startsWith(".llm-wiki/lancedb/")
const PARALLEL = 4

type FileNode = { name: string; path: string; is_dir: boolean; children?: FileNode[] }

function asString(err: unknown): string {
  if (typeof err === "string") return err
  if (err instanceof Error) return err.message
  return String(err)
}

function trimSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, "") : p
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + "/")
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function inBatches<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]
      await work(item)
    }
  })
  await Promise.all(runners)
}

function flatten(nodes: FileNode[], out: FileNode[] = []): FileNode[] {
  for (const n of nodes) {
    out.push(n)
    if (n.children) flatten(n.children, out)
  }
  return out
}

export async function exportProjectArchive(args: Record<string, unknown>, deps: ArchiveDeps): Promise<null> {
  const projectPath = trimSlash(String(args.projectPath ?? ""))
  const destination = trimSlash(String(args.destination ?? ""))
  if (!projectPath.startsWith("/") || !destination.startsWith("/")) {
    throw "Project and archive paths must be absolute"
  }
  if (isInside(projectPath, destination)) throw "Export destination must be outside the project directory"

  const tree = (await deps.invoke("list_directory", { path: projectPath, includeHidden: true }).catch((e) => {
    throw asString(e)
  })) as FileNode[]
  const zip = new JSZip()
  const entries = flatten(tree)
  const rel = (p: string) => p.slice(projectPath.length + 1)
  for (const node of entries) if (node.is_dir) zip.folder(rel(node.path))
  const files = entries.filter((n) => !n.is_dir)
  await inBatches(files, async (node) => {
    const res = (await deps.invoke("read_file_as_base64", { path: node.path }).catch((e) => {
      throw asString(e)
    })) as { base64: string }
    zip.file(rel(node.path), fromBase64(res.base64))
  })
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  const fileName = destination.split("/").pop() || "project.llmwiki.zip"
  await deps.download(fileName, bytes)
  return null
}

/** Desktop rule (safe_relative): only plain name parts. Backslashes count as separators, as on Windows. */
function safeParts(name: string): string[] | null {
  const normal = name.replace(/\\/g, "/")
  if (normal.startsWith("/") || /^[A-Za-z]:/.test(normal)) return null
  const body = normal.endsWith("/") ? normal.slice(0, -1) : normal
  const parts = body.split("/")
  if (parts.length === 0 || parts.some((p) => p === "" || p === "." || p === "..")) return null
  return parts
}

interface ZipEntryInternals {
  /** JSZip rewrites names like "../x" in `name` and keeps the original here. */
  unsafeOriginalName?: string
  unixPermissions?: number | null
  _data?: { uncompressedSize?: number }
}

export async function importProjectArchive(args: Record<string, unknown>, deps: ArchiveDeps): Promise<string> {
  const archivePath = String(args.archivePath ?? "")
  const destination = trimSlash(String(args.destination ?? ""))
  if (!archivePath.startsWith("/") || !destination.startsWith("/")) {
    throw "Archive and destination paths must be absolute"
  }
  const maxEntries = deps.maxEntries ?? MAX_ARCHIVE_ENTRIES
  const maxBytes = deps.maxExpandedBytes ?? MAX_ARCHIVE_BYTES
  const maxEntryBytes = deps.maxEntryBytes ?? MAX_ENTRY_BYTES

  const raw = await deps.fetchBytes(archivePath).catch((e) => {
    throw asString(e)
  })
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(raw, { createFolders: false })
  } catch (e) {
    throw asString(e) || "The file is not a ZIP archive"
  }
  const entries = Object.values(zip.files)
  if (entries.length > maxEntries) throw "Project archive contains too many entries"

  let expanded = 0
  let hasIndex = false
  const plan: Array<{ entry: JSZip.JSZipObject; rel: string }> = []
  for (const entry of entries) {
    const internals = entry as unknown as ZipEntryInternals
    const mode = internals.unixPermissions
    if (typeof mode === "number" && (mode & 0o170000) === 0o120000) {
      throw `Archive contains an unsupported symbolic link: ${entry.name}`
    }
    const original = internals.unsafeOriginalName ?? entry.name
    const parts = safeParts(original)
    if (!parts) throw `Unsafe archive path: ${original}`
    const rel = parts.join("/")
    if (isLanceDb(rel)) continue
    if (rel === "wiki/index.md" && !entry.dir) hasIndex = true
    // Declared sizes are only a first check: a zip bomb can lie about them,
    // so inflateCapped counts the real bytes too.
    const declared = internals._data?.uncompressedSize ?? 0
    if (!entry.dir && declared > maxEntryBytes) throw entryTooBig(rel)
    expanded += declared
    if (expanded > maxBytes) throw TOO_BIG
    plan.push({ entry, rel })
  }
  if (!hasIndex) throw "Archive is not an LLM Wiki project (wiki/index.md is missing)"

  const exists = await deps.invoke("file_exists", { path: destination })
  if (exists === true) {
    const children = (await deps.invoke("list_directory", { path: destination, includeHidden: true, maxDepth: 1 }).catch(
      (e) => {
        throw asString(e)
      },
    )) as FileNode[]
    if (children.length > 0) throw "Import destination must be empty"
  }
  await deps.invoke("create_directory", { path: destination })

  const budget = { left: maxBytes }
  try {
    const dirs = plan.filter((p) => p.entry.dir)
    for (const { rel } of dirs) await deps.invoke("create_directory", { path: `${destination}/${rel}` })
    const files = plan.filter((p) => !p.entry.dir)
    await inBatches(files, async ({ entry, rel }) => {
      const bytes = await inflateCapped(entry, rel, maxEntryBytes, budget)
      await deps.invoke("write_file_base64", { path: `${destination}/${rel}`, base64: toBase64(bytes) })
    })
  } catch (e) {
    // Leave the destination as it was (missing, or empty), so the import can
    // simply be tried again; the desktop writes to a temp folder for this.
    await deps.invoke("delete_file", { path: destination }).catch(() => {})
    if (exists === true) await deps.invoke("create_directory", { path: destination }).catch(() => {})
    throw asString(e)
  }
  return destination
}

/** JSZip's StreamHelper (jszip/lib/stream/StreamHelper.js); not in its .d.ts. */
interface InflateStream {
  on(event: "data", cb: (chunk: Uint8Array) => void): InflateStream
  on(event: "error", cb: (e: unknown) => void): InflateStream
  on(event: "end", cb: () => void): InflateStream
  resume(): InflateStream
  pause(): InflateStream
}

/**
 * Expands one entry, counting the real bytes as they come out, and stops as
 * soon as the entry or the whole archive goes over its limit. (JSZip only
 * compares with the declared size after inflating everything.)
 */
function inflateCapped(entry: JSZip.JSZipObject, rel: string, maxEntryBytes: number, budget: { left: number }): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let size = 0
    let done = false
    const stop = (err: string) => {
      if (done) return
      done = true
      stream.pause()
      reject(err)
    }
    const stream = (entry as unknown as { internalStream(type: "uint8array"): InflateStream }).internalStream("uint8array")
    stream
      .on("data", (chunk: Uint8Array) => {
        if (done) return
        size += chunk.length
        budget.left -= chunk.length
        if (size > maxEntryBytes) return stop(entryTooBig(rel))
        if (budget.left < 0) return stop(TOO_BIG)
        chunks.push(chunk)
      })
      .on("error", (e: unknown) => stop(asString(e) || `Could not read ${rel} from the archive`))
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
