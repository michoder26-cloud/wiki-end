// "Sign in with Google" for the owner: OpenID Connect authorization code flow
// with PKCE (S256), state and nonce. Only the Google account in OWNER_EMAIL,
// with an address Google has verified, gets a session.
//
//   GET /login/google           -> Google, with a signed, HttpOnly flow cookie
//   GET /login/google/callback  -> check state, swap the code, check the ID token
//
// The ID token comes straight from Google's token endpoint over TLS, in
// exchange for our client secret, so its signature need not be checked
// (OpenID Connect Core 3.1.3.7, item 6); every claim we rely on is checked.
import {
  b64url,
  clientKey,
  deviceCookie,
  fromB64url,
  googleConfigured,
  googleSub,
  issueDevice,
  issueSession,
  knownDevice,
  ownerEmail,
  readCookie,
  safeNext,
  sessionCookie,
  signFlow,
  verifyFlow,
  wiki,
} from "./auth"
import { DEVICE_KEY_PREFIX } from "./guard"
import { escapeHtml, htmlResponse, messagePage } from "./pages"

export const GOOGLE_START_PATH = "/login/google"
export const GOOGLE_CALLBACK_PATH = "/login/google/callback"
export const GOOGLE_COOKIE = "__Host-wiki_google"
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"])
const FLOW_SECONDS = 600
const TOKEN_TIMEOUT_MS = 10_000
/** Clock difference allowed between Google and Cloudflare. */
const SKEW_SECONDS = 300
/** Longer return addresses are dropped, so the flow cookie stays far below 4 KB. */
const MAX_NEXT_LENGTH = 1024
const asciiEmail = /^[\x21-\x7e]+$/

const enc = new TextEncoder()
const random = (bytes: number) => b64url(crypto.getRandomValues(new Uint8Array(bytes)))
const callbackUrl = (request: Request) => new URL(request.url).origin + GOOGLE_CALLBACK_PATH

function flowCookie(value: string, maxAge = FLOW_SECONDS): string {
  // Lax, not Strict: Google sends the browser back with a cross-site navigation.
  return `${GOOGLE_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`
}

function page(status: number, title: string, text: string, clearFlow = true): Response {
  const headers = new Headers()
  if (clearFlow) headers.append("Set-Cookie", flowCookie("", 0))
  return htmlResponse(messagePage(title, text), { status, headers })
}

const notSetUp = () =>
  htmlResponse(messagePage("Not found", "Google sign-in is not set up for this wiki."), { status: 404 })

export async function startGoogle(request: Request, env: Env): Promise<Response> {
  if (!googleConfigured(env)) return notSetUp()
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } })
  const asked = safeNext(new URL(request.url).searchParams.get("next"))
  const next = asked.length > MAX_NEXT_LENGTH ? "/" : asked
  const state = random(16)
  const nonce = random(16)
  const verifier = random(32)
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)))
  const expires = Math.floor(Date.now() / 1000) + FLOW_SECONDS
  // Only cookie-safe characters: base64url parts joined with "."
  const value = await signFlow(env, ["g1", state, nonce, verifier, String(expires), b64url(enc.encode(next))].join("."))

  const target = new URL(AUTH_URL)
  target.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!.trim(),
    redirect_uri: callbackUrl(request),
    response_type: "code",
    scope: "openid email",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    login_hint: ownerEmail(env),
    prompt: "select_account",
  }).toString()
  return new Response(null, {
    status: 302,
    headers: { Location: target.toString(), "Set-Cookie": flowCookie(value), "Cache-Control": "no-store" },
  })
}

interface Flow {
  state: string
  nonce: string
  verifier: string
  next: string
}

async function readFlow(env: Env, request: Request): Promise<Flow | null> {
  const raw = readCookie(request, GOOGLE_COOKIE)
  if (!raw) return null
  const text = await verifyFlow(env, raw)
  if (!text) return null
  const parts = text.split(".")
  if (parts.length !== 6 || parts[0] !== "g1" || !/^\d{1,12}$/.test(parts[4])) return null
  if (Number(parts[4]) < Math.floor(Date.now() / 1000)) return null
  const nextBytes = fromB64url(parts[5])
  if (!nextBytes) return null
  return { state: parts[1], nonce: parts[2], verifier: parts[3], next: safeNext(new TextDecoder().decode(nextBytes)) }
}

async function sameText(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))])
  return crypto.subtle.timingSafeEqual(x, y)
}

/** Google's error code, reduced to safe characters (its description may echo what we sent). */
const errorCode = (v: unknown) => (typeof v === "string" ? v.replace(/[^a-z0-9_.-]/gi, "").slice(0, 60) : "")

type Claims = Record<string, unknown>

function decodeIdToken(token: unknown): Claims | null {
  if (typeof token !== "string") return null
  const parts = token.split(".")
  if (parts.length !== 3) return null
  const bytes = fromB64url(parts[1])
  if (!bytes) return null
  try {
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return typeof claims === "object" && claims !== null && !Array.isArray(claims) ? (claims as Claims) : null
  } catch {
    return null
  }
}

