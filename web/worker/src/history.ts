// Port of src-tauri/src/commands/file_history.rs over the VFS.
// The on-"disk" layout is identical, so a project exported from the desktop
// app keeps its history.
import { ancestorsOf, isWithin, joinPath } from "./paths"
import { FsError, osMessage, type Vfs } from "./vfs"

const MAX_HISTORY_CONTENT_BYTES = 512 * 1024
const DEFAULT_ENTRIES_PER_FILE = 10
const MAX_ENTRIES_PER_FILE = 30
const MAX_HISTORY_STORE_BYTES = 128 * 1024 * 1024
const MAX_HISTORY_STORE_FILES = 2048

export interface FileHistoryEntry {
  id: string
  path: string
  timestamp: number
  author: string
  tool: string
  content: string
}

export interface FileHistorySettings {
  enabled: boolean
  maxVersionsPerFile: number
}

const NOT_FOUND = "No such file or directory (os error 2)"

function defaults(): FileHistorySettings {
  return { enabled: false, maxVersionsPerFile: DEFAULT_ENTRIES_PER_FILE }
}

/** serde `default` + `normalized()` (file_history.rs:36-56). */
function parseSettings(raw: unknown): FileHistorySettings | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const s = defaults()
  if ("enabled" in o) {
    if (typeof o.enabled !== "boolean") return null
    s.enabled = o.enabled
  }
  if ("maxVersionsPerFile" in o) {
    const n = o.maxVersionsPerFile
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null
    s.maxVersionsPerFile = n
  }
  s.maxVersionsPerFile = Math.min(s.maxVersionsPerFile, MAX_ENTRIES_PER_FILE)
  return s
}

const settingsPath = (root: string) => `${root}/.llm-wiki/history-settings.json`
const historyDir = (root: string) => `${root}/.llm-wiki/history`

function readSettings(vfs: Vfs, root: string): FileHistorySettings {
  try {
    return parseSettings(JSON.parse(vfs.readText(settingsPath(root)))) ?? defaults()
  } catch {
    return defaults()
  }
}

/** FNV-1a 64 over the UTF-8 bytes of the project-relative path (file_history.rs:113-124). */
export function historyKey(relative: string): string {
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(relative)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, "0")
}

