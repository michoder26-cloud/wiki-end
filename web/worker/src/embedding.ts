// Port of the embedding HTTP client in src-tauri/src/commands/search.rs
// (llm_wiki v0.6.13, lines 86-152 and 1176-1716): `embedding_fetch`,
// `embedding_fetch_batch` and the query embedding used by search_project.
//
// Web differences, all on purpose:
// - The request leaves from the Durable Object, on Cloudflare's network. It can
//   never reach the owner's own computer or home network, so local and private
//   addresses are refused up front with a plain explanation instead of a
//   confusing network error. Because of that, the desktop's
//   `Origin: http://localhost` header (sent only to local servers such as
//   LM Studio) is never needed and is not sent.
// - The API key and extra header values are replaced by "[hidden]" in every
//   error text, even when the provider echoes them back.
// - The answer is read up to MAX_RESPONSE_BYTES; reqwest reads any size.
// - Redirects are followed by hand (at most MAX_REDIRECTS) so each hop is
//   checked again, and the key and extra headers are dropped when a redirect
//   leaves the original origin. reqwest follows up to 10 and drops only
//   Authorization.
// - Error texts from the platform differ where Rust prints reqwest or
//   serde_json internals (timeouts, network and JSON parse messages).
import { charCount, chars, f32Json, rustTrim, utf8Len } from "./wiki/rust"

export { f32Json }

/** search.rs:22 SEARCH_EMBEDDING_TIMEOUT_SECS (covers the whole exchange, like reqwest's timeout). */
export const EMBEDDING_TIMEOUT_MS = 8_000
/** Largest answer we read. A 64 x 3072 batch printed as JSON is about 5 MB. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
export const MAX_REDIRECTS = 5
const MAX_BATCH = 64

/** search.rs:88 SearchEmbeddingConfig after serde (camelCase on the wire). */
export interface EmbeddingConfig {
  enabled: boolean
  endpoint: string
  apiKey: string
  model: string
  outputDimensionality: number | null
  extraHeaders: Record<string, string> | null
  maxChunkChars: number | null
  overlapChunkChars: number | null
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

export interface FetchOptions {
  fetcher: Fetcher
  timeoutMs?: number
  maxBodyBytes?: number
}

// ── settings object (serde rules) ────────────────────────────────────────

function argError(op: string, key: string, detail: string): never {
  throw `invalid args \`${key}\` for command \`${op}\`: ${detail}`
}

/** Deserialise like serde: required fields, typed optionals, unknown fields ignored. */
export function parseEmbeddingConfig(value: unknown, key: string, op: string): EmbeddingConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) argError(op, key, "expected struct SearchEmbeddingConfig")
  const o = value as Record<string, unknown>
  const required = <T>(field: string, kind: "boolean" | "string"): T => {
    if (!(field in o) || o[field] === undefined) argError(op, key, `missing field \`${field}\``)
    if (typeof o[field] !== kind) argError(op, key, `invalid type for field \`${field}\`, expected a ${kind}`)
    return o[field] as T
  }
  const optional = (field: string): unknown => (o[field] === undefined || o[field] === null ? null : o[field])
  const enabled = required<boolean>("enabled", "boolean")
  const endpoint = required<string>("endpoint", "string")
  const apiKey = required<string>("apiKey", "string")
  const model = required<string>("model", "string")

  const dim = optional("outputDimensionality")
  if (dim !== null && typeof dim !== "number") argError(op, key, "invalid type for field `outputDimensionality`, expected f64")

  const headers = optional("extraHeaders")
  let extraHeaders: Record<string, string> | null = null
  if (headers !== null) {
    if (typeof headers !== "object" || Array.isArray(headers)) argError(op, key, "invalid type for field `extraHeaders`, expected a map")
    extraHeaders = {}
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      if (typeof v !== "string") argError(op, key, "invalid type in field `extraHeaders`, expected a string")
      extraHeaders[k] = v
    }
  }
  const usize = (field: string): number | null => {
    const v = optional(field)
    if (v === null) return null
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) argError(op, key, `invalid value for field \`${field}\`, expected usize`)
    return v
  }
  return {
    enabled,
    endpoint,
    apiKey,
    model,
    outputDimensionality: dim as number | null,
    extraHeaders,
    maxChunkChars: usize("maxChunkChars"),
    overlapChunkChars: usize("overlapChunkChars"),
  }
}

