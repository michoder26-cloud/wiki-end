/**
 * Browser stand-in for `@tauri-apps/plugin-http`: plain `fetch`.
 *
 * The desktop plugin sends requests from Rust, so it ignores CORS. A browser
 * cannot: LLM endpoints that do not allow cross-origin calls will fail here.
 * Tauri-only options (`danger`, `proxy`, `connectTimeout`, `maxRedirections`)
 * are removed before calling the browser's fetch.
 */

const TAURI_ONLY_OPTIONS = ["danger", "proxy", "connectTimeout", "maxRedirections"] as const

export type ClientOptions = {
  maxRedirections?: number
  connectTimeout?: number
  proxy?: unknown
  danger?: { acceptInvalidCerts?: boolean; acceptInvalidHostnames?: boolean }
}

export async function fetch(input: URL | Request | string, init?: RequestInit & ClientOptions): Promise<Response> {
  if (!init) return globalThis.fetch(input, undefined)
  const clean: Record<string, unknown> = { ...init }
  for (const key of TAURI_ONLY_OPTIONS) delete clean[key]
  return globalThis.fetch(input, clean as RequestInit)
}
