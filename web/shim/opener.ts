/** Browser stand-in for `@tauri-apps/plugin-opener`. */
import { fileUrl, openInNewTab } from "./http-client"

/** The schemes Tauri's `opener:default` permission allows. */
const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"])

/** Rejects with a bare string, like Tauri, for anything else (javascript:, data:, file:, relative links). */
export async function openUrl(url: string | URL, _openWith?: string): Promise<void> {
  const text = String(url)
  let scheme: string
  try {
    scheme = new URL(text).protocol
  } catch {
    throw `Not allowed to open url ${text}`
  }
  if (!ALLOWED_SCHEMES.has(scheme)) throw `Not allowed to open url ${text}`
  openInNewTab(text)
}

/** Opens a virtual file in a new tab, served by `GET /api/file`. */
export async function openPath(path: string, _openWith?: string): Promise<void> {
  openInNewTab(fileUrl(path))
}

/** There is no system file manager in a browser. */
export async function revealItemInDir(_path: string | string[]): Promise<void> {}
