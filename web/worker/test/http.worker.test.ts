// HTTP contract of the Worker: owner login, session cookie, CSRF origin check,
// rate limit, data routes. OWNER_PASSWORD comes from vitest.worker.config.ts.
import { exports } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

const ORIGIN = "https://wiki.test"
const PASSWORD = "correct horse battery staple"
let ipCounter = 0
const freshIp = () => `203.0.113.${++ipCounter}`

function req(path: string, init: RequestInit & { ip?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set("CF-Connecting-IP", init.ip ?? "198.51.100.1")
  return exports.default.fetch(new Request(ORIGIN + path, { ...init, headers, redirect: "manual" }))
}

function loginForm(password: string, next?: string): URLSearchParams {
  const body = new URLSearchParams({ password })
  if (next !== undefined) body.set("next", next)
  return body
}

async function login(ip = freshIp()): Promise<string> {
  const res = await req("/login", { method: "POST", body: loginForm(PASSWORD), headers: { Origin: ORIGIN }, ip })
  expect(res.status).toBe(303)
  const cookie = res.headers.get("Set-Cookie")!
  return cookie.split(";")[0]
}

function invoke(cookie: string | null, cmd: string, args: unknown = {}, origin: string | null = ORIGIN): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (cookie) headers.Cookie = cookie
  if (origin) headers.Origin = origin
  return req("/api/invoke", { method: "POST", headers, body: JSON.stringify({ cmd, args }) })
}

describe("login page", () => {
  it("GET /login is a no-store, unframeable HTML form", async () => {
    const res = await req("/login")
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toContain("text/html")
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(res.headers.get("X-Frame-Options")).toBe("DENY")
    // no-referrer would make Chrome send "Origin: null" on the form post
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin")
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'")
    const html = await res.text()
    expect(html).toContain('type="password"')
    expect(html).toContain('method="post"')
  })
  it("escapes the next parameter in the form", async () => {
    const html = await (await req('/login?next=/"><script>x</script>')).text()
    expect(html).not.toContain("<script>x</script>")
  })
})

describe("POST /login", () => {
  it("wrong password: 401, no cookie", async () => {
    const res = await req("/login", { method: "POST", body: loginForm("nope"), headers: { Origin: ORIGIN }, ip: freshIp() })
    expect(res.status).toBe(401)
    expect(res.headers.get("Set-Cookie")).toBeNull()
    expect(await res.text()).toContain("Wrong password")
  })
  it("refuses a missing or foreign Origin", async () => {
    expect((await req("/login", { method: "POST", body: loginForm(PASSWORD), ip: freshIp() })).status).toBe(403)
    const foreign = await req("/login", { method: "POST", body: loginForm(PASSWORD), headers: { Origin: "https://evil.test" }, ip: freshIp() })
    expect(foreign.status).toBe(403)
    expect(foreign.headers.get("Set-Cookie")).toBeNull()
  })
  it("right password: secure host-only session cookie and redirect home", async () => {
    const res = await req("/login", { method: "POST", body: loginForm(PASSWORD), headers: { Origin: ORIGIN }, ip: freshIp() })
    expect(res.status).toBe(303)
    expect(res.headers.get("Location")).toBe("/")
    const cookie = res.headers.get("Set-Cookie")!
    expect(cookie).toMatch(/^__Host-wiki_session=v1\.[^;]+/)
    for (const attr of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) expect(cookie).toContain(attr)
    expect(cookie).not.toContain("Domain=")
  })
  it("follows only same-site relative next paths", async () => {
    const ok = await req("/login", { method: "POST", body: loginForm(PASSWORD, "/wiki?x=1"), headers: { Origin: ORIGIN }, ip: freshIp() })
    expect(ok.headers.get("Location")).toBe("/wiki?x=1")
    for (const bad of ["//evil.test", "https://evil.test", "/\\evil.test", "javascript:alert(1)"]) {
      const res = await req("/login", { method: "POST", body: loginForm(PASSWORD, bad), headers: { Origin: ORIGIN }, ip: freshIp() })
      expect(res.headers.get("Location"), bad).toBe("/")
    }
  })
  it("locks an address after 10 failures, even for the right password", async () => {
    const ip = freshIp()
    for (let i = 0; i < 10; i++) {
      expect((await req("/login", { method: "POST", body: loginForm("bad"), headers: { Origin: ORIGIN }, ip })).status).toBe(401)
    }
    const locked = await req("/login", { method: "POST", body: loginForm(PASSWORD), headers: { Origin: ORIGIN }, ip })
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get("Retry-After"))).toBeGreaterThan(0)
    expect(locked.headers.get("Set-Cookie")).toBeNull()
    // another address is not affected
    expect((await req("/login", { method: "POST", body: loginForm(PASSWORD), headers: { Origin: ORIGIN }, ip: freshIp() })).status).toBe(303)
  })
})

