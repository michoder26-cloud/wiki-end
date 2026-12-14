// Which MinerU cloud addresses the Worker relays for the browser (POST
// /api/relay). Shared by the browser shim (web/shim/http.ts), which sends only
// these through the relay, and the Worker (relay.ts), which refuses anything
// else. Pure code: no DOM, no Workers APIs, so both builds can import it.
//
// Ground truth for what is needed: src/lib/mineru.ts (cloud backend).
//   POST https://mineru.net/api/v4/extract/task               (submitUrlTask, testMineruConnection)
//   GET  https://mineru.net/api/v4/extract/task/<id>          (pollTask)
//   POST https://mineru.net/api/v4/file-urls/batch            (uploadFileForTask, step 1)
//   PUT  <presigned upload URL on mineru*.aliyuncs.com>       (uploadFileForTask, step 2, no headers)
//   GET  https://mineru.net/api/v4/extract-results/batch/<id> (pollBatchTask)
//   GET  <full_zip_url on cdn-mineru.openxlab.org.cn>         (downloadAndExtractMarkdown)
// The local MinerU backend runs on the owner's own computer, which Cloudflare
// cannot reach, so it is never relayed.

export const RELAY_PATH = "/api/relay"
/** Request header: encodeURIComponent(JSON.stringify({ url, method, headers })). */
export const RELAY_HEADER = "x-wiki-end-relay"
/** Response header set on the relay's own refusals (never on an upstream answer). */
export const RELAY_ERROR_HEADER = "x-wiki-end-relay-error"
/** Request headers the relay passes on (lower case). mineru.ts sends only the first two. */
export const RELAY_FORWARD_HEADERS: readonly string[] = ["authorization", "content-type", "accept"]

export interface RelayRule {
  /** Short name for messages. */
  name: string
  methods: readonly string[]
}

const API: RelayRule = { name: "MinerU API", methods: ["GET", "POST"] }
const UPLOAD: RelayRule = { name: "MinerU upload store", methods: ["PUT"] }
const RESULTS: RelayRule = { name: "MinerU results", methods: ["GET"] }

const UPLOAD_HOST = /^mineru[a-z0-9.-]*\.aliyuncs\.com$/

/**
 * The rule an address falls under, or null. Checked on the parsed URL:
 * https only, the default port only, no user name or password, and exact
 * host names (the parser has already lowercased them; a trailing dot is a
 * different name and is refused).
 */
export function matchRelayRule(input: string | URL): RelayRule | null {
  let url: URL
  try {
    url = new URL(String(input))
  } catch {
    return null
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return null
  const host = url.hostname
  if (host === "mineru.net") return url.pathname.startsWith("/api/v4/") ? API : null
  if (UPLOAD_HOST.test(host)) return UPLOAD
  if (host === "cdn-mineru.openxlab.org.cn") return RESULTS
  return null
}

/** True when the relay may send `method` to `url`. */
export function relayAllowed(url: string | URL, method: string): boolean {
  const rule = matchRelayRule(url)
  return rule !== null && rule.methods.includes(method.toUpperCase())
}
