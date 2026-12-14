// web_search: the desktop answers it in Rust because most search APIs refuse
// browser calls (CORS). Here the Durable Object makes the outbound request.
// Ground truth: src-tauri/src/commands/external_search.rs and
// src-tauri/src/agent/tools.rs (run_web_search and the *_search providers).
//
// Web-only safeguards (the desktop has none of these): addresses must be
// http(s); hosts on the owner's own computer or network are refused with an
// explanation (Cloudflare cannot reach them); redirects are followed by hand
// and a request that carries an API key never follows one to another host;
// response bodies are capped; API keys are scrubbed from every error.
import type { Args } from "./commands/args"

export const WEB_SEARCH_TIMEOUT_MS = 30_000
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 10 // reqwest's default policy
const DEFAULT_MAX_RESULTS = 10 // external_search.rs: max_results.unwrap_or(10)

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>

export interface WebSearchProviderOverride {
  apiKey?: string | null
  baseUrl?: string | null
  ollamaUrl?: string | null
  searXngUrl?: string | null
  searXngCategories?: string[] | null
  serpApiEngine?: string | null
}

export interface WebSearchConfig {
  provider: string
  apiKey: string
  ollamaUrl?: string | null
  searXngUrl?: string | null
  searXngCategories?: string[] | null
  serpApiEngine?: string | null
  providerConfigs?: Record<string, WebSearchProviderOverride> | null
}

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  source: string
}

export interface WebSearchOptions {
  timeoutMs?: number
  maxBodyBytes?: number
}

interface Item {
  title: string
  url: string
  snippet: string
}

const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

// ---------------------------------------------------------------- arguments

const OP = "web_search"
function badArg(key: string, want: string): never {
  throw `invalid args \`${key}\` for command \`${OP}\`: expected ${want}`
}

function optStrField(o: Record<string, unknown>, key: string, where: string): string | null | undefined {
  const v = o[key]
  if (v === undefined || v === null) return v
  if (typeof v !== "string") badArg("config", `${where}${key} to be a string`)
  return v
}
function optStrList(o: Record<string, unknown>, key: string, where: string): string[] | null | undefined {
  const v = o[key]
  if (v === undefined || v === null) return v
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) badArg("config", `${where}${key} to be a list of strings`)
  return v as string[]
}

/** serde shape of WebSearchConfig (tools.rs:342-374); unknown fields are ignored like serde does. */
function parseConfig(raw: unknown): WebSearchConfig {
  if (!isObj(raw)) badArg("config", "a search settings object")
  if (typeof raw.provider !== "string") badArg("config", "provider to be a string")
  const config: WebSearchConfig = {
    provider: raw.provider,
    apiKey: optStrField(raw, "apiKey", "") ?? "",
    ollamaUrl: optStrField(raw, "ollamaUrl", ""),
    searXngUrl: optStrField(raw, "searXngUrl", ""),
    searXngCategories: optStrList(raw, "searXngCategories", ""),
    serpApiEngine: optStrField(raw, "serpApiEngine", ""),
  }
  const pc = raw.providerConfigs
  if (pc !== undefined && pc !== null) {
    if (!isObj(pc)) badArg("config", "providerConfigs to be an object")
    // No prototype: a provider called "__proto__" or "constructor" is just a name.
    const out = Object.create(null) as Record<string, WebSearchProviderOverride>
    for (const [name, value] of Object.entries(pc)) {
      const where = `providerConfigs.${name.slice(0, 40)}.`
      if (!isObj(value)) badArg("config", `${where.slice(0, -1)} to be an object`)
      out[name] = {
        apiKey: optStrField(value, "apiKey", where),
        baseUrl: optStrField(value, "baseUrl", where),
        ollamaUrl: optStrField(value, "ollamaUrl", where),
        searXngUrl: optStrField(value, "searXngUrl", where),
        searXngCategories: optStrList(value, "searXngCategories", where),
        serpApiEngine: optStrField(value, "serpApiEngine", where),
      }
    }
    config.providerConfigs = out
  }
  return config
}

/** `{query, config, maxResults?}` as the frontend sends it (src/lib/web-search.ts). */
export function parseWebSearchArgs(args: Args): { query: string; config: WebSearchConfig; maxResults: number } {
  if (typeof args.query !== "string") badArg("query", "a string")
  const config = parseConfig(args.config)
  const m = args.maxResults
  let maxResults = DEFAULT_MAX_RESULTS
  if (m !== undefined && m !== null) {
    if (typeof m !== "number" || !Number.isInteger(m) || m < 0) badArg("maxResults", "a whole number of 0 or more")
    maxResults = m
  }
  return { query: args.query, config, maxResults }
}

