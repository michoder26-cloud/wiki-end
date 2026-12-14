// POST /api/relay: MinerU cloud calls made for the browser. mineru.net, its
// upload store (presigned PUT URLs on *.aliyuncs.com) and its result CDN all
// refuse cross-origin calls, which the desktop never meets because its HTTP
// plugin sends from Rust. app.ts has already checked that the caller is the
// signed-in owner and that the request comes from this site.
//
// Wire format (web/shim/http.ts builds it):
//   request header x-wiki-end-relay = encodeURIComponent(JSON.stringify({ url, method, headers }))
//   request body   = the body for MinerU, as is (streamed, not base64)
//   answer         = MinerU's status and body, streamed back, with only
//                    Content-Type and Content-Length of its headers
// The relay's own refusals are JSON { ok: false, error } with the
// x-wiki-end-relay-error header, so the shim can tell them from MinerU's answers.
//
// Safeguards (patterns from websearch.ts and embedding.ts): only the
// addresses in relay-rules.ts; redirects are followed by hand, at most
// MAX_RELAY_REDIRECTS, and every hop is checked again; Authorization is
// dropped on any hop to another host and never added back; only
// Authorization, Content-Type and Accept are passed on (never the browser's
// cookie); bodies and answers are capped; one deadline covers the whole
// exchange; the token is replaced by "[hidden]" in every error text, and
// nothing is logged.
import { jsonResponse, readBody } from "./body"
import { matchRelayRule, RELAY_ERROR_HEADER, RELAY_FORWARD_HEADERS, RELAY_HEADER, relayAllowed } from "./relay-rules"
import { MAX_FILE_BYTES } from "./vfs"

/**
 * Largest upload passed on. The file has to be in the wiki first, and the
 * wiki keeps files up to MAX_FILE_BYTES (25 MiB), so nothing larger is ever
 * needed; the Workers free plan refuses request bodies over 100 MB anyway.
 * (The desktop has no limit of its own; MinerU allows 200 MB.)
 */
export const MAX_RELAY_UPLOAD_BYTES = Math.min(MAX_FILE_BYTES, 100 * 1000 * 1000)
/** Largest answer passed on (the result ZIP with its images). */
export const MAX_RELAY_RESPONSE_BYTES = 100 * 1024 * 1024
/** One deadline for the whole exchange, upload and download included. */
export const RELAY_TIMEOUT_MS = 5 * 60 * 1000
export const MAX_RELAY_REDIRECTS = 5
/** Bodies up to this size are kept in memory so a 307/308 can send them again; larger ones stream. */
const MAX_REPLAYABLE_BODY_BYTES = 64 * 1024
const MAX_DESCRIPTION_CHARS = 16 * 1024
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]

export type RelayFetcher = (url: string, init: RequestInit) => Promise<Response>

export interface RelayOptions {
  fetcher?: RelayFetcher
  timeoutMs?: number
  maxUploadBytes?: number
  maxResponseBytes?: number
}

/** A refusal by the relay itself (not an answer from MinerU). */
export function relayError(status: number, error: string, extra?: Record<string, string>): Response {
  return jsonResponse({ ok: false, error }, status, { [RELAY_ERROR_HEADER]: "1", ...extra })
}

const NOT_ALLOWED =
  "wiki-end only relays MinerU cloud addresses: the mineru.net API, its upload store and its result downloads. " +
  "This address or method is not one of them."

interface Target {
  url: URL
  method: string
  headers: Headers
}