function relativeTo(root: string, path: string): string {
  return isWithin(path, root) ? path.slice(root.length).replace(/^\//, "") : path
}

function historyPath(root: string, path: string): string {
  return `${historyDir(root)}/${historyKey(relativeTo(root, path))}.json`
}

/** Nearest ancestor with a real `.llm-wiki` directory (file_history.rs:98-111). */
function projectRootFor(vfs: Vfs, path: string): string | null {
  for (const dir of ancestorsOf(path)) {
    if (vfs.stat(joinPath(dir, ".llm-wiki"))?.isDir) return dir
  }
  return null
}

function byteLen(s: string): number {
  return new TextEncoder().encode(s).byteLength
}

function readEntries(vfs: Vfs, storePath: string): FileHistoryEntry[] {
  try {
    const parsed = JSON.parse(vfs.readText(storePath))
    return Array.isArray(parsed) ? (parsed as FileHistoryEntry[]) : []
  } catch {
    return []
  }
}

function writeEntries(vfs: Vfs, storePath: string, entries: FileHistoryEntry[]): void {
  vfs.writeText(storePath, JSON.stringify(entries))
}

function historyFilesOldestFirst(vfs: Vfs, root: string) {
  const dir = historyDir(root)
  if (!vfs.stat(dir)?.isDir) return []
  return vfs
    .children(dir)
    .filter((e) => !e.isDir && e.name.endsWith(".json") && e.name.length > 5)
    .sort((a, b) => a.mtime - b.mtime)
}

function pruneHistoryStore(vfs: Vfs, root: string, protectedPath: string): void {
  const files = historyFilesOldestFirst(vfs, root)
  let totalBytes = files.reduce((n, f) => n + f.size, 0)
  let totalFiles = files.length
  for (const f of files) {
    if (totalBytes <= MAX_HISTORY_STORE_BYTES && totalFiles <= MAX_HISTORY_STORE_FILES) break
    if (f.path === protectedPath) continue
    vfs.remove(f.path)
    totalBytes -= f.size
    totalFiles -= 1
  }
}

function pruneEntriesPerFile(vfs: Vfs, root: string, maxVersions: number): void {
  const dir = historyDir(root)
  if (!vfs.exists(dir)) return
  if (maxVersions === 0) {
    vfs.remove(dir)
    return
  }
  for (const f of historyFilesOldestFirst(vfs, root)) {
    let entries: FileHistoryEntry[]
    try {
      const parsed = JSON.parse(vfs.readText(f.path))
      if (!Array.isArray(parsed)) continue
      entries = parsed
    } catch {
      continue
    }
    if (entries.length > maxVersions) {
      writeEntries(vfs, f.path, entries.slice(entries.length - maxVersions))
    }
  }
}

/** Best-effort hook, never throws (file_history.rs:232-290). */
export function recordFileVersion(vfs: Vfs, path: string, author: string, tool: string, now: number): void {
  try {
    const root = projectRootFor(vfs, path)
    if (!root) return
    if (isWithin(path, `${root}/.llm-wiki`)) return
    const settings = readSettings(vfs, root)
    if (!settings.enabled || settings.maxVersionsPerFile === 0) return
    const meta = vfs.stat(path)
    if (!meta || meta.isDir || meta.size > MAX_HISTORY_CONTENT_BYTES) return
    let content: string
    try {
      content = vfs.readText(path)
    } catch {
      return
    }
    vfs.mkdirp(historyDir(root))
    const storePath = historyPath(root, path)
    const entries = readEntries(vfs, storePath)
    if (entries.length && entries[entries.length - 1].content === content) return
    entries.push({ id: crypto.randomUUID(), path, timestamp: now, author, tool, content })
    const kept = entries.length > settings.maxVersionsPerFile ? entries.slice(entries.length - settings.maxVersionsPerFile) : entries
    writeEntries(vfs, storePath, kept)
    pruneHistoryStore(vfs, root, storePath)
  } catch {
    // Matches Rust: history is best effort and never blocks a write.
  }
}

/**
 * file_history.rs:86 latest_file_version: the newest entry's (timestamp,
 * author, tool), or null. Read-only, and independent of the enabled setting.
 */
export function latestFileVersion(vfs: Vfs, path: string): { timestamp: number; author: string; tool: string } | null {
  const root = projectRootFor(vfs, path)
  if (!root) return null
  const dir = vfs.stat(historyDir(root))
  if (dir && !dir.isDir) return null
  const store = vfs.stat(historyPath(root, path))
  if (!store || store.isDir) return null
  let entries: unknown
  try {
    entries = JSON.parse(vfs.readText(store.path))
  } catch {
    return null
  }
  if (!Array.isArray(entries) || entries.length === 0) return null
  const last = entries[entries.length - 1] as Partial<FileHistoryEntry>
  if (typeof last?.timestamp !== "number" || typeof last.author !== "string" || typeof last.tool !== "string") return null
  return { timestamp: last.timestamp, author: last.author, tool: last.tool }
}

/** checked_project_root (file_history.rs:336-345). */
function checkedProjectRoot(vfs: Vfs, projectPath: string): string {
  if (!vfs.exists(projectPath)) throw NOT_FOUND
  const meta = vfs.stat(`${projectPath}/.llm-wiki`)
  if (!meta) throw NOT_FOUND
  if (!meta.isDir) throw "History project must contain .llm-wiki"
  return projectPath
}

/** checked_file (file_history.rs:347-358). */
function checkedFile(vfs: Vfs, projectPath: string, filePath: string): [string, string] {
  if (!vfs.exists(projectPath)) throw NOT_FOUND
  if (!vfs.exists(filePath)) throw NOT_FOUND
  if (!isWithin(filePath, projectPath) || isWithin(filePath, `${projectPath}/.llm-wiki`)) {
    throw "History path must stay inside the project"
  }
  return [projectPath, filePath]
}

/** checked_history_dir(root, false) (file_history.rs:134-157): needs a real .llm-wiki. */
function checkHistoryDir(vfs: Vfs, root: string): void {
  const meta = vfs.stat(`${root}/.llm-wiki`)
  if (!meta) throw NOT_FOUND
  if (!meta.isDir) throw "History metadata directory must be a real project directory"
  const dir = vfs.stat(historyDir(root))
  if (dir && !dir.isDir) throw "History directory must not be a symlink"
}

export function getSettings(vfs: Vfs, projectPath: string): FileHistorySettings {
  return readSettings(vfs, checkedProjectRoot(vfs, projectPath))
}

export function setSettings(vfs: Vfs, projectPath: string, input: unknown): FileHistorySettings {
  const root = checkedProjectRoot(vfs, projectPath)
  const settings = parseSettings(input)
  if (!settings) throw "invalid type: expected struct FileHistorySettings"
  if (settings.enabled && settings.maxVersionsPerFile === 0) settings.maxVersionsPerFile = DEFAULT_ENTRIES_PER_FILE
  const previous = readSettings(vfs, root)
  let hadSettings = false
  try {
    hadSettings = parseSettings(JSON.parse(vfs.readText(settingsPath(root)))) !== null
  } catch {
    hadSettings = false
  }
  vfs.writeText(settingsPath(root), JSON.stringify(settings, null, 2))
  if (!hadSettings || settings.maxVersionsPerFile < previous.maxVersionsPerFile) {
    pruneEntriesPerFile(vfs, root, settings.maxVersionsPerFile)
  }
  return settings
}

export function getStats(vfs: Vfs, projectPath: string): { bytes: number; files: number; entries: number } {
  const root = checkedProjectRoot(vfs, projectPath)
  checkHistoryDir(vfs, root)
  const files = historyFilesOldestFirst(vfs, root)
  let entries = 0
  for (const f of files) {
    try {
      const parsed = JSON.parse(vfs.readText(f.path))
      if (Array.isArray(parsed)) entries += parsed.length
    } catch {
      // skipped like Rust's filter_map
    }
  }
  return { bytes: files.reduce((n, f) => n + f.size, 0), files: files.length, entries }
}

export function clearHistory(vfs: Vfs, projectPath: string): null {
  const root = checkedProjectRoot(vfs, projectPath)
  checkHistoryDir(vfs, root)
  if (vfs.exists(historyDir(root))) vfs.remove(historyDir(root))
  return null
}

export function listHistory(vfs: Vfs, projectPath: string, filePath: string): FileHistoryEntry[] {
  const [root, file] = checkedFile(vfs, projectPath, filePath)
  checkHistoryDir(vfs, root)
  return readEntries(vfs, historyPath(root, file)).reverse()
}

export function restoreHistory(vfs: Vfs, projectPath: string, filePath: string, entryId: string, now: number): string {
  const [root, file] = checkedFile(vfs, projectPath, filePath)
  checkHistoryDir(vfs, root)
  const storePath = historyPath(root, file)
  let raw: string
  try {
    raw = vfs.readText(storePath)
  } catch (e) {
    throw osMessage(e instanceof FsError ? e : new FsError("NotFound", NOT_FOUND))
  }
  let entries: FileHistoryEntry[]
  try {
    entries = JSON.parse(raw)
  } catch (e) {
    throw String((e as Error).message)
  }
  const entry = entries.find((x) => x.id === entryId)
  if (!entry) throw "History entry not found"
  let current: string
  try {
    current = vfs.readText(file)
  } catch (e) {
    throw osMessage(e)
  }
  if (byteLen(current) > MAX_HISTORY_CONTENT_BYTES) {
    throw `Current file is too large to back up safely before restore (maximum ${MAX_HISTORY_CONTENT_BYTES} bytes)`
  }
  const last = entries[entries.length - 1]
  if (current !== entry.content && !(last && last.content === current)) {
    entries.push({ id: crypto.randomUUID(), path: file, timestamp: now, author: "human", tool: "before.history.restore", content: current })
    const retention = Math.max(readSettings(vfs, root).maxVersionsPerFile, 1)
    const kept = entries.length > retention ? entries.slice(entries.length - retention) : entries
    writeEntries(vfs, storePath, kept)
    pruneHistoryStore(vfs, root, storePath)
  }
  vfs.writeText(file, entry.content)
  return entry.content
}