// ------------------------------------------------------------ Rust helpers

/** serde_json Value::get: only own keys of an object. */
const get = (v: unknown, key: string): unknown => (isObj(v) && has(v, key) ? v[key] : undefined)
const asStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)
const asArr = (v: unknown): unknown[] | undefined => (Array.isArray(v) ? v : undefined)

/** tools.rs:2892 trim_text, counted in Unicode scalar values. */
function trimText(value: string, maxChars: number): string {
  const chars = Array.from(value)
  return chars.length <= maxChars ? value : `${chars.slice(0, maxChars).join("")}...`
}

/** tools.rs:2900 url_encode: unreserved bytes kept, space as +, the rest %XX. */
export function urlEncode(value: string): string {
  let out = ""
  for (const byte of new TextEncoder().encode(value)) {
    const c = String.fromCharCode(byte)
    if (/[A-Za-z0-9\-_.~]/.test(c)) out += c
    else if (byte === 0x20) out += "+"
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`
  }
  return out
}

// http crate StatusCode Display: "<code> <canonical reason>".
const REASONS: Record<number, string> = {
  100: "Continue", 101: "Switching Protocols", 102: "Processing",
  200: "OK", 201: "Created", 202: "Accepted", 203: "Non Authoritative Information", 204: "No Content",
  205: "Reset Content", 206: "Partial Content", 207: "Multi-Status", 208: "Already Reported", 226: "IM Used",
  300: "Multiple Choices", 301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified",
  305: "Use Proxy", 307: "Temporary Redirect", 308: "Permanent Redirect",
  400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found",
  405: "Method Not Allowed", 406: "Not Acceptable", 407: "Proxy Authentication Required", 408: "Request Timeout",
  409: "Conflict", 410: "Gone", 411: "Length Required", 412: "Precondition Failed", 413: "Payload Too Large",
  414: "URI Too Long", 415: "Unsupported Media Type", 416: "Range Not Satisfiable", 417: "Expectation Failed",
  418: "I'm a teapot", 421: "Misdirected Request", 422: "Unprocessable Entity", 423: "Locked",
  424: "Failed Dependency", 426: "Upgrade Required", 428: "Precondition Required", 429: "Too Many Requests",
  431: "Request Header Fields Too Large", 451: "Unavailable For Legal Reasons",
  500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable",
  504: "Gateway Timeout", 505: "HTTP Version Not Supported", 506: "Variant Also Negotiates",
  507: "Insufficient Storage", 508: "Loop Detected", 510: "Not Extended", 511: "Network Authentication Required",
}
const statusLabel = (s: number) => `${s} ${REASONS[s] ?? "<unknown status code>"}`
const isSuccess = (s: number) => s >= 200 && s < 300

/** tools.rs:393 WebSearchConfig::resolved: the active provider's override wins, field by field. */
function resolved(config: WebSearchConfig): WebSearchConfig {
  const provider = config.provider.trim().toLowerCase()
  const all = config.providerConfigs
  const o = all && has(all, provider) ? all[provider] : undefined
  if (!o) return config
  return {
    provider: config.provider,
    apiKey: o.apiKey ?? config.apiKey,
    ollamaUrl: o.ollamaUrl ?? config.ollamaUrl,
    searXngUrl: o.searXngUrl ?? config.searXngUrl,
    searXngCategories: o.searXngCategories ?? config.searXngCategories,
    serpApiEngine: o.serpApiEngine ?? config.serpApiEngine,
    providerConfigs: config.providerConfigs,
  }
}

/** tools.rs:1322 web_search_result_limit. */
const resultLimit = (provider: string, requested: number) =>
  Math.min(Math.max(requested, 1), provider === "bocha" ? 50 : 20)

/** The first key that is present wins, even when its value is not a string (serde `or_else` on `get`). */
function firstPresent(...candidates: (() => unknown)[]): unknown {
  for (const c of candidates) {
    const v = c()
    if (v !== undefined) return v
  }
  return undefined
}

/** tools.rs:2090 normalize_web_result. */
function normalize(value: unknown): Item {
  const meta = get(value, "metadata")
  const title = firstPresent(
    () => get(value, "title"),
    () => get(meta, "title"),
  )
  const url = firstPresent(
    () => get(value, "url"),
    () => get(value, "link"),
    () => get(meta, "sourceURL"),
    () => get(meta, "url"),
    () => get(value, "original"),
    () => get(value, "thumbnail"),
  )
  const snippet = firstPresent(
    () => get(value, "snippet"),
    () => get(value, "content"),
    () => get(value, "description"),
    () => get(meta, "description"),
    () => get(value, "summary"),
    () => get(value, "markdown"),
  )
  return { title: asStr(title) ?? "Untitled", url: asStr(url) ?? "", snippet: asStr(snippet) ?? "" }
}

/** tools.rs:2125 extract_web_items / extract_nested_web_items. */
function extractWebItems(value: unknown, keys: string[]): unknown[] {
  for (const key of keys) {
    const candidate = get(value, key)
    if (candidate === undefined) continue
    const list = asArr(candidate)
    if (list) return list
    for (const k of ["web", "results", "items"]) {
      const nested = asArr(get(candidate, k))
      if (nested) return nested
    }
  }
  return []
}

/** external_search.rs:60 hostname_label. */
function hostnameLabel(url: string): string | undefined {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return undefined
  }
  if (!host) return undefined
  return host.startsWith("www.") ? host.slice(4) : host
}

// ------------------------------------------------------------ network rules

const PRIVATE_SUFFIXES = [".localhost", ".local", ".lan", ".internal", ".home.arpa", ".intranet", ".corp", ".home"]

function privateIpv4(host: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT, Tailscale
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224 // multicast and reserved
  )
}

function privateIpv6(bracketed: string): boolean {
  const h = bracketed.slice(1, -1).toLowerCase()
  if (h.startsWith("::")) return true // ::, ::1, IPv4-mapped and IPv4-compatible forms
  const first = parseInt(h.split(":")[0], 16)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00
}

/** Hosts a Cloudflare server can never reach: the owner's own computer or home network. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "")
  if (!h) return true
  if (h.startsWith("[")) return privateIpv6(h)
  if (h === "localhost" || PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return true
  if (/^[\d.]+$/.test(h)) return privateIpv4(h)
  return !h.includes(".") // a single name like "nas" or "searxng" only exists on a local network
}

/** A request that never left: the reason goes after "Network error reaching <provider>: ". */
class NetError {
  constructor(readonly message: string) {}
}

function checkTarget(url: string): URL {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new NetError("the address must start with http:// or https://")
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new NetError("the address must start with http:// or https://")
  if (isPrivateHost(u.hostname)) {
    throw new NetError(
      `${u.hostname} is on your own computer or home network. wiki-end runs on Cloudflare's servers, which cannot reach it. ` +
        "Use an address that can be reached from the internet, or choose another search provider in Settings.",
    )
  }
  return u
}

