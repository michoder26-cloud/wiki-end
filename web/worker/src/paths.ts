// Virtual POSIX paths for the web build. Every path the browser or MCP sends
// passes through normalizeVirtualPath before it reaches storage.

export const ALLOWED_ROOTS = ["projects", "uploads"] as const
export const MAX_PATH_LENGTH = 1024

export class PathError extends Error {}

/**
 * Normalises a path from the client:
 * - `\` becomes `/` and repeated slashes collapse;
 * - one trailing slash is dropped.
 * Rejects relative paths, `.`/`..` segments, control characters, overlong
 * paths and anything outside the allowed roots.
 */
export function normalizeVirtualPath(input: unknown, op = "path"): string {
  if (typeof input !== "string" || input.length === 0) {
    throw new PathError(`${op} requires a path`)
  }
  if (input.length > MAX_PATH_LENGTH) {
    throw new PathError(`${op}: path is too long`)
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) {
    throw new PathError(`${op}: path contains control characters`)
  }
  const slashed = input.replace(/\\/g, "/")
  if (!slashed.startsWith("/")) {
    throw new PathError(`${op} requires an absolute path; got relative path '${input}'`)
  }
  const segments = slashed.split("/").filter((s) => s.length > 0)
  for (const s of segments) {
    if (s === "." || s === "..") {
      throw new PathError(`${op}: path must not contain '.' or '..' segments: '${input}'`)
    }
  }
  if (segments.length === 0 || !(ALLOWED_ROOTS as readonly string[]).includes(segments[0])) {
    throw new PathError(`${op}: path must be under /projects or /uploads: '${input}'`)
  }
  return "/" + segments.join("/")
}

/** Parent of a normalised path; the parent of `/projects` is `/`. */
export function parentOf(p: string): string {
  const i = p.lastIndexOf("/")
  return i <= 0 ? "/" : p.slice(0, i)
}

export function baseName(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1)
}

/** Lowercased extension without the dot, or "" (".bashrc" has none). */
export function extOf(p: string): string {
  const name = baseName(p)
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

export function joinPath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`
}

/** True when `p` is `root` itself or inside it. */
export function isWithin(p: string, root: string): boolean {
  return p === root || p.startsWith(root.endsWith("/") ? root : root + "/")
}

/** Every ancestor of a normalised path, nearest first, excluding "/". */
export function ancestorsOf(p: string): string[] {
  const out: string[] = []
  let cur = parentOf(p)
  while (cur !== "/") {
    out.push(cur)
    cur = parentOf(cur)
  }
  return out
}

/** Byte-order compare, matching Rust's String/OsStr ordering. */
export function byteCompare(a: string, b: string): number {
  const ea = utf8(a)
  const eb = utf8(b)
  const n = Math.min(ea.length, eb.length)
  for (let i = 0; i < n; i++) {
    if (ea[i] !== eb[i]) return ea[i] - eb[i]
  }
  return ea.length - eb.length
}

const encoder = new TextEncoder()
function utf8(s: string): Uint8Array {
  return encoder.encode(s)
}
