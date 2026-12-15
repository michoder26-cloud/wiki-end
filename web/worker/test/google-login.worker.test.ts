// "Sign in with Google" for the owner (OpenID Connect, authorization code
// flow with PKCE, state and nonce). Google's token endpoint is a stub: no test
// touches the network.
import { env } from "cloudflare:workers"
import { afterEach, describe, expect, it, vi } from "vitest"
import { app } from "../src/app"

const ORIGIN = "https://wiki.test"
const CLIENT_ID = "1234-test.apps.googleusercontent.com"
const CLIENT_SECRET = "GOCSPX-test-secret-value"
const OWNER = "owner@example.com"
const GOOGLE = { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, OWNER_EMAIL: OWNER }
let ipCounter = 0

type TestEnv = Env & Record<string, unknown>
const withGoogle = (extra: Record<string, unknown> = {}) => ({ ...env, ...GOOGLE, ...extra }) as TestEnv
const googleOnly = () => withGoogle({ OWNER_PASSWORD: "" })

function call(e: TestEnv, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", `192.0.2.${(++ipCounter % 250) + 1}`)
  return app.fetch!(new Request(ORIGIN + path, { ...init, headers, redirect: "manual" }) as never, e, {} as never) as Promise<Response>
}

const b64urlBytes = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const b64url = (s: string) => b64urlBytes(new TextEncoder().encode(s))
function idToken(claims: Record<string, unknown>): string {
  return `${b64url(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64url(JSON.stringify(claims))}.c2ln`
}

/** Starts the flow; returns the state cookie and Google's query parameters. */
async function start(e: TestEnv, next = "/") {
  const res = await call(e, `/login/google?next=${encodeURIComponent(next)}`)
  expect(res.status).toBe(302)
  const location = new URL(res.headers.get("Location")!)
  const cookie = res.headers.get("Set-Cookie")!
  return { res, location, params: location.searchParams, cookie, cookiePair: cookie.split(";")[0] }
}

type TokenCall = { url: string; body: URLSearchParams; redirect?: string }
function fakeGoogle(answer: (body: URLSearchParams) => Response): TokenCall[] {
  const calls: TokenCall[] = []
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url !== "https://oauth2.googleapis.com/token") throw new Error(`unexpected network call to ${url}`)
    // Build the request as the runtime would, so options it does not support
    // (such as redirect: "error") fail here as they would in production.
    new Request(url, init)
    const body = new URLSearchParams(String(init?.body ?? ""))
    calls.push({ url, body, redirect: init?.redirect })
    return answer(body)
  })
  return calls
}
const tokenAnswer = (claims: Record<string, unknown>) =>
  new Response(JSON.stringify({ access_token: "ya29.x", id_token: idToken(claims), token_type: "Bearer", expires_in: 3599 }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
const now = () => Math.floor(Date.now() / 1000)
const goodClaims = (nonce: string, extra: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: CLIENT_ID,
  sub: "1100000000000",
  email: OWNER,
  email_verified: true,
  nonce,
  iat: now(),
  exp: now() + 3600,
  ...extra,
})

async function finish(e: TestEnv, claims: (nonce: string) => Record<string, unknown>, next = "/", ip?: string) {
  const s = await start(e, next)
  const calls = fakeGoogle(() => tokenAnswer(claims(s.params.get("nonce")!)))
  const headers: Record<string, string> = { Cookie: s.cookiePair }
  if (ip) headers["CF-Connecting-IP"] = ip
  const res = await call(e, `/login/google/callback?state=${s.params.get("state")}&code=4%2Fcode-from-google`, { headers })
  vi.restoreAllMocks()
  return { s, calls, res, html: await res.text() }
}
const sessionCookieOf = (res: Response) =>
  (res.headers.getSetCookie?.() ?? [res.headers.get("Set-Cookie") ?? ""]).find((c) => c.startsWith("__Host-wiki_session=") && !c.includes("Max-Age=0"))

afterEach(() => vi.restoreAllMocks())

describe("login page with Google", () => {
  it("shows the Google button and the password form when both are set up", async () => {
    const res = await call(withGoogle(), "/login?next=%2Fwiki")
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('href="/login/google?next=%2Fwiki"')
    expect(html).toContain('type="password"')
  })

  it("shows only the Google button when no password is set, and the app counts as set up", async () => {
    const res = await call(googleOnly(), "/login")
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain("/login/google")
    expect(html).not.toContain('type="password"')
  })

  it("explains both ways to set up when neither is set", async () => {
    const res = await call(withGoogle({ OWNER_PASSWORD: "", GOOGLE_CLIENT_ID: "" }), "/login")
    expect(res.status).toBe(503)
    const html = await res.text()
    expect(html).toContain("OWNER_PASSWORD")
    expect(html).toContain("GOOGLE_CLIENT_ID")
  })

  it("says which Google setting is missing or wrong, never its value", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ GOOGLE_CLIENT_ID: "" }, "GOOGLE_CLIENT_ID is empty"],
      [{ GOOGLE_CLIENT_SECRET: "" }, "GOOGLE_CLIENT_SECRET is empty"],
      [{ OWNER_EMAIL: "" }, "OWNER_EMAIL is empty"],
      [{ OWNER_EMAIL: "not an email" }, "OWNER_EMAIL is not an email address"],
      [{ GOOGLE_CLIENT_ID: "GOCSPX-pasted-the-secret-here" }, "GOOGLE_CLIENT_ID does not look like a Google client ID"],
    ]
    for (const [extra, message] of cases) {
      const res = await call(withGoogle({ OWNER_PASSWORD: "", ...extra }), "/login")
      expect(res.status).toBe(503)
      const html = await res.text()
      expect(html).toContain(message)
      expect(html).not.toContain(CLIENT_SECRET)
      expect(html).not.toContain(OWNER)
      expect(html).not.toContain("GOCSPX-pasted")
    }
  })

  it("does not offer Google when OWNER_EMAIL is missing (anyone with a Google account could sign in)", async () => {
    const e = withGoogle({ OWNER_EMAIL: "" })
    expect(await (await call(e, "/login")).text()).not.toContain("/login/google")
    expect((await call(e, "/login/google")).status).toBe(404)
  })
})