interface Req {
  provider: string // display name used in the Rust messages
  readName: string // name in "Failed to read <x> response"
  url: string
  method: "GET" | "POST"
  headers: Record<string, string>
  body?: unknown
  carriesKey: boolean
}

interface Got {
  status: number
  text: string
}

class Fetcher {
  constructor(
    private readonly fetchFn: FetchFn,
    private readonly signal: AbortSignal,
    private readonly maxBody: number,
  ) {}

  /** One request with hand-followed redirects; failures become "Network error reaching <provider>: …". */
  async send(req: Req): Promise<Got> {
    let url = req.url
    let method: string = req.method
    let body = req.body === undefined ? undefined : JSON.stringify(req.body)
    const headers = { ...req.headers }
    if (body !== undefined) headers["Content-Type"] = "application/json"
    let origin: URL
    try {
      origin = checkTarget(url)
    } catch (e) {
      throw this.netError(req.provider, e)
    }
    for (let hops = 0; ; hops++) {
      let res: Response
      try {
        checkTarget(url)
        res = await this.fetchFn(url, { method, headers, body, redirect: "manual", signal: this.signal })
      } catch (e) {
        throw this.netError(req.provider, e)
      }
      const location = res.headers.get("location")
      if (![301, 302, 303, 307, 308].includes(res.status) || location === null) {
        return { status: res.status, text: await this.read(req, res) }
      }
      await res.body?.cancel().catch(() => undefined)
      if (hops >= MAX_REDIRECTS) throw `Network error reaching ${req.provider}: too many redirects`
      let next: URL
      try {
        next = new URL(location, url)
      } catch {
        throw `Network error reaching ${req.provider}: it sent wiki-end to an address that is not valid`
      }
      if (req.carriesKey && next.hostname !== origin.hostname) {
        throw (
          `Network error reaching ${req.provider}: it sent wiki-end to another site (${next.hostname}). ` +
          `wiki-end did not follow, so your API key stays with ${req.provider}.`
        )
      }
      if (req.carriesKey && origin.protocol === "https:" && next.protocol !== "https:") {
        throw (
          `Network error reaching ${req.provider}: it tried to switch to an unencrypted http:// address. ` +
          "wiki-end did not follow, so your API key stays private."
        )
      }
      // Fetch and reqwest rule: 303, and 301/302 after POST, continue as GET without a body.
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET"
        body = undefined
        delete headers["Content-Type"]
      }
      url = next.href
    }
  }

  private netError(provider: string, e: unknown): string {
    if (e instanceof NetError) return `Network error reaching ${provider}: ${e.message}`
    if (this.signal.aborted) return `Network error reaching ${provider}: no answer within 30 seconds`
    return `Network error reaching ${provider}: ${e instanceof Error ? e.message : String(e)}`
  }

  /** The body as text, read in chunks so a huge answer is cut off at the cap. */
  private async read(req: Req, res: Response): Promise<string> {
    const fail = (why: string) => `Failed to read ${req.readName} response: ${why}`
    const tooBig = fail("it is larger than 2 MB")
    const declared = Number(res.headers.get("content-length"))
    if (Number.isFinite(declared) && declared > this.maxBody) {
      await res.body?.cancel().catch(() => undefined)
      throw tooBig
    }
    if (!res.body) return ""
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    const aborted = new Promise<never>((_, reject) => {
      if (this.signal.aborted) reject(new Error("aborted"))
      this.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
    })
    aborted.catch(() => undefined)
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), aborted])
        if (done) break
        size += value.byteLength
        if (size > this.maxBody) {
          await reader.cancel().catch(() => undefined)
          throw new NetError("too big")
        }
        chunks.push(value)
      }
    } catch (e) {
      if (e instanceof NetError) throw tooBig
      await reader.cancel().catch(() => undefined)
      if (this.signal.aborted) throw fail("no answer within 30 seconds")
      throw fail(e instanceof Error ? e.message : String(e))
    }
    const all = new Uint8Array(size)
    let at = 0
    for (const c of chunks) {
      all.set(c, at)
      at += c.byteLength
    }
    return new TextDecoder().decode(all)
  }
}