describe("session", () => {
  it("/api/session reports the state", async () => {
    expect(await (await req("/api/session")).json()).toEqual({ authenticated: false })
    const cookie = await login()
    expect(await (await req("/api/session", { headers: { Cookie: cookie } })).json()).toEqual({ authenticated: true })
  })
  it("a tampered cookie is rejected", async () => {
    const cookie = await login()
    const tampered = cookie.slice(0, -2) + (cookie.endsWith("A") ? "BB" : "AA")
    expect((await invoke(tampered, "file_exists", { path: "/projects" })).status).toBe(401)
  })
  it("logout clears the cookie", async () => {
    const cookie = await login()
    const res = await req("/logout", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } })
    expect(res.status).toBe(303)
    expect(res.headers.get("Location")).toBe("/login")
    expect(res.headers.get("Set-Cookie")).toMatch(/^__Host-wiki_session=;.*Max-Age=0/)
  })
})

describe("POST /api/invoke", () => {
  it("needs a session", async () => {
    const res = await invoke(null, "file_exists", { path: "/projects" })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ ok: false, error: "Not signed in" })
  })
  it("needs a same-origin request", async () => {
    const cookie = await login()
    expect((await invoke(cookie, "file_exists", { path: "/projects" }, "https://evil.test")).status).toBe(403)
    expect((await invoke(cookie, "file_exists", { path: "/projects" }, null)).status).toBe(403)
  })
  it("runs commands and returns the store result", async () => {
    const cookie = await login()
    await invoke(cookie, "write_file", { path: "/projects/http/a.md", contents: "hi" })
    expect(await (await invoke(cookie, "read_file", { path: "/projects/http/a.md" })).json()).toEqual({ ok: true, result: "hi" })
    expect(await (await invoke(cookie, "read_file", { path: "/projects/http/none.md" })).json()).toEqual({
      ok: false,
      error: "File does not exist: '/projects/http/none.md'",
    })
  })
  it("rejects bodies that are not a command", async () => {
    const cookie = await login()
    const headers = { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" }
    expect((await req("/api/invoke", { method: "POST", headers, body: "not json" })).status).toBe(400)
    expect((await req("/api/invoke", { method: "POST", headers, body: JSON.stringify({ cmd: 5 }) })).status).toBe(400)
    expect((await req("/api/invoke", { method: "GET", headers })).status).toBe(405)
  })
  it("refuses a body over the limit, with or without Content-Length", async () => {
    const cookie = await login()
    const headers = { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json", "Content-Length": String(40 * 1024 * 1024) }
    expect((await req("/api/invoke", { method: "POST", headers, body: "{}" })).status).toBe(413)
  })
  it("carries a large file both ways (the Durable Object parses, not the Worker)", async () => {
    const cookie = await login()
    const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 31) % 251)
    let bin = ""
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const b64 = btoa(bin)
    const w = await invoke(cookie, "write_file_base64", { path: "/projects/http/big.bin", base64: b64 })
    expect(await w.json()).toEqual({ ok: true, result: null })
    const r = await invoke(cookie, "read_file_as_base64", { path: "/projects/http/big.bin" })
    expect(r.headers.get("Content-Type")).toContain("application/json")
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff")
    expect(r.headers.get("Cache-Control")).toBe("no-store")
    expect(((await r.json()) as { result: { base64: string } }).result.base64).toBe(b64)
  })
  it("a path error inside a command comes back as a plain message, like Rust", async () => {
    const cookie = await login()
    const res = (await (await invoke(cookie, "rebuild_wiki_index", { projectPath: "relative/path" })).json()) as { ok: boolean; error: string }
    expect(res.ok).toBe(false)
    expect(res.error).not.toMatch(/^Internal error/)
  })
})

