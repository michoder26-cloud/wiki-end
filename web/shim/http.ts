/**
 * Browser stand-in for `@tauri-apps/plugin-http`: plain `fetch`.
 *
 * The desktop plugin sends requests from Rust, so it ignores CORS. A browser
 * cannot: LLM endpoints that do not allow cross-origin calls will fail here.
 * Tauri-only options (`danger`, `proxy`, `connectTimeout`, `maxRedirections`)
 * are removed before calling the browser's fetch.
 *
 * One exception: MinerU cloud PDF parsing (src/lib/mineru.ts). mineru.net,
 * its upload store and its result CDN all refuse cross-origin calls, so those
 * addresses (and only those, see web/worker/src/relay-rules.ts) go through the
 * wiki-end Worker at /api/relay, which makes the call and streams the answer
 * back. The Response handed back is the relay's, carrying MinerU's status and
 * body, so `ok`, `status`, `json()` and `arrayBuffer()` behave as usual.
 */
import { errorToString, NOT_SIGNED_IN, readJson, redirectToLogin, WIKI_END_HEADER } from "./http-client"
import { matchRelayRule, RELAY_ERROR_HEADER, RELAY_FORWARD_HEADERS, RELAY_HEADER, RELAY_PATH } from "../worker/src/relay-rules"

const TAURI_ONLY_OPTIONS = ["danger", "proxy", "connectTimeout", "maxRedirections"] as const

export type ClientOptions = {
  maxRedirections?: number
  connectTimeout?: number
  proxy?: unknown
  danger?: { acceptInvalidCerts?: boolean; acceptInvalidHostnames?: boolean }
}

export async function fetch(input: URL | Request | string, init?: RequestInit & ClientOptions): Promise<Response> {
  if (typeof input === "string" || input instanceof URL) {
    if (matchRelayRule(input)) return relayFetch(String(input), init)
  }
  if (!init) return globalThis.fetch(input, undefined)
  const clean: Record<string, unknown> = { ...init }
  for (const key of TAURI_ONLY_OPTIONS) delete clean[key]
  return globalThis.fetch(input, clean as RequestInit)
}

/** Send one MinerU cloud call through the Worker. Only allow-listed headers travel. */
async function relayFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase()
  const given = new Headers(init.headers)
  const headers: Record<string, string> = {}
  for (const name of RELAY_FORWARD_HEADERS) {
    const value = given.get(name)
    if (value !== null) headers[name] = value
  }
  const res = await globalThis.fetch(RELAY_PATH, {
    method: "POST",
    credentials: "same-origin",
    headers: { [WIKI_END_HEADER]: "1", [RELAY_HEADER]: encodeURIComponent(JSON.stringify({ url, method, headers })) },
    body: method === "GET" || method === "HEAD" ? undefined : init.body,
    signal: init.signal,
  } as RequestInit)
  if (res.headers.get(RELAY_ERROR_HEADER) === null) return res
  // The relay itself refused (not MinerU): say why instead of a bare status.
  const answer = await readJson(res).catch((e) => errorToString(e))
  const message =
    typeof answer === "object" && answer !== null && typeof (answer as { error?: unknown }).error === "string"
      ? (answer as { error: string }).error
      : `wiki-end relay failed: HTTP ${res.status}`
  if (res.status === 401) {
    redirectToLogin()
    throw new Error(NOT_SIGNED_IN)
  }
  throw new Error(message)
}