// ---------------------------------------------------------------- providers

type Parse = (value: unknown) => Item[]

/** tools.rs:2022 parse_web_json_response + 2045 provider_payload_error. */
async function sendJson(f: Fetcher, req: Req, parse: Parse): Promise<Item[]> {
  const { status, text } = await f.send(req)
  const p = req.provider
  if (!isSuccess(status)) throw `${p} search failed (${statusLabel(status)}): ${trimText(text, 300)}`
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw `${p} returned invalid JSON: ${trimText(text, 300)}`
  }
  const error = asStr(get(value, "error"))
  if (error !== undefined) throw `${p} search failed: ${error}`
  if (p === "Bocha Search") {
    const code = get(value, "code")
    const n = typeof code === "number" && Number.isInteger(code) ? code : undefined
    if (n !== 200) {
      const msg = asStr(get(value, "msg"))
      throw `${p} failed (code ${n ?? 0}): ${msg !== undefined && msg.trim() !== "" ? msg : "unknown API error"}`
    }
  }
  if (p === "Brave Search" && get(value, "web") === undefined) {
    const message = asStr(get(value, "message"))
    if (message !== undefined) throw `${p} search failed: ${message}`
  }
  return parse(value)
}

const listAt = (value: unknown, ...path: string[]): Item[] => {
  let v = value
  for (const k of path) v = get(v, k)
  return (asArr(v) ?? []).map(normalize)
}

/** tools.rs:2150 required_api_key. */
function requiredKey(config: WebSearchConfig, provider: string): string {
  const key = config.apiKey.trim()
  if (!key) throw `${provider} web.search requires an API key in Settings.`
  return key
}