function parseTarget(raw: string | null): Target | string {
  if (raw === null) return "The relay description is missing."
  if (raw.length > MAX_DESCRIPTION_CHARS) return "The relay description is too long."
  let value: unknown
  try {
    value = JSON.parse(decodeURIComponent(raw))
  } catch {
    return "The relay description is not valid."
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "The relay description is not valid."
  const { url, method, headers } = value as Record<string, unknown>
  if (typeof url !== "string" || typeof method !== "string") return "The relay description needs a url and a method."
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return "The relay address is not valid."
  }
  const out = new Headers()
  if (headers !== undefined && headers !== null) {
    if (typeof headers !== "object" || Array.isArray(headers)) return "The relay headers are not valid."
    for (const [name, v] of Object.entries(headers as Record<string, unknown>)) {
      if (typeof v !== "string") return "The relay headers are not valid."
      if (!RELAY_FORWARD_HEADERS.includes(name.toLowerCase())) continue
      try {
        out.set(name, v)
      } catch {
        return "The relay headers are not valid."
      }
    }
  }
  return { url: parsed, method: method.toUpperCase(), headers: out }
}

/** The token as sent and as it could appear in a URL. Values under 4 characters are left alone. */
function secretsOf(headers: Headers): string[] {
  const auth = headers.get("authorization") ?? ""
  const raw = [auth, auth.replace(/^bearer\s+/i, "")]
  const out = new Set<string>()
  for (const r of raw) {
    for (const s of [r, r.trim(), encodeURIComponent(r.trim())]) if (s.length >= 4) out.add(s)
  }
  return [...out].sort((a, b) => b.length - a.length)
}

function hide(text: string, secrets: readonly string[]): string {
  let out = text
  for (const s of secrets) out = out.split(s).join("[hidden]")
  return out
}

const describe = (e: unknown) => (e instanceof Error ? e.message || e.name : String(e))
const megabytes = (n: number) => `${Math.round(n / (1024 * 1024))} MB`

/** Breaks the stream off as soon as more than `max` bytes have passed. */
function capped(max: number): TransformStream<Uint8Array, Uint8Array> {
  let total = 0
  return new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > max) controller.error(new Error(`the answer is larger than ${megabytes(max)}`))
      else controller.enqueue(chunk)
    },
  })
}

type Body = Uint8Array | ReadableStream<Uint8Array> | undefined

/** The upload body: small ones in memory, larger ones streamed with their exact length. */
async function bodyFor(request: Request, method: string, maxUpload: number): Promise<{ body: Body; replayable: boolean } | Response> {
  const declared = request.headers.get("content-length")
  const n = declared === null ? null : Number(declared)
  if (n !== null && (!Number.isSafeInteger(n) || n < 0)) return relayError(400, "The request length is not valid.")
  if (method === "GET") {
    if ((n !== null && n > 0) || (n === null && request.body !== null)) return relayError(400, "A GET request cannot carry a body.")
    return { body: undefined, replayable: true }
  }
  if (n === null) {
    if (request.body === null) return { body: new Uint8Array(0), replayable: true }
    return relayError(411, "The upload must say how long it is (Content-Length).")
  }
  if (n > maxUpload) return relayError(413, `Files sent to MinerU from wiki-end can be at most ${megabytes(maxUpload)}.`)
  if (n === 0 || request.body === null) return { body: new Uint8Array(0), replayable: true }
  if (n <= MAX_REPLAYABLE_BODY_BYTES) {
    const bytes = await readBody(request, n)
    if (!bytes) return relayError(413, "The request is longer than it said.")
    return { body: bytes, replayable: true }
  }
  // Streamed, never held whole. The fixed length keeps Content-Length on the
  // way out (presigned upload URLs expect it) and stops a body that is longer
  // or shorter than it said.
  const fixed = new FixedLengthStream(n)
  request.body.pipeTo(fixed.writable).catch(() => undefined)
  return { body: fixed.readable, replayable: false }
}