describe("GET /login/google", () => {
  it("sends the browser to Google with PKCE, state, nonce and the owner as hint", async () => {
    const { location, params, cookie } = await start(withGoogle(), "/authorize?client_id=c&x=1")
    expect(location.origin + location.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth")
    expect(params.get("client_id")).toBe(CLIENT_ID)
    expect(params.get("redirect_uri")).toBe(`${ORIGIN}/login/google/callback`)
    expect(params.get("response_type")).toBe("code")
    expect(params.get("scope")).toBe("openid email")
    expect(params.get("code_challenge_method")).toBe("S256")
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(params.get("state")).toMatch(/^[A-Za-z0-9_-]{22,}$/)
    expect(params.get("nonce")).toMatch(/^[A-Za-z0-9_-]{22,}$/)
    expect(params.get("login_hint")).toBe(OWNER)
    expect(params.has("client_secret")).toBe(false)
    // Lax, not Strict: Google sends the browser back with a cross-site navigation.
    expect(cookie).toMatch(/^__Host-wiki_google=/)
    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("Secure")
    expect(cookie).toContain("SameSite=Lax")
    expect(cookie).toContain("Path=/")
    expect(cookie).toMatch(/Max-Age=600/)
    expect(cookie).not.toContain(params.get("code_challenge")!)
  })
})

describe("GET /login/google/callback", () => {
  it("signs the owner in, without a redirect the Strict session cookie would miss", async () => {
    const { calls, res, html, s } = await finish(withGoogle(), (n) => goodClaims(n), "/authorize?client_id=c&x=1")
    expect(res.status).toBe(200)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    // A same-site navigation from our own page, so the browser sends the new cookie.
    expect(html).toContain('http-equiv="refresh"')
    expect(html).toContain("/authorize?client_id=c&#38;x=1")
    const session = sessionCookieOf(res)
    expect(session).toBeTruthy()
    const cleared = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("__Host-wiki_google="))
    expect(cleared).toContain("Max-Age=0")
    // What went to Google's token endpoint
    expect(calls).toHaveLength(1)
    const body = calls[0].body
    expect(body.get("grant_type")).toBe("authorization_code")
    expect(body.get("code")).toBe("4/code-from-google")
    expect(body.get("client_id")).toBe(CLIENT_ID)
    expect(body.get("client_secret")).toBe(CLIENT_SECRET)
    expect(body.get("redirect_uri")).toBe(`${ORIGIN}/login/google/callback`)
    const verifier = body.get("code_verifier")!
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
    expect(b64urlBytes(digest)).toBe(s.params.get("code_challenge"))
    // The session works for the data API
    const check = await call(withGoogle(), "/api/session", { headers: { Cookie: session!.split(";")[0] } })
    expect(await check.json()).toEqual({ authenticated: true })
  })

  it("works with Google only (no password) and matches the email without regard to case", async () => {
    const e = googleOnly()
    const { res } = await finish({ ...e, OWNER_EMAIL: " Owner@Example.COM " } as TestEnv, (n) => goodClaims(n))
    expect(res.status).toBe(200)
    const session = sessionCookieOf(res)!
    const check = await call({ ...e, OWNER_EMAIL: " Owner@Example.COM " } as TestEnv, "/api/session", { headers: { Cookie: session.split(";")[0] } })
    expect(await check.json()).toEqual({ authenticated: true })
  })

  const refused: Array<[string, (n: string) => Record<string, unknown>]> = [
    ["another Google account", (n) => goodClaims(n, { email: "stranger@example.com" })],
    ["an email Google has not verified", (n) => goodClaims(n, { email_verified: false })],
    ["a token for another app", (n) => goodClaims(n, { aud: "other.apps.googleusercontent.com" })],
    ["a token from another issuer", (n) => goodClaims(n, { iss: "https://evil.example" })],
    ["an expired token", (n) => goodClaims(n, { exp: now() - 600 })],
    ["a replayed token (wrong nonce)", () => goodClaims("someone-elses-nonce")],
    ["a token with no email", (n) => goodClaims(n, { email: undefined })],
    ["an email Google marks unverified as text", (n) => goodClaims(n, { email_verified: "false" })],
    ["a token handed to another app (azp)", (n) => goodClaims(n, { azp: "other.apps.googleusercontent.com" })],
    ["an audience list without azp", (n) => goodClaims(n, { aud: [CLIENT_ID, "other"] })],
  ]
  for (const [what, claims] of refused) {
    it(`refuses ${what} and sets no session`, async () => {
      const { res, html } = await finish(withGoogle(), claims)
      expect(res.status).toBe(403)
      expect(sessionCookieOf(res)).toBeUndefined()
      expect(html).not.toContain(CLIENT_SECRET)
    })
  }

  it("refuses a stranger's Google account with a plain message", async () => {
    const { html } = await finish(withGoogle(), (n) => goodClaims(n, { email: "stranger@example.com" }))
    expect(html).toContain("not the owner")
  })

  it("refuses a wrong, missing or tampered state without calling Google", async () => {
    const e = withGoogle()
    const s = await start(e)
    const calls = fakeGoogle(() => tokenAnswer(goodClaims(s.params.get("nonce")!)))
    const tampered = s.cookiePair.slice(0, -2) + (s.cookiePair.endsWith("AA") ? "BB" : "AA")
    const attempts: Array<[string, string | null]> = [
      [`state=wrong-state-value-xxxxxxx&code=c`, s.cookiePair],
      [`state=${s.params.get("state")}&code=c`, null],
      [`state=${s.params.get("state")}&code=c`, tampered],
      [`code=c`, s.cookiePair],
      [`state=${s.params.get("state")}`, s.cookiePair],
    ]
    for (const [query, cookie] of attempts) {
      const res = await call(e, `/login/google/callback?${query}`, cookie ? { headers: { Cookie: cookie } } : {})
      expect(res.status).toBe(400)
      expect(sessionCookieOf(res)).toBeUndefined()
    }
    expect(calls).toHaveLength(0)
  })

  it("shows Google's own refusal (the owner pressed Cancel) without calling Google", async () => {
    const e = withGoogle()
    const s = await start(e)
    const calls = fakeGoogle(() => new Response("{}"))
    const res = await call(e, `/login/google/callback?state=${s.params.get("state")}&error=access_denied`, { headers: { Cookie: s.cookiePair } })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("cancelled")
    expect(calls).toHaveLength(0)
  })

  it("reports a failed code exchange without the client secret in the page", async () => {
    const e = withGoogle()
    const s = await start(e)
    fakeGoogle(() => new Response(JSON.stringify({ error: "invalid_client", error_description: `bad ${CLIENT_SECRET}` }), { status: 401 }))
    const res = await call(e, `/login/google/callback?state=${s.params.get("state")}&code=c`, { headers: { Cookie: s.cookiePair } })
    expect(res.status).toBe(502)
    const html = await res.text()
    expect(html).toContain("invalid_client")
    expect(html).not.toContain(CLIENT_SECRET)
  })

  it("asks Google's token endpoint without following redirects (the secret is never re-sent)", async () => {
    const { calls } = await finish(withGoogle(), (n) => goodClaims(n))
    expect(calls[0].redirect).toBe("manual")
  })

  it("treats a redirect from the token endpoint as a failure and sets no session", async () => {
    const e = withGoogle()
    const s = await start(e)
    const calls = fakeGoogle(() => new Response(null, { status: 307, headers: { Location: "https://evil.example/token" } }))
    const res = await call(e, `/login/google/callback?state=${s.params.get("state")}&code=c`, { headers: { Cookie: s.cookiePair } })
    expect(res.status).toBe(502)
    expect(sessionCookieOf(res)).toBeUndefined()
    expect(calls).toHaveLength(1)
  })

  it("does not let look-alike letters match the owner (Kelvin sign K)", async () => {
    const e = withGoogle({ OWNER_EMAIL: "kim@example.com" })
    const { res } = await finish(e, (n) => goodClaims(n, { email: "\u212Aim@example.com" }))
    expect(res.status).toBe(403)
    expect(sessionCookieOf(res)).toBeUndefined()
  })

  it("checks the Google account id when OWNER_GOOGLE_SUB is set", async () => {
    const e = withGoogle({ OWNER_GOOGLE_SUB: "1100000000000" })
    expect((await finish(e, (n) => goodClaims(n))).res.status).toBe(200)
    const other = await finish(e, (n) => goodClaims(n, { sub: "2200000000000" }))
    expect(other.res.status).toBe(403)
    expect(sessionCookieOf(other.res)).toBeUndefined()
  })

  it("strangers' Google accounts do not lock the owner out of the password", async () => {
    const e = withGoogle()
    const ip = "198.51.100.77"
    for (let i = 0; i < 12; i++) {
      const { res } = await finish(e, (n) => goodClaims(n, { email: `stranger${i}@example.com` }), "/", ip)
      expect(res.status).toBe(403)
    }
    const res = await call(e, "/login", {
      method: "POST",
      body: new URLSearchParams({ password: "correct horse battery staple" }),
      headers: { Origin: ORIGIN, "CF-Connecting-IP": ip },
    })
    expect(res.status).toBe(303)
  })

  it("a very long next address is dropped so the flow cookie still fits", async () => {
    const { cookie } = await start(withGoogle(), "/" + "a".repeat(3000))
    expect(cookie.length).toBeLessThan(1000)
    const { html, res } = await finish(withGoogle(), (n) => goodClaims(n), "/" + "a".repeat(3000))
    expect(res.status).toBe(200)
    expect(html).toContain('content="0;url=/"')
  })

  it("password sign-in is refused (400) when only Google is set up", async () => {
    const res = await call(googleOnly(), "/login", {
      method: "POST",
      body: new URLSearchParams({ password: "anything at all here" }),
      headers: { Origin: ORIGIN },
    })
    expect(res.status).toBe(400)
    expect(sessionCookieOf(res)).toBeUndefined()
  })

  it("a session from Google stops working when OWNER_EMAIL changes", async () => {
    const { res } = await finish(withGoogle(), (n) => goodClaims(n))
    const cookie = sessionCookieOf(res)!.split(";")[0]
    const check = await call(withGoogle({ OWNER_EMAIL: "new-owner@example.com" }), "/api/session", { headers: { Cookie: cookie } })
    expect(await check.json()).toEqual({ authenticated: false })
  })
})
