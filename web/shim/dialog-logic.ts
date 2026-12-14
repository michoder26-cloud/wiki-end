/**
 * Pure helpers behind the dialog shim (no DOM), so they can be unit-tested.
 */
import { NOT_SIGNED_IN, WIKI_END_HEADER, errorToString, readJson, redirectToLogin } from "./http-client"

export interface DialogFilter {
  name: string
  extensions: string[]
}

const MAX_NAME = 200

/** Make a single path segment out of a user's file name. */
export function sanitizeFileName(name: string): string {
  // Path separators and control characters cannot be part of one segment.
  // eslint-disable-next-line no-control-regex
  let safe = String(name ?? "").replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim()
  if (safe === "") return "file"
  if (safe === "." || safe === "..") return "_"
  if (safe.length > MAX_NAME) {
    const dot = safe.lastIndexOf(".")
    const ext = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : ""
    safe = safe.slice(0, MAX_NAME - ext.length) + ext
  }
  return safe
}

export function uploadPathFor(id: string, name: string): string {
  return `/uploads/${id}/${sanitizeFileName(name)}`
}

/** Uploads are `PUT /api/file?path=<virtual path>` with the raw bytes (max 25 MB). */
export function uploadUrl(virtualPath: string): string {
  return `/api/file?path=${encodeURIComponent(virtualPath)}`
}

/** 128 random bits, URL-safe. */
export function newUploadId(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

/** Tauri filters → the `accept` attribute of <input type=file>. Empty = any file. */
export function acceptFromFilters(filters: DialogFilter[] | undefined): string {
  if (!filters || filters.length === 0) return ""
  const exts: string[] = []
  for (const f of filters) {
    for (const ext of f.extensions ?? []) {
      const clean = ext.replace(/^\.+/, "").toLowerCase()
      if (clean === "*" || clean === "") return ""
      const dotted = `.${clean}`
      if (!exts.includes(dotted)) exts.push(dotted)
    }
  }
  return exts.join(",")
}

/** Same return shape as Tauri's `open`: string, string[] (multiple), or null. */
export function shapeOpenResult(paths: string[], multiple: boolean | undefined): string | string[] | null {
  if (paths.length === 0) return null
  return multiple ? paths : paths[0]
}

/** Where a `save()` target goes: `/uploads/<id>/<basename of defaultPath>`. */
export function savePathFor(defaultPath: string | undefined, id: string): string {
  const base = (defaultPath ?? "").split(/[\\/]/).filter(Boolean).pop() ?? ""
  return uploadPathFor(id, base || "download")
}

export type FolderInput = { ok: true; path: string } | { ok: false; error: string }

const ROOTS = ["projects", "uploads"]

/** Check what the person typed into the folder prompt. */
export function normalizeFolderInput(input: string): FolderInput {
  const raw = String(input ?? "").trim().replace(/\\/g, "/")
  if (raw === "") return { ok: false, error: "Type a folder path, for example /projects." }
  if (!raw.startsWith("/")) return { ok: false, error: "The path must start with /, for example /projects/wiki." }
  const parts = raw.split("/").filter((p) => p !== "")
  if (parts.some((p) => p === "." || p === "..")) {
    return { ok: false, error: "The path cannot contain . or .. parts." }
  }
  if (parts.length === 0 || !ROOTS.includes(parts[0])) {
    return { ok: false, error: "Folders live under /projects (or /uploads)." }
  }
  const path = `/${parts.join("/")}`
  if (path.length > 1024) return { ok: false, error: "The path is too long." }
  return { ok: true, path }
}

export interface UploadDeps {
  fetch?: typeof globalThis.fetch
  newId?: () => string
}

export interface UploadResult {
  paths: string[]
  failures: Array<{ name: string; error: string }>
}

/** PUT each file to `/api/file`, one random folder per file. */
export async function uploadFiles(files: File[], deps: UploadDeps = {}): Promise<UploadResult> {
  const doFetch = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))
  const makeId = deps.newId ?? newUploadId
  const result: UploadResult = { paths: [], failures: [] }

  for (const file of files) {
    const path = uploadPathFor(makeId(), file.name)
    try {
      const res = await doFetch(uploadUrl(path), {
        method: "PUT",
        credentials: "same-origin",
        headers: { [WIKI_END_HEADER]: "1", "content-type": file.type || "application/octet-stream" },
        body: file,
      })
      if (res.status === 401) {
        redirectToLogin()
        result.failures.push({ name: file.name, error: NOT_SIGNED_IN })
        continue
      }
      const body = (await readJson(res)) as { ok?: boolean; error?: unknown } | undefined
      if (body?.ok === true) {
        result.paths.push(path)
      } else {
        const error =
          typeof body?.error === "string" ? body.error : `Upload failed (HTTP ${res.status})`
        result.failures.push({ name: file.name, error })
      }
    } catch (err) {
      result.failures.push({ name: file.name, error: `Upload failed: ${errorToString(err)}` })
    }
  }
  return result
}
