/**
 * Small helpers shared by the shims that talk to the wiki-end Worker.
 * Everything is same-origin and cookie-authenticated.
 */

/** Sent on every API call so the Worker can tell app calls from plain navigations. */
export const WIKI_END_HEADER = "x-wiki-end"

export const NOT_SIGNED_IN = "Not signed in"

let redirecting = false

/** Send the browser to the login page once, keeping the current page as `next`. */
export function redirectToLogin(): void {
  // Only the parts used here, so this file also type-checks in the Worker tests.
  const loc = (globalThis as { location?: { pathname?: string; search?: string; assign(url: string): void } }).location
  if (!loc || redirecting) return
  if (loc.pathname === "/login") return
  redirecting = true
  const next = `${loc.pathname ?? "/"}${loc.search ?? ""}`
  loc.assign(`/login?next=${encodeURIComponent(next)}`)
}

export function __resetRedirectForTests(): void {
  redirecting = false
}

/** Turn anything thrown into a readable string (Tauri rejects with strings). */
export function errorToString(err: unknown): string {
  if (typeof err === "string") return err
  if (err instanceof Error) return err.message || err.name
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

/** URL that serves a virtual file's bytes (used for <img src>, new tabs, …). */
export function fileUrl(virtualPath: string): string {
  return `/api/file?path=${encodeURIComponent(virtualPath)}`
}

/** Open a URL in a new tab with no access back to this page. */
export function openInNewTab(url: string): void {
  const w = globalThis as { open?: (url: string, target: string, features: string) => unknown }
  if (typeof w.open === "function") w.open(url, "_blank", "noopener")
}

/** Read a JSON body; returns undefined when the body is not JSON. */
export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