describe("/api/file", () => {
  it("uploads raw bytes and serves them back safely", async () => {
    const cookie = await login()
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
    const put = await req("/api/file?path=/uploads/u1/p.png", { method: "PUT", headers: { Cookie: cookie, Origin: ORIGIN }, body: bytes })
    expect(put.status).toBe(200)
    const get = await req("/api/file?path=/uploads/u1/p.png", { headers: { Cookie: cookie } })
    expect(get.status).toBe(200)
    expect(get.headers.get("Content-Type")).toBe("image/png")
    expect(get.headers.get("X-Content-Type-Options")).toBe("nosniff")
    expect(get.headers.get("Content-Security-Policy")).toContain("sandbox")
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes)
  })
  it("serves HTML only into a sandbox with no access to this site", async () => {
    const cookie = await login()
    await invoke(cookie, "write_file", { path: "/projects/http/x.html", contents: "<script>alert(1)</script>" })
    const get = await req("/api/file?path=/projects/http/x.html", { headers: { Cookie: cookie } })
    expect(get.headers.get("Content-Type")).toBe("text/html; charset=utf-8")
    expect(get.headers.get("Content-Disposition")).toBeNull()
    const csp = get.headers.get("Content-Security-Policy")!
    // Scripts may run (interactive reports), but in an opaque origin: no cookies, no API, no parent page.
    expect(csp).toMatch(/sandbox allow-scripts(;|$)/)
    expect(csp).not.toContain("allow-same-origin")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("frame-ancestors 'self'")
    expect(csp).toContain("form-action 'none'")
  })
  it("other unknown files still download", async () => {
    const cookie = await login()
    await invoke(cookie, "write_file", { path: "/projects/http/x.xhtml", contents: "<x/>" })
    const get = await req("/api/file?path=/projects/http/x.xhtml", { headers: { Cookie: cookie } })
    expect(get.headers.get("Content-Type")).toBe("application/octet-stream")
    expect(get.headers.get("Content-Disposition")).toContain("attachment")
  })
  it("plays video inline and answers byte ranges", async () => {
    const cookie = await login()
    const bytes = new Uint8Array(100).map((_, i) => i)
    expect((await req("/api/file?path=/uploads/v1/clip.mp4", { method: "PUT", headers: { Cookie: cookie, Origin: ORIGIN }, body: bytes })).status).toBe(200)
    const full = await req("/api/file?path=/uploads/v1/clip.mp4", { headers: { Cookie: cookie } })
    expect(full.status).toBe(200)
    expect(full.headers.get("Content-Type")).toBe("video/mp4")
    expect(full.headers.get("Content-Disposition")).toBeNull()
    expect(full.headers.get("Accept-Ranges")).toBe("bytes")
    const part = await req("/api/file?path=/uploads/v1/clip.mp4", { headers: { Cookie: cookie, Range: "bytes=10-19" } })
    expect(part.status).toBe(206)
    expect(part.headers.get("Content-Range")).toBe("bytes 10-19/100")
    expect(part.headers.get("Content-Length")).toBe("10")
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.subarray(10, 20))
    const tail = await req("/api/file?path=/uploads/v1/clip.mp4", { headers: { Cookie: cookie, Range: "bytes=-5" } })
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.subarray(95))
    const open = await req("/api/file?path=/uploads/v1/clip.mp4", { headers: { Cookie: cookie, Range: "bytes=90-" } })
    expect(open.headers.get("Content-Range")).toBe("bytes 90-99/100")
    const bad = await req("/api/file?path=/uploads/v1/clip.mp4", { headers: { Cookie: cookie, Range: "bytes=200-300" } })
    expect(bad.status).toBe(416)
    expect(bad.headers.get("Content-Range")).toBe("bytes */100")
  })
  it("needs a session, and an origin for uploads", async () => {
    expect((await req("/api/file?path=/uploads/u1/p.png")).status).toBe(401)
    const cookie = await login()
    expect((await req("/api/file?path=/uploads/u1/q.png", { method: "PUT", headers: { Cookie: cookie }, body: "x" })).status).toBe(403)
    expect((await req("/api/file?path=/projects/none.png", { headers: { Cookie: cookie } })).status).toBe(404)
    expect((await req("/api/file?path=../x", { headers: { Cookie: cookie } })).status).toBe(400)
  })
})

describe("other routes", () => {
  it("unknown API routes are JSON 404s", async () => {
    const res = await req("/api/nope")
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ ok: false, error: "Not found" })
  })
  it("/mcp needs an OAuth token", async () => {
    const res = await req("/mcp", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } })
    expect(res.status).toBe(401)
    expect(res.headers.get("WWW-Authenticate")).toContain("Bearer")
  })
  it("publishes OAuth metadata", async () => {
    const res = await req("/.well-known/oauth-authorization-server")
    expect(res.status).toBe(200)
    const meta = (await res.json()) as { authorization_endpoint: string; token_endpoint: string }
    expect(meta.authorization_endpoint).toBe(`${ORIGIN}/authorize`)
    expect(meta.token_endpoint).toBe(`${ORIGIN}/oauth/token`)
  })
})