// ── provider detection and endpoints (search.rs:1514-1716) ────────────────

function tryUrl(s: string): URL | null {
  try {
    return new URL(s)
  } catch {
    return null
  }
}

export function isGoogleEmbeddingConfig(cfg: EmbeddingConfig): boolean {
  const endpoint = cfg.endpoint.toLowerCase()
  return endpoint.includes("generativelanguage.googleapis.com") || endpoint.includes(":embedcontent")
}

export function isDoubaoMultimodalEmbeddingConfig(cfg: EmbeddingConfig): boolean {
  return rustTrim(cfg.model).toLowerCase().includes("doubao-embedding-vision")
}

export function supportsEmbeddingBatch(cfg: EmbeddingConfig): boolean {
  return !isGoogleEmbeddingConfig(cfg) && !isDoubaoMultimodalEmbeddingConfig(cfg)
}

function isVolcengineEmbeddingEndpoint(endpoint: string): boolean {
  const url = tryUrl(endpoint)
  let host: string
  if (url) {
    host = url.hostname.toLowerCase()
  } else {
    const trimmed = rustTrim(endpoint)
    const at = trimmed.indexOf("://")
    const rest = at === -1 ? trimmed : trimmed.slice(at + 3)
    host = rest.split(/[/?#]/)[0].toLowerCase()
  }
  return host === "volces.com" || host.endsWith(".volces.com") || host.includes("volcengine")
}

const trimEndSlashes = (s: string) => s.replace(/\/+$/, "")

function appendEndpointPath(endpoint: string, targetSuffix: string): string {
  const suffix = targetSuffix.replace(/^\/+/, "")
  const lowerSuffix = `/${suffix.toLowerCase()}`
  const url = tryUrl(endpoint)
  if (url) {
    const path = trimEndSlashes(url.pathname)
    const lowerPath = path.toLowerCase()
    if (lowerPath.endsWith(lowerSuffix)) {
      url.pathname = path === "" ? "/" : path
      return url.toString()
    }
    if (lowerPath.endsWith("/embeddings/multimodal") && lowerSuffix === "/embeddings") {
      const base = path.replace(/(\/multimodal)+$/, "")
      url.pathname = base === "" ? "/" : base
      return url.toString()
    }
    if (lowerPath.endsWith("/embeddings") && lowerSuffix === "/embeddings/multimodal") {
      url.pathname = `${path}/multimodal`
      return url.toString()
    }
    url.pathname = `${path}/${suffix}`.replaceAll("//", "/")
    return url.toString()
  }
  const q = endpoint.indexOf("?")
  const base = q === -1 ? endpoint : endpoint.slice(0, q)
  const query = q === -1 ? "" : endpoint.slice(q + 1)
  const trimmed = trimEndSlashes(base)
  const lower = trimmed.toLowerCase()
  let next: string
  if (lower.endsWith(lowerSuffix)) next = trimmed
  else if (lower.endsWith("/embeddings/multimodal") && lowerSuffix === "/embeddings") next = trimmed.replace(/(\/multimodal)+$/, "")
  else if (lower.endsWith("/embeddings") && lowerSuffix === "/embeddings/multimodal") next = `${trimmed}/multimodal`
  else next = `${trimmed}/${suffix}`
  return query === "" ? next : `${next}?${query}`
}

/** search.rs:1577 — the endpoint as is, unless it is a Volcengine host. */
export function volcengineEmbeddingEndpoint(cfg: EmbeddingConfig): string {
  const raw = rustTrim(cfg.endpoint)
  if (!isVolcengineEmbeddingEndpoint(raw)) return raw
  return appendEndpointPath(raw, isDoubaoMultimodalEmbeddingConfig(cfg) ? "/embeddings/multimodal" : "/embeddings")
}

function stripGoogleApiKeyQuery(endpoint: string): string {
  if (!endpoint.includes("?")) return endpoint
  const url = tryUrl(endpoint)
  if (url) {
    const kept = new URLSearchParams()
    for (const [k, v] of url.searchParams) if (k.toLowerCase() !== "key") kept.append(k, v)
    url.search = kept.toString()
    return url.toString().replace(/\?+$/, "")
  }
  const q = endpoint.indexOf("?")
  const base = endpoint.slice(0, q)
  const kept = endpoint
    .slice(q + 1)
    .split("&")
    .filter((pair) => {
      const eq = pair.indexOf("=")
      return (eq === -1 ? pair : pair.slice(0, eq)).toLowerCase() !== "key"
    })
  return kept.length === 0 ? base : `${base}?${kept.join("&")}`
}

/** search.rs:1637 */
export function googleEmbeddingEndpoint(cfg: EmbeddingConfig): string {
  const raw = trimEndSlashes(stripGoogleApiKeyQuery(rustTrim(cfg.endpoint)))
  if (raw.toLowerCase().includes(":batchembedcontents")) {
    return raw.replaceAll(":batchEmbedContents", ":embedContent").replaceAll(":batchembedcontents", ":embedContent")
  }
  if (raw.toLowerCase().includes(":embedcontent")) return raw
  let model = rustTrim(cfg.model)
  while (model.startsWith("models/")) model = model.slice("models/".length)
  return raw.toLowerCase().includes("/models/") ? `${raw}:embedContent` : `${raw}/models/${model}:embedContent`
}

/** search.rs:1691. Keys in serde_json's (sorted) order. */
export function googleEmbeddingBody(model: string, text: string, outputDimensionality: number | null): Record<string, unknown> {
  const m = rustTrim(model)
  const body: Record<string, unknown> = {
    content: { parts: [{ text }] },
    model: m.startsWith("models/") ? m : `models/${m}`,
  }
  if (outputDimensionality !== null && Number.isFinite(outputDimensionality) && outputDimensionality >= 1) {
    body.output_dimensionality = Math.min(Math.floor(outputDimensionality), 4294967295) // `as u32` saturates
  }
  return body
}

/** search.rs:1710 */
export function doubaoMultimodalEmbeddingBody(model: string, text: string): Record<string, unknown> {
  return { encoding_format: "float", input: [{ text, type: "text" }], model }
}

// ── headers (search.rs:1481-1512) ─────────────────────────────────────────

export function isSafeExtraHeaderName(name: string): boolean {
  return name.length > 0 && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)
}

export function isReservedExtraHeaderName(name: string): boolean {
  return ["authorization", "content-type", "host", "content-length", "origin", "x-goog-api-key"].includes(rustTrim(name).toLowerCase())
}

/** http::HeaderValue::from_str: visible ASCII and tab only. */
const isSendableHeaderValue = (v: string) => /^[\t\x20-\x7e]*$/.test(v)

export class EmbeddingBuildError extends Error {}

export interface EmbeddingRequest {
  url: string
  headers: Array<[string, string]>
  body: string
  /** Header names that must not follow a redirect to another origin. */
  credentialHeaders: string[]
}

function headersFor(cfg: EmbeddingConfig, google: boolean): Pick<EmbeddingRequest, "headers" | "credentialHeaders"> {
  const headers: Array<[string, string]> = [["Content-Type", "application/json"]]
  const credentialHeaders: string[] = []
  const key = rustTrim(cfg.apiKey)
  if (key.length > 0) {
    const [name, value] = google ? ["x-goog-api-key", key] : ["Authorization", `Bearer ${key}`]
    if (!isSendableHeaderValue(value)) throw new EmbeddingBuildError("the API key contains characters that cannot be sent in a header")
    headers.push([name, value])
    credentialHeaders.push(name.toLowerCase())
  }
  // BTreeMap order: byte order of the names as given.
  const extra = Object.entries(cfg.extraHeaders ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  for (const [rawName, rawValue] of extra) {
    const name = rustTrim(rawName)
    const value = rustTrim(rawValue)
    if (name.length === 0 || value.length === 0 || !isSafeExtraHeaderName(name) || isReservedExtraHeaderName(name)) continue
    if (!isSendableHeaderValue(value)) throw new EmbeddingBuildError(`the value of header ${name} contains characters that cannot be sent`)
    headers.push([name, value])
    credentialHeaders.push(name.toLowerCase())
  }
  return { headers, credentialHeaders }
}

/** One text (search.rs:1346-1397). Throws EmbeddingBuildError for unsendable header values. */
export function buildEmbeddingRequest(text: string, cfg: EmbeddingConfig): EmbeddingRequest {
  const google = isGoogleEmbeddingConfig(cfg)
  const doubao = isDoubaoMultimodalEmbeddingConfig(cfg)
  const url = google ? googleEmbeddingEndpoint(cfg) : volcengineEmbeddingEndpoint(cfg)
  const body = google
    ? googleEmbeddingBody(cfg.model, text, cfg.outputDimensionality)
    : doubao
      ? doubaoMultimodalEmbeddingBody(cfg.model, text)
      : { input: text, model: cfg.model }
  return { url, ...headersFor(cfg, google), body: JSON.stringify(body) }
}

/** OpenAI-compatible batch (search.rs:1223-1252). */
export function buildEmbeddingBatchRequest(texts: readonly string[], cfg: EmbeddingConfig): EmbeddingRequest {
  return { url: volcengineEmbeddingEndpoint(cfg), ...headersFor(cfg, false), body: JSON.stringify({ input: texts, model: cfg.model }) }
}

// ── addresses Cloudflare cannot reach ─────────────────────────────────────

function ipv4Private([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  )
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".")
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null
  const n = parts.map(Number)
  return n.every((x) => x <= 255) ? n : null
}

function parseIpv6(host: string): number[] | null {
  let h = host
  // A dotted IPv4 tail (::ffff:1.2.3.4) becomes two hex groups.
  const lastColon = h.lastIndexOf(":")
  const v4 = parseIpv4(h.slice(lastColon + 1))
  if (v4) h = `${h.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  const halves = h.split("::")
  if (halves.length > 2) return null
  const parse = (s: string) => (s === "" ? [] : s.split(":").map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN)))
  const head = parse(halves[0])
  const rest = halves.length === 2 ? parse(halves[1]) : []
  const fill = 8 - head.length - rest.length
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return null
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill(0), ...rest]
  return groups.length === 8 && groups.every((g) => Number.isInteger(g)) ? groups : null
}

function ipv6Private(g: number[]): boolean {
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0)
  if (zeros(8)) return true // ::
  if (zeros(7) && g[7] === 1) return true // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link local
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  const embedded = [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]
  if (zeros(5) && g[5] === 0xffff) return ipv4Private(embedded) // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return ipv4Private(embedded) // NAT64
  return false
}

/**
 * True for hosts that only exist on the owner's own computer or network:
 * localhost names, private and link-local IPs, single-label names and the
 * local-only domains. The Worker runs on Cloudflare and cannot reach them.
 */
export function cloudUnreachableHost(url: URL): boolean {
  let host = url.hostname.toLowerCase()
  if (host.startsWith("[") && host.endsWith("]")) {
    const g = parseIpv6(host.slice(1, -1))
    return g === null ? true : ipv6Private(g)
  }
  if (host.endsWith(".")) host = host.slice(0, -1)
  const v4 = parseIpv4(host)
  if (v4) return ipv4Private(v4)
  if (!host.includes(".")) return true
  return ["localhost", "local", "internal", "home.arpa", "lan"].some((d) => host === d || host.endsWith(`.${d}`))
}

export function cloudUnreachableMessage(prefix: string, host: string): string {
  return (
    `${prefix}: ${host} is an address on your own computer or local network. ` +
    "wiki-end runs on Cloudflare's servers, so it cannot reach embedding servers there, " +
    "such as LM Studio or Ollama running on your computer. " +
    "In Settings -> Embedding, use an embedding service with a public internet address instead."
  )
}

// ── response parsing (search.rs:1280-1329, 1444-1479) ─────────────────────

function numbersOf(values: unknown[], what: string): number[] {
  const out: number[] = []
  for (const v of values) {
    if (typeof v !== "number") throw `${what} contains non-number values`
    if (!Number.isFinite(v)) throw `${what} contains non-finite values`
    out.push(Math.fround(v))
  }
  return out
}

const field = (v: unknown, k: string): unknown =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined

export function parseEmbeddingValues(data: unknown, isGoogle: boolean, isDoubaoMultimodal: boolean): number[] {
  let values: unknown
  if (isGoogle) values = field(field(data, "embedding"), "values")
  else if (isDoubaoMultimodal) values = field(field(data, "data"), "embedding")
  else {
    const arr = field(data, "data")
    values = Array.isArray(arr) ? field(arr[0], "embedding") : undefined
  }
  if (!Array.isArray(values)) throw "Embedding response missing vector"
  const out = numbersOf(values, "Embedding response")
  if (out.length === 0) throw "Embedding response vector is empty"
  return out
}

export function parseEmbeddingBatchValues(data: unknown, expected: number): number[][] {
  const entries = field(data, "data")
  if (!Array.isArray(entries)) throw "Embedding batch response missing data array"
  if (entries.length !== expected) throw `Embedding batch returned ${entries.length} vectors for ${expected} inputs`
  const indexed: Array<[number, number[]]> = []
  entries.forEach((entry, position) => {
    const raw = field(entry, "index")
    const index = typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : position
    if (index >= expected) throw "Embedding batch response contains an out-of-range index"
    const values = field(entry, "embedding")
    if (!Array.isArray(values)) throw "Embedding batch response missing vector"
    const vector = numbersOf(values, "Embedding batch response")
    if (vector.length === 0) throw "Embedding batch response vector is empty"
    indexed.push([index, vector])
  })
  indexed.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < indexed.length; i++) {
    if (indexed[i - 1][0] === indexed[i][0]) throw "Embedding batch response contains duplicate indexes"
  }
  const dim = indexed.length ? indexed[0][1].length : 0
  if (indexed.some(([, v]) => v.length !== dim)) throw "Embedding batch response contains inconsistent vector dimensions"
  return indexed.map(([, v]) => v)
}

// ── retry helpers (search.rs:1331, 1429) ──────────────────────────────────

export function looksLikeOversizeError(status: number, body: string): boolean {
  if (status === 413) return true
  const lower = body.toLowerCase()
  return ["too long", "maximum context", "max_tokens", "max tokens", "context length", "token limit", "exceeds", "input length"].some((p) =>
    lower.includes(p),
  )
}

/** The first half of the characters, or null when there is nothing to halve. */
export function halveTextOnCharBoundary(text: string): string | null {
  const cs = chars(text)
  if (cs.length <= 1) return null
  return cs.slice(0, Math.max(Math.floor(cs.length / 2), 1)).join("")
}

// ── output and status formatting ──────────────────────────────────────────

const REASONS: Record<number, string> = {
  100: "Continue", 101: "Switching Protocols", 102: "Processing",
  200: "OK", 201: "Created", 202: "Accepted", 203: "Non Authoritative Information", 204: "No Content", 205: "Reset Content",
  206: "Partial Content", 207: "Multi-Status", 208: "Already Reported", 226: "IM Used",
  300: "Multiple Choices", 301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 305: "Use Proxy",
  307: "Temporary Redirect", 308: "Permanent Redirect",
  400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
  406: "Not Acceptable", 407: "Proxy Authentication Required", 408: "Request Timeout", 409: "Conflict", 410: "Gone",
  411: "Length Required", 412: "Precondition Failed", 413: "Payload Too Large", 414: "URI Too Long", 415: "Unsupported Media Type",
  416: "Range Not Satisfiable", 417: "Expectation Failed", 418: "I'm a teapot", 421: "Misdirected Request", 422: "Unprocessable Entity",
  423: "Locked", 424: "Failed Dependency", 426: "Upgrade Required", 428: "Precondition Required", 429: "Too Many Requests",
  431: "Request Header Fields Too Large", 451: "Unavailable For Legal Reasons",
  500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
  505: "HTTP Version Not Supported", 506: "Variant Also Negotiates", 507: "Insufficient Storage", 508: "Loop Detected",
  510: "Not Extended", 511: "Network Authentication Required",
}

/** reqwest's `{status}`: the code and http's canonical reason. */
export function statusLine(code: number): string {
  return `${code} ${REASONS[code] ?? "<unknown status code>"}`
}

const firstChars = (s: string, n: number) => (charCount(s) <= n ? s : chars(s).slice(0, n).join(""))

// ── transport ─────────────────────────────────────────────────────────────

interface Wording {
  request: string
  read: string
}
const SINGLE: Wording = { request: "Embedding request failed", read: "Embedding response read failed" }
const BATCH: Wording = { request: "Embedding batch request failed", read: "Embedding batch response read failed" }

function secretsOf(cfg: EmbeddingConfig): string[] {
  const values = [rustTrim(cfg.apiKey), ...Object.values(cfg.extraHeaders ?? {}).map(rustTrim)]
  return values.filter((v) => v.length >= 4).sort((a, b) => b.length - a.length)
}

function hide(text: string, secrets: readonly string[]): string {
  let out = text
  for (const s of secrets) out = out.split(s).join("[hidden]")
  return out
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${Math.round(n / (1024 * 1024))} MB` : `${n} bytes`
}

/** Checks one URL hop; returns the parsed URL or throws the error text. */
function checkedUrl(raw: string, base: string | undefined, prefix: string): URL {
  let url: URL
  try {
    url = base === undefined ? new URL(raw) : new URL(raw, base)
  } catch {
    throw `${prefix}: the embedding endpoint is not a valid web address. It must start with https:// (or http://).`
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw `${prefix}: only https:// and http:// embedding endpoints are supported.`
  }
  if (cloudUnreachableHost(url)) throw cloudUnreachableMessage(prefix, url.hostname)
  return url
}

const ABORTED = Symbol("aborted")

/** POST the request, follow redirects with care, read a capped body. */
async function exchange(
  req: EmbeddingRequest,
  opts: FetchOptions,
  words: Wording,
  secrets: readonly string[],
): Promise<{ status: number; text: string }> {
  const timeoutMs = opts.timeoutMs ?? EMBEDDING_TIMEOUT_MS
  const maxBody = opts.maxBodyBytes ?? MAX_RESPONSE_BYTES
  let url = checkedUrl(req.url, undefined, words.request)
  const origin = url.origin
  let method = "POST"
  let body: string | undefined = req.body
  let headers = req.headers.slice()

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const aborted = new Promise<typeof ABORTED>((resolve) => controller.signal.addEventListener("abort", () => resolve(ABORTED), { once: true }))
  try {
    let response: Response
    for (let hop = 0; ; hop++) {
      try {
        const sent = opts.fetcher(url.toString(), { method, headers, body, redirect: "manual", signal: controller.signal })
        const r = await Promise.race([sent, aborted])
        if (r === ABORTED) throw ABORTED
        response = r
      } catch (e) {
        if (e === ABORTED || controller.signal.aborted) throw `${words.request}: operation timed out`
        throw hide(`${words.request}: ${describe(e)}`, secrets)
      }
      const location = response.headers.get("Location")
      if (![301, 302, 303, 307, 308].includes(response.status) || location === null) break
      await response.body?.cancel().catch(() => {})
      if (hop >= MAX_REDIRECTS) throw `${words.request}: too many redirects`
      const next = checkedUrl(location, url.toString(), words.request)
      if (response.status !== 307 && response.status !== 308 && method !== "GET" && method !== "HEAD") {
        method = "GET"
        body = undefined
        headers = headers.filter(([n]) => !["content-type", "content-length"].includes(n.toLowerCase()))
      }
      if (next.origin !== origin) headers = headers.filter(([n]) => !req.credentialHeaders.includes(n.toLowerCase()))
      url = next
    }

    // Body with a size cap and the same deadline.
    const parts: Uint8Array[] = []
    let total = 0
    if (response.body) {
      const reader = response.body.getReader()
      for (;;) {
        let step: ReadableStreamReadResult<Uint8Array> | typeof ABORTED
        try {
          step = await Promise.race([reader.read(), aborted])
        } catch (e) {
          throw hide(`${words.read}: ${controller.signal.aborted ? "operation timed out" : describe(e)}`, secrets)
        }
        if (step === ABORTED) {
          reader.cancel().catch(() => {})
          throw `${words.read}: operation timed out`
        }
        if (step.done) break
        total += step.value.byteLength
        if (total > maxBody) {
          reader.cancel().catch(() => {})
          throw `${words.read}: the answer is larger than ${formatBytes(maxBody)}`
        }
        parts.push(step.value)
      }
    }
    const bytes = new Uint8Array(total)
    let at = 0
    for (const p of parts) {
      bytes.set(p, at)
      at += p.byteLength
    }
    // Keys can come back in error bodies; hide them before anything is cut.
    return { status: response.status, text: hide(new TextDecoder().decode(bytes), secrets) }
  } finally {
    clearTimeout(timer)
  }
}

function build<T>(fn: () => T, words: Wording): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof EmbeddingBuildError) throw `${words.request}: builder error: ${e.message}`
    throw e
  }
}