/** Why the ID token is not good enough, or null when it is. */
function claimProblem(claims: Claims, env: Env, nonce: string): string | null {
  const now = Math.floor(Date.now() / 1000)
  const clientId = env.GOOGLE_CLIENT_ID!.trim()
  if (typeof claims.iss !== "string" || !ISSUERS.has(claims.iss)) return "it was not issued by Google"
  const aud = claims.aud
  const audOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId) && claims.azp === clientId)
  if (!audOk) return "it was made for another app"
  if (claims.azp !== undefined && claims.azp !== clientId) return "it was handed to another app"
  if (typeof claims.exp !== "number" || claims.exp + SKEW_SECONDS < now) return "it has expired"
  if (typeof claims.iat === "number" && claims.iat - SKEW_SECONDS > now) return "its time is in the future"
  if (claims.nonce !== nonce) return "it does not belong to this sign-in"
  return null
}

export async function finishGoogle(request: Request, env: Env): Promise<Response> {
  if (!googleConfigured(env)) return notSetUp()
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } })
  const url = new URL(request.url)
  const flow = await readFlow(env, request)
  const state = url.searchParams.get("state")
  if (!flow || !state || !(await sameText(state, flow.state))) {
    return page(400, "Sign-in not started here", "This sign-in did not start on this page, or it took longer than 10 minutes. Go back to the sign-in page and try again.")
  }
  const googleError = errorCode(url.searchParams.get("error"))
  if (googleError) {
    return page(400, "Sign-in cancelled", `Google sign-in was cancelled or refused (${googleError}). Go back to the sign-in page to try again.`)
  }
  const code = url.searchParams.get("code")
  if (!code) return page(400, "Sign-in not finished", "Google did not send a sign-in code. Go back to the sign-in page and try again.")

  // No password guessing happens here (Google checks who it is), so Google
  // refusals do not count toward the password lockout: otherwise strangers
  // with throwaway Google accounts could lock the owner out.
  const stub = wiki(env)
  const device = await knownDevice(env, request)

  let answer: Record<string, unknown>
  try {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: env.GOOGLE_CLIENT_ID!.trim(),
        client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
        redirect_uri: callbackUrl(request),
        code_verifier: flow.verifier,
      }).toString(),
      // Never follow a redirect: it would re-send the client secret somewhere
      // else. ("error" needs a compatibility flag in Workers; "manual" hands
      // the 3xx back and it is refused below.)
      redirect: "manual",
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    })
    if (res.status >= 300 && res.status < 400) {
      return page(502, "Google refused the sign-in", "Google's sign-in server answered with a redirect, which this wiki does not follow. Try again later.")
    }
    answer = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      const why = errorCode(answer.error) || `HTTP ${res.status}`
      return page(502, "Google refused the sign-in", `Google did not accept this wiki's sign-in settings (${why}). Check GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and the redirect address in Google Cloud.`)
    }
  } catch {
    return page(502, "Google did not answer", "This wiki could not reach Google. Try again in a moment.")
  }

  const claims = decodeIdToken(answer.id_token)
  if (!claims) return page(502, "Google sent an unexpected answer", "Google's answer had no sign-in token. Try again.")
  const problem = claimProblem(claims, env, flow.nonce)
  if (problem) {
    return page(403, "Sign-in refused", `Google's sign-in could not be used: ${problem}. Try again from the sign-in page.`)
  }
  // Plain ASCII only: toLowerCase() would turn look-alikes such as the
  // Kelvin sign into "k" and let another address match.
  const rawEmail = typeof claims.email === "string" ? claims.email.trim() : ""
  const email = asciiEmail.test(rawEmail) ? rawEmail.toLowerCase() : ""
  const verified = claims.email_verified === true || claims.email_verified === "true"
  const sub = typeof claims.sub === "string" ? claims.sub : ""
  const ownerSub = googleSub(env)
  const isOwner =
    email !== "" && (await sameText(email, ownerEmail(env))) && (!ownerSub || (await sameText(sub, ownerSub)))
  if (!email || !verified || !isOwner) {
    const who = email ? `The Google account ${email}` : "This Google account"
    return page(403, "Not the owner", `${who} is not the owner of this wiki${email && !verified ? ", or Google has not verified its address" : ""}. Sign in with the owner's Google account.`)
  }

  // A good sign-in clears earlier failed password tries for this browser.
  await stub.loginSucceeded(device ? DEVICE_KEY_PREFIX + device : await clientKey(request))
  const headers = new Headers()
  headers.append("Set-Cookie", sessionCookie(await issueSession(env)))
  if (!device) headers.append("Set-Cookie", deviceCookie(await issueDevice(env)))
  headers.append("Set-Cookie", flowCookie("", 0))
  // Not a 303: the browser would treat the redirect as part of Google's
  // cross-site navigation and leave out the new SameSite=Strict session
  // cookie (pages such as /authorize would then ask to sign in again).
  // A refresh from this page is a same-site navigation.
  const next = escapeHtml(flow.next)
  return htmlResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${next}"><title>Signed in</title></head><body><p>Signed in. <a href="${next}">Continue</a></p></body></html>`,
    { status: 200, headers },
  )
}