const nonBlank = (v: string | null | undefined): v is string => typeof v === "string" && v.trim() !== ""
const stripSlashes = (v: string) => v.replace(/\/+$/, "")

/** tools.rs:1723. Base URL and key come only from providerConfigs.firecrawl. */
async function firecrawl(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const all = config.providerConfigs
  const o = all && has(all, "firecrawl") ? all.firecrawl : undefined
  const baseUrl = o?.baseUrl
  const base = stripSlashes((nonBlank(baseUrl) ? baseUrl : "https://api.firecrawl.dev").trim())
  const rawKey = o?.apiKey
  const key = nonBlank(rawKey) ? rawKey.trim() : undefined
  const headers: Record<string, string> = { Accept: "application/json" }
  if (key) headers.Authorization = `Bearer ${key}`
  const { status, text } = await f.send({
    provider: "Firecrawl Search",
    readName: "Firecrawl",
    url: `${base}/v2/search`,
    method: "POST",
    headers,
    body: { query, limit: max },
    carriesKey: key !== undefined,
  })
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw `Firecrawl search returned invalid JSON: ${trimText(text, 300)}`
  }
  if (!isSuccess(status) || get(parsed, "success") === false) {
    const error = asStr(get(parsed, "error"))
    if (error === undefined) throw `Firecrawl search failed (${statusLabel(status)})`
    throw error.toLowerCase().includes("ip address looks suspicious")
      ? "Firecrawl Search rejected this IP for key-free access. Add a Firecrawl API key in Settings or choose another Web Search provider."
      : `Firecrawl search failed: ${error}`
  }
  return extractWebItems(parsed, ["data", "results"]).map(normalize)
}

/** tools.rs:1776 + 2161 normalize_searxng_url. */
async function searxng(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const configured = config.searXngUrl
  if (!nonBlank(configured)) throw "SearXNG URL is required for web.search"
  let url = stripSlashes(configured.trim())
  if (!url.startsWith("http://") && !url.startsWith("https://")) url = `https://${url}`
  if (!url.endsWith("/search")) url += "/search"
  const categories = config.searXngCategories ?? ["general"]
  url += `?q=${urlEncode(query)}&format=json&categories=${urlEncode(categories.join(","))}`
  const { status, text } = await f.send({
    provider: "SearXNG",
    readName: "SearXNG",
    url,
    method: "GET",
    headers: { Accept: "application/json" },
    carriesKey: false,
  })
  if (!isSuccess(status)) throw `SearXNG search failed (${statusLabel(status)}): ${trimText(text, 300)}`
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw `SearXNG returned invalid JSON: ${trimText(text, 300)}`
  }
  return (asArr(get(parsed, "results")) ?? []).slice(0, max).map(normalize)
}

/** tools.rs:1830. */
function tavily(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const key = requiredKey(config, "Tavily")
  return sendJson(
    f,
    {
      provider: "Tavily",
      readName: "Tavily",
      url: "https://api.tavily.com/search",
      method: "POST",
      headers: {},
      body: { api_key: key, query, max_results: max, search_depth: "advanced", include_answer: false },
      carriesKey: true,
    },
    (v) => listAt(v, "results"),
  )
}

/** tools.rs:1860. The key goes to the configured Ollama address, as on the desktop. */
function ollama(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const key = requiredKey(config, "Ollama")
  const configured = config.ollamaUrl
  const base = stripSlashes((nonBlank(configured) ? configured : "https://ollama.com").trim())
  return sendJson(
    f,
    {
      provider: "Ollama Web Search",
      readName: "Ollama Web Search",
      url: `${base}/api/web_search`,
      method: "POST",
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      body: { query, max_results: max },
      carriesKey: true,
    },
    (v) => listAt(v, "results"),
  )
}

/** tools.rs:1899. */
function brave(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const key = requiredKey(config, "Brave")
  return sendJson(
    f,
    {
      provider: "Brave Search",
      readName: "Brave Search",
      url: `https://api.search.brave.com/res/v1/web/search?q=${urlEncode(query)}&count=${Math.min(max, 20)}`,
      method: "GET",
      headers: { Accept: "application/json", "X-Subscription-Token": key },
      carriesKey: true,
    },
    (v) => listAt(v, "web", "results"),
  )
}