/** MinerU's answer for the browser: status, Content-Type, Content-Length, the body streamed. */
async function passBack(res: Response, ruleName: string, maxResponse: number): Promise<Response> {
  if (res.status < 200 || res.status > 599) {
    await res.body?.cancel().catch(() => undefined)
    return relayError(502, `${ruleName} sent an answer wiki-end cannot pass on (HTTP ${res.status}).`)
  }
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  })
  const type = res.headers.get("content-type")
  if (type !== null) headers.set("Content-Type", type)
  const declared = res.headers.get("content-length")
  const n = declared === null ? null : Number(declared)
  const length = n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null
  if (length !== null && length > maxResponse) {
    await res.body?.cancel().catch(() => undefined)
    return relayError(502, `The answer from ${ruleName} is larger than ${megabytes(maxResponse)}, so wiki-end did not pass it on.`)
  }
  if (res.body === null || [204, 205, 304].includes(res.status)) {
    await res.body?.cancel().catch(() => undefined)
    return new Response(null, { status: res.status, headers })
  }
  // fetch has already undone any gzip/br, so the declared length only fits an unencoded answer.
  const encoding = res.headers.get("content-encoding")
  if (length !== null && (encoding === null || encoding.trim().toLowerCase() === "identity")) {
    headers.set("Content-Length", String(length))
    return new Response(res.body.pipeThrough(new FixedLengthStream(length)), { status: res.status, headers })
  }
  return new Response(res.body.pipeThrough(capped(maxResponse)), { status: res.status, headers })
}

/** Make the MinerU call described by `request` (already signed in and same-origin). */
export async function relayUpstream(request: Request, opts: RelayOptions = {}): Promise<Response> {
  const fetcher = opts.fetcher ?? ((url, init) => globalThis.fetch(url, init))
  const timeoutMs = opts.timeoutMs ?? RELAY_TIMEOUT_MS
  const maxResponse = opts.maxResponseBytes ?? MAX_RELAY_RESPONSE_BYTES

  const target = parseTarget(request.headers.get(RELAY_HEADER))
  if (typeof target === "string") return relayError(400, target)
  const rule = matchRelayRule(target.url)
  if (rule === null || !relayAllowed(target.url, target.method)) return relayError(403, NOT_ALLOWED)

  const prepared = await bodyFor(request, target.method, opts.maxUploadBytes ?? MAX_RELAY_UPLOAD_BYTES)
  if (prepared instanceof Response) return prepared
  let { body } = prepared
  const { replayable } = prepared

  const secrets = secretsOf(target.headers)
  const headers = new Headers(target.headers)
  const firstHost = target.url.hostname
  let url = target.url
  let method = target.method

  // One deadline for everything; it also ends a streamed answer that stalls.
  const signal = AbortSignal.timeout(timeoutMs)
  const timedOut = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  })
  timedOut.catch(() => undefined)
  const late = () => relayError(504, `${rule.name} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)

  for (let hop = 0; ; hop++) {
    let res: Response
    try {
      res = await Promise.race([fetcher(url.href, { method, headers, body, redirect: "manual", signal }), timedOut])
    } catch (e) {
      if (signal.aborted) return late()
      return relayError(502, hide(`Could not reach ${rule.name}: ${describe(e)}`, secrets))
    }
    const location = res.headers.get("location")
    if (!REDIRECT_STATUSES.includes(res.status) || location === null) return passBack(res, rule.name, maxResponse)
    await res.body?.cancel().catch(() => undefined)
    if (hop >= MAX_RELAY_REDIRECTS) return relayError(502, `${rule.name} sent wiki-end through too many redirects.`)

    let next: URL
    try {
      next = new URL(location, url)
    } catch {
      return relayError(502, `${rule.name} sent wiki-end to an address that is not valid. wiki-end did not follow.`)
    }
    // Fetch rule: 303, and 301/302 after POST, continue as GET without a body.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET"
      body = undefined
      headers.delete("content-type")
    } else if (body !== undefined && !replayable) {
      return relayError(502, `${rule.name} asked wiki-end to send the file again to another address. wiki-end did not follow.`)
    }
    if (!relayAllowed(next, method)) {
      return relayError(502, `${rule.name} sent wiki-end on to ${next.hostname}, which is not a MinerU address it relays. wiki-end did not follow.`)
    }
    if (next.hostname !== firstHost) headers.delete("authorization")
    url = next
  }
}
