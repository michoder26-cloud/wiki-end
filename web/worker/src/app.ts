// Everything that is not /mcp: owner sign-in, the data API the browser app
// calls, the OAuth consent page, then the static app itself.
import {
  clearedSessionCookie,
  clientKey,
  deviceCookie,
  isSameOrigin,
  issueDevice,
  knownDevice,
  isSignedIn,
  issueSession,
  googleConfigured,
  googleProblems,
  passwordConfigured,
  passwordMatches,
  signInConfigured,
  safeNext,
  sessionCookie,
  wiki,
} from "./auth"
import { DEVICE_KEY_PREFIX } from "./guard"
import { handleAuthorize } from "./oauth-ui"
import { htmlResponse, loginPage, messagePage } from "./pages"
import { declaredTooLarge, jsonResponse, MAX_INVOKE_BYTES, readBody } from "./body"
import { MAX_FILE_BYTES } from "./vfs"
import { relayError, relayUpstream } from "./relay"
import { RELAY_PATH } from "./relay-rules"
import { finishGoogle, GOOGLE_CALLBACK_PATH, GOOGLE_START_PATH, startGoogle } from "./google"
import { SKILL_UPLOAD_PATH, skillUpload } from "./skill-upload"

const MAX_FORM_BYTES = 16 * 1024

const json = jsonResponse
const fail = (status: number, error: string, extra?: HeadersInit) => json({ ok: false, error }, status, extra)

const ways = (env: Env) => ({ password: passwordConfigured(env), google: googleConfigured(env), googleProblems: googleProblems(env) })

