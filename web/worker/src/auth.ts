// Owner sign-in: one password (a Worker secret), one signed session cookie.
//
// Cookie value: v1.<expiry seconds>.<random nonce>.<HMAC-SHA256 signature>
// The HMAC key is derived from a random secret kept in the Durable Object AND
// the current password, so changing OWNER_PASSWORD signs out every browser.

export const SESSION_COOKIE = "__Host-wiki_session"
/** Marks a browser that has signed in before, so it has its own sign-in limit. Not a session. */
export const DEVICE_COOKIE = "__Host-wiki_device"
/** Chrome caps cookie lifetimes at 400 days. */
export const DEVICE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
export const MIN_PASSWORD_LENGTH = 12

const enc = new TextEncoder()

export function wiki(env: Env) {
  return env.WIKI.getByName("wiki")
}

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ""
  for (const b of u8) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4))
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad)
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

async function sha256(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", enc.encode(text))
}

export function passwordConfigured(env: Env): boolean {
  return typeof env.OWNER_PASSWORD === "string" && env.OWNER_PASSWORD.length >= MIN_PASSWORD_LENGTH
}

/** The owner's Google address, trimmed and lower case, or "" when not set. */
export function ownerEmail(env: Env): string {
  return typeof env.OWNER_EMAIL === "string" ? env.OWNER_EMAIL.trim().toLowerCase() : ""
}

/** Optional: the owner's Google account id ("sub"), trimmed, or "". */
export function googleSub(env: Env): string {
  return typeof env.OWNER_GOOGLE_SUB === "string" ? env.OWNER_GOOGLE_SUB.trim() : ""
}

/**
 * Google sign-in needs all three settings. Without OWNER_EMAIL it stays off:
 * otherwise anyone with a Google account could sign in.
 */
export function googleConfigured(env: Env): boolean {
  return googleProblems(env).length === 0
}

/**
 * What is wrong with the Google settings, by name only (never a value), for
 * the "not set up" page. Empty when Google sign-in is ready.
 */
export function googleProblems(env: Env): string[] {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")
  const problems: string[] = []
  const id = text(env.GOOGLE_CLIENT_ID)
  if (!id) problems.push("GOOGLE_CLIENT_ID is empty")
  else if (!/^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/.test(id)) {
    problems.push("GOOGLE_CLIENT_ID does not look like a Google client ID (it ends in .apps.googleusercontent.com)")
  }
  if (!text(env.GOOGLE_CLIENT_SECRET)) problems.push("GOOGLE_CLIENT_SECRET is empty")
  const email = ownerEmail(env)
  if (!email) problems.push("OWNER_EMAIL is empty")
  else if (!/^[\x21-\x3f\x41-\x7e]+@[\x21-\x3f\x41-\x7e]+\.[\x21-\x3f\x41-\x7e]+$/.test(email)) {
    problems.push("OWNER_EMAIL is not an email address")
  }
  return problems
}

/** At least one way to sign in is set up. */
export function signInConfigured(env: Env): boolean {
  return passwordConfigured(env) || googleConfigured(env)
}

/** Constant-time comparison of the typed password with the secret. */
export async function passwordMatches(env: Env, given: string): Promise<boolean> {
  if (!passwordConfigured(env)) return false
  const [a, b] = await Promise.all([sha256(given), sha256(env.OWNER_PASSWORD ?? "")])
  return crypto.subtle.timingSafeEqual(a, b)
}

// Per-isolate cache: the secret never changes, the password may.
let secretPromise: Promise<string> | null = null
const keyCache = new Map<string, Promise<CryptoKey>>()

async function sessionKey(env: Env): Promise<CryptoKey> {
  secretPromise ??= wiki(env).sessionSecret().catch((e: unknown) => {
    secretPromise = null
    throw e
  })
  const secret = await secretPromise
  // Changing the password or the owner's Google address signs every browser out.
  // Without Google the key is the same as before Google sign-in existed, so
  // the update does not sign anyone out.
  const google = googleConfigured(env) ? "\u0000" + ownerEmail(env) + "\u0000" + googleSub(env) : ""
  const cacheKey = secret + "\u0000" + (env.OWNER_PASSWORD ?? "") + google
  let key = keyCache.get(cacheKey)
  if (!key) {
    key = sha256(cacheKey).then((raw) => crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]))
    keyCache.clear()
    keyCache.set(cacheKey, key)
  }
  return key
}

// The device key depends on the secret only, so changing the password keeps
// the owner's browsers known (they still have to sign in again).
let deviceKeyPromise: Promise<CryptoKey> | null = null

async function deviceKey(env: Env): Promise<CryptoKey> {
  deviceKeyPromise ??= (async () => {
    secretPromise ??= wiki(env).sessionSecret()
    const raw = await sha256((await secretPromise) + "\u0000device")
    return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
  })().catch((e: unknown) => {
    deviceKeyPromise = null
    secretPromise = null
    throw e
  })
  return deviceKeyPromise
}