/** tools.rs:1931 + 1954 parse_bocha_results. */
function bocha(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const key = requiredKey(config, "Bocha")
  return sendJson(
    f,
    {
      provider: "Bocha Search",
      readName: "Bocha Search",
      url: "https://api.bocha.cn/v1/web-search",
      method: "POST",
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      body: { query, freshness: "noLimit", summary: true, count: Math.min(Math.max(max, 1), 50) },
      carriesKey: true,
    },
    (v) =>
      (asArr(get(get(get(v, "data"), "webPages"), "value")) ?? []).map((item) => ({
        title: asStr(get(item, "name")) ?? "Untitled",
        url: asStr(get(item, "url")) ?? "",
        snippet: asStr(get(item, "summary")) ?? asStr(get(item, "snippet")) ?? "",
      })),
  )
}

const SERPAPI_KEYS = ["organic_results", "news_results", "images_results", "video_results", "videos_results", "shopping_results"]

/** tools.rs:1984. */
function serpapi(f: Fetcher, query: string, config: WebSearchConfig, max: number): Promise<Item[]> {
  const key = requiredKey(config, "SerpApi")
  const engine = config.serpApiEngine ?? "google"
  return sendJson(
    f,
    {
      provider: "SerpApi",
      readName: "SerpApi",
      url: `https://serpapi.com/search?engine=${urlEncode(engine)}&q=${urlEncode(query)}&api_key=${urlEncode(key)}&num=${max}`,
      method: "GET",
      headers: { Accept: "application/json" },
      carriesKey: true,
    },
    (v) => {
      for (const k of SERPAPI_KEYS) {
        const list = asArr(get(v, k))
        if (list) return list.map(normalize)
      }
      return []
    },
  )
}

type Provider = (f: Fetcher, q: string, c: WebSearchConfig, max: number) => Promise<Item[]>
const PROVIDERS: Record<string, Provider> = { firecrawl, searxng, tavily, ollama, brave, bocha, serpapi }

// ------------------------------------------------------------------ secrets

/** Every API key in the settings, as typed and as it appears in a URL. Keys under 4 characters are left alone. */
function secretsOf(config: WebSearchConfig): string[] {
  const raw = [config.apiKey, ...Object.values(config.providerConfigs ?? {}).map((o) => o.apiKey ?? "")]
  const out = new Set<string>()
  for (const r of raw) {
    for (const k of [r, r.trim()]) {
      if (k.length < 4) continue
      out.add(k)
      out.add(urlEncode(k))
      out.add(encodeURIComponent(k))
    }
  }
  return [...out].sort((a, b) => b.length - a.length)
}

function redact(message: string, secrets: string[]): string {
  let out = message
  for (const s of secrets) out = out.split(s).join("[hidden]")
  return out
}

// --------------------------------------------------------------------- main

/**
 * tools.rs:1281 run_web_search + external_search.rs:20 web_search.
 * Rejects with a plain string, like a Tauri command.
 */
export async function webSearch(
  query: string,
  config: WebSearchConfig,
  maxResults: number,
  fetchFn: FetchFn,
  options: WebSearchOptions = {},
): Promise<WebSearchResult[]> {
  const q = query.trim()
  if (!q) return []
  const cfg = resolved(config)
  const provider = cfg.provider.trim().toLowerCase()
  if (!provider || provider === "none") throw "Web search provider is not configured."
  const run = has(PROVIDERS, provider) ? PROVIDERS[provider] : undefined
  if (!run) throw `Web search provider '${provider}' is not supported by the Rust Agent yet`
  const max = resultLimit(provider, maxResults)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? WEB_SEARCH_TIMEOUT_MS)
  const fetcher = new Fetcher(fetchFn, controller.signal, options.maxBodyBytes ?? MAX_RESPONSE_BYTES)
  let raw: Item[]
  try {
    raw = await run(fetcher, q, cfg, max)
  } catch (e) {
    const message = typeof e === "string" ? e : e instanceof Error ? e.message : String(e)
    throw redact(message, secretsOf(config))
  } finally {
    clearTimeout(timer)
  }

  // tools.rs:2075 web_items_to_references: the limit applies before empty URLs are dropped.
  return raw
    .slice(0, max)
    .filter((item) => item.url.trim() !== "")
    .map((item) => ({
      title: item.title,
      url: item.url,
      snippet: item.snippet.trim() === "" ? "" : item.snippet,
      source: hostnameLabel(item.url) ?? "web",
    }))
}