async function login(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (request.method === "GET") {
    if (signInConfigured(env) && (await isSignedIn(env, request))) {
      return new Response(null, { status: 303, headers: { Location: safeNext(url.searchParams.get("next")) } })
    }
    return htmlResponse(loginPage({ next: safeNext(url.searchParams.get("next")), ...ways(env) }), {
      status: signInConfigured(env) ? 200 : 503,
    })
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } })
  if (!isSameOrigin(request)) return htmlResponse(messagePage("Request refused", "Sign in from this site's own page."), { status: 403 })
  if (!passwordConfigured(env)) {
    return htmlResponse(loginPage({ next: "/", ...ways(env), error: googleConfigured(env) ? "This wiki signs in with Google." : undefined }), {
      status: googleConfigured(env) ? 400 : 503,
    })
  }

  const raw = await readBody(request, MAX_FORM_BYTES)
  if (!raw) return htmlResponse(messagePage("Request refused", "The form was too large."), { status: 413 })
  const form = new URLSearchParams(new TextDecoder().decode(raw))
  const next = safeNext(form.get("next"))
  const stub = wiki(env)
  const device = await knownDevice(env, request)
  const key = device ? DEVICE_KEY_PREFIX + device : await clientKey(request)

  const gate = await stub.loginAllowed(key)
  if (!gate.allowed) {
    const minutes = Math.ceil(gate.retryAfterSeconds / 60)
    return htmlResponse(loginPage({ next, ...ways(env), error: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` }), {
      status: 429,
      headers: new Headers({ "Retry-After": String(gate.retryAfterSeconds) }),
    })
  }
  if (!(await passwordMatches(env, form.get("password") ?? ""))) {
    await stub.loginFailed(key)
    return htmlResponse(loginPage({ next, ...ways(env), error: "Wrong password." }), { status: 401 })
  }
  await stub.loginSucceeded(key)
  const headers = new Headers({ Location: next, "Cache-Control": "no-store" })
  headers.append("Set-Cookie", sessionCookie(await issueSession(env)))
  if (!device) headers.append("Set-Cookie", deviceCookie(await issueDevice(env)))
  return new Response(null, { status: 303, headers })
}

function logout(request: Request): Response {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } })
  if (!isSameOrigin(request)) return htmlResponse(messagePage("Request refused", "Sign out from this site's own page."), { status: 403 })
  return new Response(null, { status: 303, headers: { Location: "/login", "Set-Cookie": clearedSessionCookie(), "Cache-Control": "no-store" } })
}

async function invoke(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return fail(405, "Use POST", { Allow: "POST" })
  if (!(await isSignedIn(env, request))) return fail(401, "Not signed in")
  if (!isSameOrigin(request)) return fail(403, "Cross-site request refused")
  if (declaredTooLarge(request, MAX_INVOKE_BYTES)) return fail(413, "Request too large")
  // The body goes to the Durable Object as a stream: it parses the JSON and
  // writes the answer there, where the CPU limit is 30 s, not the Worker's 10 ms.
  return wiki(env).fetch(
    new Request("https://wiki-end.internal/invoke", { method: "POST", body: request.body, headers: { "Content-Type": "application/json" } }),
  )
}

/** Types a browser may show inline; everything else downloads. */
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/tiff", "image/svg+xml", "application/pdf"])
const isMedia = (mime: string) => mime.startsWith("video/") || mime.startsWith("audio/")
const isHtml = (mime: string) => mime.startsWith("text/html")

// A file never runs code on this origin, even when opened directly.
const FILE_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox"
// HTML (the app's preview iframe) may run its own scripts, but `sandbox`
// without allow-same-origin gives it an opaque origin: no cookies, no API, no
// access to the app page. It may be framed only by this site.
const HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts"

/** A single "bytes=a-b", "bytes=a-" or "bytes=-n" range, or "bad", or null for no range. */
function parseRange(header: string | null, size: number): { start: number; end: number } | "bad" | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === "" && m[2] === "")) return null
  if (m[1] === "") {
    const n = Number(m[2])
    if (n === 0) return "bad"
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1)
  if (start >= size || end < start) return "bad"
  return { start, end }
}

async function file(request: Request, env: Env): Promise<Response> {
  if (!(await isSignedIn(env, request))) return fail(401, "Not signed in")
  const path = new URL(request.url).searchParams.get("path") ?? ""
  if (request.method === "GET" || request.method === "HEAD") {
    const r = await wiki(env).readRaw(path)
    if (!r.ok) return fail(r.status, r.error)
    const headers = new Headers({
      "Content-Type": r.mime,
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": isHtml(r.mime) ? HTML_CSP : FILE_CSP,
      "Accept-Ranges": "bytes",
    })
    if (!INLINE_TYPES.has(r.mime) && !isMedia(r.mime) && !isHtml(r.mime)) headers.set("Content-Disposition", "attachment")
    const size = r.bytes.byteLength
    const range = parseRange(request.headers.get("Range"), size)
    if (range === "bad") {
      headers.set("Content-Range", `bytes */${size}`)
      return new Response(null, { status: 416, headers })
    }
    if (range) {
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`)
      headers.set("Content-Length", String(range.end - range.start + 1))
      return new Response(request.method === "HEAD" ? null : r.bytes.subarray(range.start, range.end + 1), { status: 206, headers })
    }
    return new Response(request.method === "HEAD" ? null : r.bytes, { headers })
  }
  if (request.method === "PUT") {
    if (!isSameOrigin(request)) return fail(403, "Cross-site request refused")
    const raw = await readBody(request, MAX_FILE_BYTES)
    if (!raw) return fail(413, `Files can be at most ${MAX_FILE_BYTES / 1024 / 1024} MB`)
    const r = await wiki(env).writeRaw(path, raw)
    return r.ok ? json(r) : fail(400, r.error)
  }
  return fail(405, "Use GET or PUT", { Allow: "GET, HEAD, PUT" })
}

/**
 * MinerU cloud calls for the browser (relay.ts). The same checks as
 * /api/invoke: the signed-in owner only, from this site only. Refusals carry
 * the relay error header so the browser shim can tell them from MinerU's answers.
 */
async function relay(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return relayError(405, "Use POST", { Allow: "POST" })
  if (!(await isSignedIn(env, request))) return relayError(401, "Not signed in")
  if (!isSameOrigin(request)) return relayError(403, "Cross-site request refused")
  return relayUpstream(request)
}

export const app: ExportedHandler<Env> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    switch (pathname) {
      case "/login":
        return login(request, env)
      case "/logout":
        return logout(request)
      case GOOGLE_START_PATH:
        return startGoogle(request, env)
      case GOOGLE_CALLBACK_PATH:
        return finishGoogle(request, env)
      case "/authorize":
        return handleAuthorize(request, env)
      case "/api/session":
        return json({ authenticated: signInConfigured(env) && (await isSignedIn(env, request)) })
      case "/api/invoke":
        return invoke(request, env)
      case "/api/file":
        return file(request, env)
      case SKILL_UPLOAD_PATH:
        return skillUpload(request, env)
      case RELAY_PATH:
        return relay(request, env)
    }
    if (pathname.startsWith("/api/")) return fail(404, "Not found")
    return env.ASSETS.fetch(request)
  },
}