type Once = { ok: true; vector: number[] } | { ok: false; oversize: boolean; message: string }

/** search.rs:1346 fetch_embedding_once */
async function fetchEmbeddingOnce(text: string, cfg: EmbeddingConfig, opts: FetchOptions, secrets: readonly string[]): Promise<Once> {
  const req = build(() => buildEmbeddingRequest(text, cfg), SINGLE)
  const { status, text: answer } = await exchange(req, opts, SINGLE, secrets)
  if (status < 200 || status > 299) {
    const message = `Embedding API HTTP ${statusLine(status)}: ${firstChars(answer, 200)}`
    return { ok: false, oversize: looksLikeOversizeError(status, answer), message }
  }
  let data: unknown
  try {
    data = JSON.parse(answer)
  } catch (e) {
    return { ok: false, oversize: false, message: `Embedding response parse failed: ${describe(e)}: ${firstChars(answer, 200)}` }
  }
  try {
    return { ok: true, vector: parseEmbeddingValues(data, isGoogleEmbeddingConfig(cfg), isDoubaoMultimodalEmbeddingConfig(cfg)) }
  } catch (e) {
    return { ok: false, oversize: false, message: String(e) }
  }
}

/**
 * search.rs:1176 fetch_embedding_with_retry: on an oversize answer, halve the
 * text and try again, at most `maxRetries` times. Rejects with a plain string.
 */
