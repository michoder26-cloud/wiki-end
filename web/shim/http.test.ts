// The http shim sends MinerU cloud calls through the Worker (/api/relay),
// because mineru.net, its upload store and its result CDN refuse browser
// (cross-origin) calls. Everything else stays a plain browser fetch.
import { afterEach, describe, expect, it, vi } from "vitest"
import { fetch as shimFetch } from "./http"
import { __resetRedirectForTests } from "./http-client"
import { RELAY_ERROR_HEADER, RELAY_HEADER, RELAY_PATH } from "../worker/src/relay-rules"

afterEach(() => {
  vi.unstubAllGlobals()
  __resetRedirectForTests()
})

const TOKEN = "tok-SECRET-1234567890"

function stubFetch(answer: () => Response = () => new Response("{}", { headers: { "Content-Type": "application/json" } })) {
  const native = vi.fn(async (_input: unknown, _init?: RequestInit) => answer())
  vi.stubGlobal("fetch", native)
  return native
}

function relayed(native: ReturnType<typeof stubFetch>, call = 0) {
  const [url, init] = native.mock.calls[call] as [string, RequestInit]
  const headers = new Headers(init.headers)
  const raw = headers.get(RELAY_HEADER)
  return { url, init, headers, target: raw === null ? null : JSON.parse(decodeURIComponent(raw)) }
}

describe("http shim: MinerU cloud calls go through /api/relay", () => {
  it("POST to mineru.net: target, method and allowed headers travel in the relay header, the body as is", async () => {
    const native = stubFetch()
    const signal = new AbortController().signal
    const body = JSON.stringify({ url: "https://example.com/a.pdf", model_version: "vlm" })
    await shimFetch("https://mineru.net/api/v4/extract/task", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, Cookie: "a=b", "X-Other": "1" },
      body,
      signal,
    })
    expect(native).toHaveBeenCalledTimes(1)
    const { url, init, headers, target } = relayed(native)
    expect(url).toBe(RELAY_PATH)
    expect(init.method).toBe("POST")
    expect(init.body).toBe(body)
    expect(init.signal).toBe(signal)
    expect(init.credentials).toBe("same-origin")
    expect(headers.get("x-wiki-end")).toBe("1")
    // The token is not a header of the outer request: only inside the relay description.
    expect(headers.get("authorization")).toBeNull()
    expect(target).toEqual({
      url: "https://mineru.net/api/v4/extract/task",
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    })
  })

  it("GET poll without a method defaults to GET and sends no body", async () => {
    const native = stubFetch()
    await shimFetch("https://mineru.net/api/v4/extract/task/t-1", { headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" } })
    const { init, target } = relayed(native)
    expect(target.method).toBe("GET")
    expect(init.body).toBeUndefined()
  })

  it("PUT of the upload: the ArrayBuffer body goes as is and no headers are invented", async () => {
    const native = stubFetch(() => new Response(null, { status: 200 }))
    const bytes = new Uint8Array([37, 80, 68, 70, 0, 255]).buffer
    const url = "https://mineru.oss-cn-shanghai.aliyuncs.com/api-upload/a.pdf?Expires=1&OSSAccessKeyId=k&Signature=s%2B"
    const res = await shimFetch(url, { method: "PUT", body: bytes })
    expect(res.ok).toBe(true)
    const { init, target } = relayed(native)
    expect(init.body).toBe(bytes)
    expect(target).toEqual({ url, method: "PUT", headers: {} })
  })

  it("ZIP download: hands back the relay's Response, so arrayBuffer() gives the bytes", async () => {
    const zip = new Uint8Array([80, 75, 3, 4, 1, 2, 3])
    stubFetch(() => new Response(zip, { headers: { "Content-Type": "application/zip" } }))
    const res = await shimFetch("https://cdn-mineru.openxlab.org.cn/pdf/r.zip", {})
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(zip)
  })

  it("passes the upstream status through: a 404 is not ok and json() still works", async () => {
    stubFetch(() => new Response(JSON.stringify({ code: -1, msg: "nope" }), { status: 404, headers: { "Content-Type": "application/json" } }))
    const res = await shimFetch("https://mineru.net/api/v4/extract/task/x", {})
    expect(res.ok).toBe(false)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: -1, msg: "nope" })
  })

  it("accepts URL objects and Headers / array headers", async () => {
    const native = stubFetch()
    await shimFetch(new URL("https://mineru.net/api/v4/a"), { method: "post", headers: new Headers({ Authorization: "Bearer h" }) })
    expect(relayed(native).target).toEqual({ url: "https://mineru.net/api/v4/a", method: "POST", headers: { authorization: "Bearer h" } })
    await shimFetch("https://mineru.net/api/v4/b", { method: "POST", headers: [["Accept", "application/json"]] })
    expect(relayed(native, 1).target.headers).toEqual({ accept: "application/json" })
  })

  it("Tauri-only options are dropped and never forwarded", async () => {
    const native = stubFetch()
    await shimFetch("https://mineru.net/api/v4/extract/task", {
      method: "POST",
      body: "{}",
      maxRedirections: 0,
      connectTimeout: 5,
      danger: { acceptInvalidCerts: true },
      proxy: { all: "http://p:1" },
    } as RequestInit)
    const { init, target } = relayed(native)
    for (const key of ["maxRedirections", "connectTimeout", "danger", "proxy"]) {
      expect(init).not.toHaveProperty(key)
      expect(target).not.toHaveProperty(key)
    }
  })

  it("a refusal by the relay becomes a thrown error with its plain message", async () => {
    stubFetch(() =>
      new Response(JSON.stringify({ ok: false, error: "wiki-end only relays MinerU addresses." }), {
        status: 403,
        headers: { "Content-Type": "application/json", [RELAY_ERROR_HEADER]: "1" },
      }),
    )
    await expect(shimFetch("https://mineru.net/api/v4/x", {})).rejects.toThrow("wiki-end only relays MinerU addresses.")
  })

  it("not signed in: goes to the login page and throws", async () => {
    stubFetch(() =>
      new Response(JSON.stringify({ ok: false, error: "Not signed in" }), { status: 401, headers: { [RELAY_ERROR_HEADER]: "1" } }),
    )
    const assign = vi.fn()
    vi.stubGlobal("location", { pathname: "/wiki", search: "", assign })
    await expect(shimFetch("https://mineru.net/api/v4/x", {})).rejects.toThrow("Not signed in")
    expect(assign).toHaveBeenCalledWith("/login?next=%2Fwiki")
  })
})

describe("http shim: everything else stays a plain browser fetch", () => {
  it.each([
    "https://api.openai.com/v1/chat/completions",
    "http://127.0.0.1:8000/tasks", // local MinerU: the cloud cannot reach it
    "http://localhost:8000/v1/uploads",
    "https://mineru.net.evil.com/api/v4/extract/task",
    "http://mineru.net/api/v4/extract/task",
    "https://mineru.net/other",
    "https://evil.aliyuncs.com/a.pdf",
  ])("%s", async (url) => {
    const native = stubFetch()
    await shimFetch(url, { method: "POST", body: "{}", maxRedirections: 0 } as RequestInit)
    expect(native).toHaveBeenCalledTimes(1)
    const [calledUrl, init] = native.mock.calls[0] as [string, RequestInit]
    expect(calledUrl).toBe(url)
    expect(init).toEqual({ method: "POST", body: "{}" })
  })

  it("a Request object is passed on unchanged", async () => {
    const native = stubFetch()
    const request = new Request("https://mineru.net/api/v4/x")
    await shimFetch(request)
    expect(native).toHaveBeenCalledWith(request, undefined)
  })
})