/** HMAC key for the short-lived Google sign-in cookie (google.ts). */
let flowKeyPromise: Promise<CryptoKey> | null = null
async function flowKey(env: Env): Promise<CryptoKey> {
  flowKeyPromise ??= (async () => {
    secretPromise ??= wiki(env).sessionSecret()
    const raw = await sha256((await secretPromise) + "\u0000google-flow")
    return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
  })().catch((e: unknown) => {
    flowKeyPromise = null
    secretPromise = null
    throw e
  })
  return flowKeyPromise
}

/** `<text>.<HMAC>`; text must not contain characters a cookie cannot hold. */
export async function signFlow(env: Env, text: string): Promise<string> {
  return `${text}.${b64url(await crypto.subtle.sign("HMAC", await flowKey(env), enc.encode(text)))}`
}

/** The text of a value made by signFlow, or null if it was changed. */
export async function verifyFlow(env: Env, value: string): Promise<string | null> {
  const i = value.lastIndexOf(".")
  if (i <= 0) return null
  const sig = fromB64url(value.slice(i + 1))
  if (!sig || sig.byteLength !== 32) return null
  const text = value.slice(0, i)
  return (await crypto.subtle.verify("HMAC", await flowKey(env), sig, enc.encode(text))) ? text : null
}

export { b64url, fromB64url }

/** A new device token: v1.<random id>.<HMAC>. */
export async function issueDevice(env: Env): Promise<string> {
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)))
  const sig = await crypto.subtle.sign("HMAC", await deviceKey(env), enc.encode(`v1.${id}`))
  return `v1.${id}.${b64url(sig)}`
}

/** The device id when the request carries a genuine device cookie, else null. */
export async function knownDevice(env: Env, request: Request): Promise<string | null> {
  const token = readCookie(request, DEVICE_COOKIE)
  if (!token) return null
  const parts = token.split(".")
  if (parts.length !== 3 || parts[0] !== "v1" || !/^[A-Za-z0-9_-]{22}$/.test(parts[1])) return null
  const sig = fromB64url(parts[2])
  if (!sig || sig.byteLength !== 32) return null
  return (await crypto.subtle.verify("HMAC", await deviceKey(env), sig, enc.encode(`v1.${parts[1]}`))) ? parts[1] : null
}

export function deviceCookie(token: string): string {
  return `${DEVICE_COOKIE}=${token}; Path=/; Max-Age=${DEVICE_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Strict`
}

export async function issueSession(env: Env, nowMs = Date.now()): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + SESSION_MAX_AGE_SECONDS
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)))
  const body = `v1.${exp}.${nonce}`
  const sig = await crypto.subtle.sign("HMAC", await sessionKey(env), enc.encode(body))
  return `${body}.${b64url(sig)}`
}

export async function verifySessionToken(env: Env, token: string, nowMs = Date.now()): Promise<boolean> {
  if (!signInConfigured(env)) return false
  const parts = token.split(".")
  if (parts.length !== 4 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[1])) return false
  if (Number(parts[1]) * 1000 <= nowMs) return false
  const sig = fromB64url(parts[3])
  if (!sig || sig.byteLength !== 32) return false
  return crypto.subtle.verify("HMAC", await sessionKey(env), sig, enc.encode(parts.slice(0, 3).join(".")))
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie")
  if (!header) return null
  for (const part of header.split(";")) {
    const i = part.indexOf("=")
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return null
}

export async function isSignedIn(env: Env, request: Request): Promise<boolean> {
  const token = readCookie(request, SESSION_COOKIE)
  return token !== null && (await verifySessionToken(env, token))
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Strict`
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`
}

/** CSRF guard for state-changing requests: the browser's Origin must be this site. */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin")
  const ok = origin !== null && origin === new URL(request.url).origin
  // Logged (no secrets in it) so an owner can see why a request was refused.
  if (!ok) console.warn("Refused cross-site request", { origin, expected: new URL(request.url).origin, path: new URL(request.url).pathname })
  return ok
}

/**
 * The network an address belongs to, for rate limits: an IPv4 address as it
 * is, an IPv6 address by its /64 (one home or server usually gets a whole /64,
 * so counting single IPv6 addresses would give an attacker endless keys).
 */
export function networkOf(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  if (v4) return v4[1]
  if (!ip.includes(":") || !/^[0-9a-f:.]+$/i.test(ip)) return ip
  const [head, tail = null, extra] = ip.split("::")
  if (extra !== undefined) return ip
  const left = head ? head.split(":") : []
  const right = tail ? tail.split(":") : []
  const width = (parts: string[]) => parts.reduce((n, p) => n + (p.includes(".") ? 2 : 1), 0)
  const missing = 8 - width(left) - width(right)
  if (tail === null ? missing !== 0 : missing < 1) return ip
  const groups = [...left, ...Array<string>(tail === null ? 0 : missing).fill("0"), ...right]
  const prefix = groups.slice(0, 4)
  if (prefix.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return ip
  return prefix.map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64"
}

/** Rate-limit key: a hash of the network, so raw addresses are never stored. */
export async function clientKey(request: Request): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown"
  return b64url(await sha256("wiki-end-login\u0000" + networkOf(ip))).slice(0, 22)
}

/** Only same-site paths like "/wiki?x=1"; anything else goes home. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/"
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(next)) return "/"
  return next
}