export async function fetchEmbeddingWithRetry(text: string, cfg: EmbeddingConfig, maxRetries: number, opts: FetchOptions): Promise<number[]> {
  const secrets = secretsOf(cfg)
  let current = text
  let attempts = 0
  for (;;) {
    attempts++
    const r = await fetchEmbeddingOnce(current, cfg, opts, secrets)
    if (r.ok) return r.vector
    if (!r.oversize) throw r.message
    const halved = attempts <= maxRetries && utf8Len(current) > 64 ? halveTextOnCharBoundary(current) : null
    if (halved === null) {
      // Rust prints the byte length here, despite the word "chars".
      throw `Endpoint rejected input even at ${utf8Len(current)} chars. Lower Settings -> Embedding -> Max Chunk Chars. ${r.message}`
    }
    current = halved
  }
}

/** search.rs:1210 fetch_embedding_batch */
export async function fetchEmbeddingBatch(texts: readonly string[], cfg: EmbeddingConfig, opts: FetchOptions): Promise<number[][]> {
  if (texts.length === 0 || texts.length > MAX_BATCH) throw "Embedding batch must contain between 1 and 64 inputs"
  if (!supportsEmbeddingBatch(cfg)) throw "This embedding provider does not use the OpenAI-compatible batch format"
  const secrets = secretsOf(cfg)
  const req = build(() => buildEmbeddingBatchRequest(texts, cfg), BATCH)
  const { status, text } = await exchange(req, opts, BATCH, secrets)
  if (status < 200 || status > 299) throw `Embedding batch API HTTP ${statusLine(status)}: ${firstChars(text, 200)}`
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (e) {
    throw `Embedding batch response parse failed: ${describe(e)}: ${firstChars(text, 200)}`
  }
  return parseEmbeddingBatchValues(data, texts.length)
}
