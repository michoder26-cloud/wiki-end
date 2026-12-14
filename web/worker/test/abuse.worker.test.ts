// Free-plan abuse from people who are not signed in: they must not be able to
// use up the daily KV writes, lock the owner out, or make the Worker buffer
// large bodies. Kept in its own file because it fills the shared counters.
import { env, exports } from "cloudflare:workers"
import { describe, expect, it } from "vitest"
import { DEVICE_KEY_PREFIX, LOGIN_LIMIT_PER_KEY, LOGIN_LIMIT_TOTAL, REGISTER_LIMIT_PER_KEY, REGISTER_LIMIT_TOTAL, TOKEN_FAILURE_LIMIT_PER_KEY } from "../src/guard"

const ORIGIN = "https://wiki.test"
const PASSWORD = "correct horse battery staple"
let n = 0
const ip4 = () => `198.18.${Math.floor(++n / 250)}.${n % 250}`

function req(path: string, init: RequestInit & { ip?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set("CF-Connecting-IP", init.ip ?? ip4())
  return exports.default.fetch(new Request(ORIGIN + path, { ...init, headers, redirect: "manual" }))
}

const register = (ip: string) =>
  req("/oauth/register", {
    method: "POST",
    ip,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "x", redirect_uris: ["https://client.example/cb"], token_endpoint_auth_method: "none" }),
  })

const loginAt = (password: string, ip: string, cookie?: string) =>
  req("/login", {
    method: "POST",
    ip,
    headers: { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams({ password }),
  })

const cookieNamed = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith(`${name}=`))

describe("authorize page", () => {
  it("sends a visitor who is not signed in to the sign-in page before looking at the client", async () => {
    // A metadata URL that would be fetched (and cached in KV) if the client were looked up first.
    const q = new URLSearchParams({ response_type: "code", client_id: "https://unknown.example/client.json", redirect_uri: "https://unknown.example/cb", code_challenge: "x".repeat(43), code_challenge_method: "S256" })
    const res = await req(`/authorize?${q}`)
    expect(res.status).toBe(303)
    expect(res.headers.get("Location")).toBe(`/login?next=${encodeURIComponent(`/authorize?${q}`)}`)
  })
})

describe("client registration", () => {
  it("limits registrations per address and in total", async () => {
    const first = ip4()
    for (let i = 0; i < REGISTER_LIMIT_PER_KEY; i++) expect((await register(first)).status).toBe(201)
    const blocked = await register(first)
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0)
    for (let i = REGISTER_LIMIT_PER_KEY; i < REGISTER_LIMIT_TOTAL; i++) expect((await register(ip4())).status).toBe(201)
    expect((await register(ip4())).status).toBe(429)
  })
})

describe("token endpoint", () => {
  it("an address with many failed token requests is refused for a while", async () => {
    const ip = ip4()
    const bad = () =>
      req("/oauth/token", {
        method: "POST",
        ip,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: "nope", client_id: "nope", redirect_uri: "https://client.example/cb", code_verifier: "x".repeat(43) }),
      })
    for (let i = 0; i < TOKEN_FAILURE_LIMIT_PER_KEY; i++) expect((await bad()).status).toBeGreaterThanOrEqual(400)
    expect((await bad()).status).toBe(429)
  })
})

describe("sign-in limits", () => {
  it("groups IPv6 addresses by /64", async () => {
    for (let i = 1; i <= LOGIN_LIMIT_PER_KEY; i++) expect((await loginAt("bad", `2001:db8:0:5::${i.toString(16)}`)).status).toBe(401)
    expect((await loginAt(PASSWORD, "2001:db8:0:5:ffff:ffff:ffff:ffff")).status).toBe(429)
    expect((await loginAt(PASSWORD, "2001:db8:0:6::1")).status).toBe(303)
  })

  it("a known device can still sign in when strangers have hit the total limit, and has its own limit", async () => {
    const first = await loginAt(PASSWORD, ip4())
    expect(first.status).toBe(303)
    const device = cookieNamed(first, "__Host-wiki_device")
    expect(device).toMatch(/^__Host-wiki_device=v1\./)
    const deviceHeader = first.headers.getSetCookie().find((c) => c.startsWith("__Host-wiki_device="))!
    for (const attr of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) expect(deviceHeader).toContain(attr)

    // Strangers from many addresses use up the total limit (earlier tests in
    // this file already count towards it, so stop at the first refusal).
    let attempts = 0
    let ip = ip4()
    for (;;) {
      const status = (await loginAt("bad", ip)).status
      if (status === 429) break
      expect(status).toBe(401)
      if (++attempts % LOGIN_LIMIT_PER_KEY === 0) ip = ip4()
      expect(attempts).toBeLessThanOrEqual(LOGIN_LIMIT_TOTAL)
    }
    expect((await loginAt(PASSWORD, ip4())).status).toBe(429)
    // A forged device cookie is just a stranger.
    expect((await loginAt(PASSWORD, ip4(), "__Host-wiki_device=v1.AAAAAAAAAAAAAAAAAAAAAA.AAAA")).status).toBe(429)
    // The owner's own browser is not locked out.
    expect((await loginAt(PASSWORD, ip4(), device)).status).toBe(303)

    // But a stolen device cookie gets only its own few tries.
    for (let i = 0; i < LOGIN_LIMIT_PER_KEY; i++) expect((await loginAt("bad", ip4(), device)).status).toBe(401)
    expect((await loginAt(PASSWORD, ip4(), device)).status).toBe(429)
  })

  it("a known device's own failures do not count towards the total", async () => {
    const stub = env.WIKI.getByName(`limits-${crypto.randomUUID()}`)
    for (let d = 0; d * LOGIN_LIMIT_PER_KEY < LOGIN_LIMIT_TOTAL; d++) {
      for (let i = 0; i < LOGIN_LIMIT_PER_KEY; i++) await stub.loginFailed(`${DEVICE_KEY_PREFIX}device${d}`)
    }
    expect((await stub.loginAllowed("some-address")).allowed).toBe(true)
    expect((await stub.loginAllowed(`${DEVICE_KEY_PREFIX}device0`)).allowed).toBe(false)
  })

  it("refuses a large sign-in body even without Content-Length", async () => {
    const chunk = new TextEncoder().encode("password=" + "a".repeat(8 * 1024))
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(chunk)
        c.enqueue(chunk)
        c.enqueue(chunk)
        c.close()
      },
    })
    const res = await req("/login", { method: "POST", headers: { Origin: ORIGIN }, body, duplex: "half" } as RequestInit)
    expect(res.status).toBe(413)
  })
})
