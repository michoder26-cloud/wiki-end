// POST /api/relay: the Worker makes MinerU cloud calls for the browser,
// because mineru.net, its upload store and its result CDN refuse cross-origin
// calls. Owner only, same-origin only, MinerU addresses only.
//
// Nothing here reaches the network: the global fetch the Worker uses is
// replaced by a fake upstream for every test, and an unexpected address makes
// the fake fail the test.
import { exports } from "cloudflare:workers"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fetch as shimFetch } from "../../shim/http"
import { RELAY_ERROR_HEADER, RELAY_HEADER } from "../src/relay-rules"
import { MAX_RELAY_UPLOAD_BYTES, relayUpstream, type RelayFetcher } from "../src/relay"

const ORIGIN = "https://wiki.test"
const PASSWORD = "correct horse battery staple"
const TOKEN = "mineru-SECRET-token-0123456789"
let ipCounter = 0

function req(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set("CF-Connecting-IP", `203.0.113.${++ipCounter % 250}`)
  return exports.default.fetch(new Request(ORIGIN + path, { ...init, headers, redirect: "manual" }))
}

let cookie = ""
async function login(): Promise<string> {
  const res = await req("/login", { method: "POST", body: new URLSearchParams({ password: PASSWORD }), headers: { Origin: ORIGIN } })
  expect(res.status).toBe(303)
  return res.headers.get("Set-Cookie")!.split(";")[0]
}

type Target = { url: string; method: string; headers?: Record<string, string> }
const describeTarget = (t: Target) => encodeURIComponent(JSON.stringify({ headers: {}, ...t }))

/** A relay call as the browser shim makes it. */
function relay(t: Target, opts: { body?: Uint8Array | string; cookie?: string | null; origin?: string | null; length?: boolean; extra?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { [RELAY_HEADER]: describeTarget(t), "x-wiki-end": "1", ...opts.extra }
  const c = opts.cookie === undefined ? cookie : opts.cookie
  if (c) headers.Cookie = c
  const o = opts.origin === undefined ? ORIGIN : opts.origin
  if (o) headers.Origin = o
  const body = typeof opts.body === "string" ? new TextEncoder().encode(opts.body) : opts.body
  if (opts.length !== false) headers["Content-Length"] = String(body?.byteLength ?? 0)
  return req("/api/relay", { method: "POST", headers, body })
}

interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body: Uint8Array
}
let seen: Seen[] = []
type Upstream = (url: string, init: RequestInit) => Response | Promise<Response>
let upstream: Upstream = (url) => {
  throw new Error(`unexpected outbound request to ${url}`)
}

async function bytesOf(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (body === null || body === undefined) return new Uint8Array(0)
  return new Uint8Array(await new Response(body).arrayBuffer())
}

beforeEach(async () => {
  seen = []
  upstream = (url) => {
    throw new Error(`unexpected outbound request to ${url}`)
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    seen.push({
      url,
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: await bytesOf(init.body),
    })
    return upstream(url, init)
  })
  if (!cookie) cookie = await login()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function errorOf(res: Response): Promise<string> {
  expect(res.headers.get(RELAY_ERROR_HEADER)).toBe("1")
  const text = await res.text()
  expect(text).not.toContain(TOKEN)
  return (JSON.parse(text) as { error: string }).error
}

const TASK = "https://mineru.net/api/v4/extract/task"
const auth = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }
const jsonAnswer = (value: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...extra } })

describe("POST /api/relay: who may use it", () => {
  it("not signed in: 401, nothing sent", async () => {
    const res = await relay({ url: TASK, method: "POST", headers: auth }, { cookie: null, body: "{}" })
    expect(res.status).toBe(401)
    expect(await errorOf(res)).toBe("Not signed in")
    expect(seen).toEqual([])
  })

  it("a forged session cookie: 401, nothing sent", async () => {
    const res = await relay({ url: TASK, method: "POST" }, { cookie: "__Host-wiki_session=v1.forged.sig", body: "{}" })
    expect(res.status).toBe(401)
    expect(seen).toEqual([])
  })

  it("cross-site or missing Origin: 403, nothing sent", async () => {
    for (const origin of ["https://evil.test", null, "null"]) {
      const res = await relay({ url: TASK, method: "POST", headers: auth }, { origin, body: "{}" })
      expect(res.status).toBe(403)
      expect(await errorOf(res)).toBe("Cross-site request refused")
    }
    expect(seen).toEqual([])
  })

  it("only POST", async () => {
    const res = await req("/api/relay", { headers: { Cookie: cookie, Origin: ORIGIN, [RELAY_HEADER]: describeTarget({ url: TASK, method: "GET" }) } })
    expect(res.status).toBe(405)
    expect(res.headers.get("Allow")).toBe("POST")
    expect(seen).toEqual([])
  })
})

describe("POST /api/relay: what it may reach", () => {
  it.each([
    ["https://evil.test/steal", "GET"],
    ["https://mineru.net.evil.com/api/v4/extract/task", "POST"],
    ["https://evilmineru.net/api/v4/extract/task", "POST"],
    ["https://mineru.aliyuncs.com.evil.com/a.pdf", "PUT"],
    ["http://mineru.net/api/v4/extract/task", "POST"],
    ["https://mineru.net:8443/api/v4/extract/task", "POST"],
    ["https://u:p@mineru.net/api/v4/extract/task", "POST"],
    ["https://169.254.169.254/latest/meta-data", "GET"],
    ["https://mineru.net/login", "POST"],
    ["https://mineru.oss-cn-shanghai.aliyuncs.com/a.pdf", "GET"], // upload store: PUT only
    ["https://cdn-mineru.openxlab.org.cn/a.zip", "PUT"], // CDN: GET only
    ["https://mineru.net/api/v4/extract/task", "DELETE"],
  ])("%s (%s): 403, nothing sent", async (url, method) => {
    const res = await relay({ url, method, headers: auth }, { body: method === "GET" ? undefined : "{}" })
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toMatch(/only relays MinerU/)
    expect(seen).toEqual([])
  })

  it("a missing or broken relay description: 400, nothing sent", async () => {
    for (const value of [null, "%%%", encodeURIComponent("not json"), encodeURIComponent("[]"), encodeURIComponent(JSON.stringify({ url: 5, method: "GET" })), encodeURIComponent(JSON.stringify({ url: TASK, method: "GET", headers: { Authorization: 5 } }))]) {
      const headers: Record<string, string> = { Cookie: cookie, Origin: ORIGIN, "Content-Length": "0" }
      if (value !== null) headers[RELAY_HEADER] = value
      const res = await req("/api/relay", { method: "POST", headers })
      expect(res.status).toBe(400)
      await errorOf(res)
    }
    expect(seen).toEqual([])
  })
})

describe("POST /api/relay: what it sends and what it hands back", () => {
  it("forwards only Authorization, Content-Type and Accept: never the Cookie or anything else", async () => {
    upstream = () => jsonAnswer({ code: 0, data: { task_id: "t1" }, msg: "ok" })
    const res = await relay(
      { url: TASK, method: "POST", headers: { ...auth, Accept: "application/json", Cookie: "stolen=1", "X-Forwarded-For": "1.2.3.4", Host: "evil.test", Origin: ORIGIN } },
      { body: '{"url":"https://example.com/a.pdf"}', extra: { "X-Other": "1" } },
    )
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(TASK)
    expect(seen[0].method).toBe("POST")
    expect(seen[0].headers).toEqual({ authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json" })
    expect(new TextDecoder().decode(seen[0].body)).toBe('{"url":"https://example.com/a.pdf"}')
  })

  it("hands back status, Content-Type and Content-Length only: no Set-Cookie, no Location, no other headers", async () => {
    upstream = () =>
      new Response('{"code":-1}', {
        status: 404,
        headers: { "Content-Type": "application/json", "Content-Length": "11", "Set-Cookie": "upstream=1", "X-Upstream": "1", "Access-Control-Allow-Origin": "*" },
      })
    const res = await relay({ url: `${TASK}/x`, method: "GET", headers: auth })
    expect(res.status).toBe(404)
    expect(res.headers.get("Content-Type")).toBe("application/json")
    expect(res.headers.get("Content-Length")).toBe("11")
    expect(res.headers.get("Set-Cookie")).toBeNull()
    expect(res.headers.get("X-Upstream")).toBeNull()
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull()
    expect(res.headers.get(RELAY_ERROR_HEADER)).toBeNull()
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(await res.text()).toBe('{"code":-1}')
  })

  it("a GET carries no body upstream", async () => {
    upstream = () => jsonAnswer({ code: 0 })
    const res = await relay({ url: `${TASK}/t1`, method: "GET", headers: auth })
    expect(res.status).toBe(200)
    expect(seen[0].method).toBe("GET")
    expect(seen[0].body.byteLength).toBe(0)
  })

  it("a GET with a body is refused", async () => {
    const res = await relay({ url: `${TASK}/t1`, method: "GET", headers: auth }, { body: "x" })
    expect(res.status).toBe(400)
    await errorOf(res)
    expect(seen).toEqual([])
  })
})

describe("POST /api/relay: redirects", () => {
  it("follows a same-host redirect and keeps the token", async () => {
    upstream = (url) =>
      url.endsWith("/old") ? new Response(null, { status: 302, headers: { Location: "/api/v4/new" } }) : jsonAnswer({ code: 0 })
    const res = await relay({ url: "https://mineru.net/api/v4/old", method: "GET", headers: auth })
    expect(res.status).toBe(200)
    expect(seen.map((s) => s.url)).toEqual(["https://mineru.net/api/v4/old", "https://mineru.net/api/v4/new"])
    expect(seen[1].headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(res.headers.get("Location")).toBeNull()
  })

  it("drops Authorization on a hop to another allowed host, and does not add it back", async () => {
    upstream = (url) => {
      if (url.includes("/api/v4/result")) return new Response(null, { status: 302, headers: { Location: "https://cdn-mineru.openxlab.org.cn/hop" } })
      if (url.endsWith("/hop")) return new Response(null, { status: 302, headers: { Location: "https://mineru.net/api/v4/again" } })
      return new Response("zip", { headers: { "Content-Type": "application/zip" } })
    }
    const res = await relay({ url: "https://mineru.net/api/v4/result", method: "GET", headers: auth })
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(3)
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(seen[1].headers.authorization).toBeUndefined()
    expect(seen[2].headers.authorization).toBeUndefined()
  })

  it.each([
    "https://evil.test/x",
    "http://mineru.net/api/v4/x",
    "https://mineru.net.evil.com/api/v4/x",
    "https://127.0.0.1/x",
    "https://mineru.net/not-the-api",
  ])("a redirect to %s is refused and not followed", async (location) => {
    upstream = () => new Response(null, { status: 302, headers: { Location: location } })
    const res = await relay({ url: `${TASK}/t1`, method: "GET", headers: auth })
    expect(res.status).toBe(502)
    expect(await errorOf(res)).toMatch(/did not follow/)
    expect(seen).toHaveLength(1)
  })

  it("a 303 after POST continues as GET without body or Content-Type", async () => {
    upstream = (url) => (url === TASK ? new Response(null, { status: 303, headers: { Location: "/api/v4/extract/task/t1" } }) : jsonAnswer({ code: 0 }))
    const res = await relay({ url: TASK, method: "POST", headers: auth }, { body: "{}" })
    expect(res.status).toBe(200)
    expect(seen[1].method).toBe("GET")
    expect(seen[1].body.byteLength).toBe(0)
    expect(seen[1].headers["content-type"]).toBeUndefined()
    expect(seen[1].headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it("a 307 after a small POST sends the same body again", async () => {
    upstream = (url) => (url === TASK ? new Response(null, { status: 307, headers: { Location: "/api/v4/extract/task2" } }) : jsonAnswer({ code: 0 }))
    const res = await relay({ url: TASK, method: "POST", headers: auth }, { body: '{"a":1}' })
    expect(res.status).toBe(200)
    expect(seen[1].method).toBe("POST")
    expect(new TextDecoder().decode(seen[1].body)).toBe('{"a":1}')
  })

  it("redirects to an address that only allows another method are refused (POST 307 to the CDN)", async () => {
    upstream = () => new Response(null, { status: 307, headers: { Location: "https://cdn-mineru.openxlab.org.cn/x" } })
    const res = await relay({ url: TASK, method: "POST", headers: auth }, { body: "{}" })
    expect(res.status).toBe(502)
    expect(seen).toHaveLength(1)
  })

  it("stops after 5 redirects", async () => {
    let n = 0
    upstream = () => new Response(null, { status: 302, headers: { Location: `/api/v4/r${++n}` } })
    const res = await relay({ url: `${TASK}/t1`, method: "GET", headers: auth })
    expect(res.status).toBe(502)
    expect(await errorOf(res)).toMatch(/too many redirects/)
    expect(seen).toHaveLength(6)
  })
})

describe("POST /api/relay: limits and secrets", () => {
  it("the token never appears in an error, even when the network error repeats it", async () => {
    upstream = () => {
      throw new Error(`connect failed for Authorization: Bearer ${TOKEN} (${encodeURIComponent(TOKEN)})`)
    }
    const res = await relay({ url: TASK, method: "POST", headers: auth }, { body: "{}" })
    expect(res.status).toBe(502)
    const message = await errorOf(res)
    expect(message).toContain("[hidden]")
    expect(message).not.toContain(TOKEN)
  })

  it(`an upload larger than ${MAX_RELAY_UPLOAD_BYTES} bytes is refused before anything is sent`, async () => {
    const headers: Record<string, string> = {
      Cookie: cookie,
      Origin: ORIGIN,
      [RELAY_HEADER]: describeTarget({ url: "https://mineru.oss-cn-shanghai.aliyuncs.com/a.pdf", method: "PUT" }),
      "Content-Length": String(MAX_RELAY_UPLOAD_BYTES + 1),
    }
    // Content-Length is what a browser sends; the body itself is never read.
    const res = await req("/api/relay", { method: "POST", headers, body: new Uint8Array(1) })
    expect(res.status).toBe(413)
    await errorOf(res)
    expect(seen).toEqual([])
  })

  it("an upload without a length is refused", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3]))
        c.close()
      },
    })
    const res = await req("/api/relay", {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, [RELAY_HEADER]: describeTarget({ url: "https://mineru.oss-cn-shanghai.aliyuncs.com/a.pdf", method: "PUT" }) },
      body,
    })
    expect(res.status).toBe(411)
    await errorOf(res)
    expect(seen).toEqual([])
  })
})

describe("relayUpstream: timeout and answer cap (called directly with small limits)", () => {
  const incoming = (t: Target, body?: Uint8Array) =>
    new Request(`${ORIGIN}/api/relay`, {
      method: "POST",
      headers: { [RELAY_HEADER]: describeTarget(t), "Content-Length": String(body?.byteLength ?? 0) },
      body,
    })

  it("no answer in time: 504 with a plain message", async () => {
    const never: RelayFetcher = (_url, init) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error(`aborted ${TOKEN}`))))
    const res = await relayUpstream(incoming({ url: TASK, method: "POST", headers: auth }, new Uint8Array(2)), { fetcher: never, timeoutMs: 50 })
    expect(res.status).toBe(504)
    expect(await errorOf(res)).toMatch(/did not answer/)
  })

  it("a fetcher that ignores the abort still times out", async () => {
    const deaf: RelayFetcher = () => new Promise(() => {})
    const res = await relayUpstream(incoming({ url: `${TASK}/t`, method: "GET" }), { fetcher: deaf, timeoutMs: 50 })
    expect(res.status).toBe(504)
  })

  it("a declared answer over the cap: 502, body cancelled", async () => {
    const res = await relayUpstream(incoming({ url: "https://cdn-mineru.openxlab.org.cn/a.zip", method: "GET" }), {
      fetcher: async () => new Response(new Uint8Array(100), { headers: { "Content-Length": "100" } }),
      maxResponseBytes: 10,
    })
    expect(res.status).toBe(502)
    expect(await errorOf(res)).toMatch(/larger than/)
  })

  it("an undeclared answer over the cap: the stream breaks off instead of passing more", async () => {
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(8))
        c.close()
      },
    })
    const res = await relayUpstream(incoming({ url: "https://cdn-mineru.openxlab.org.cn/a.zip", method: "GET" }), {
      fetcher: async () => new Response(big),
      maxResponseBytes: 20,
    })
    expect(res.status).toBe(200)
    await expect(res.arrayBuffer()).rejects.toThrow()
  })

  it("an undeclared answer under the cap passes whole", async () => {
    const small = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1, 2]))
        c.enqueue(new Uint8Array([3]))
        c.close()
      },
    })
    const res = await relayUpstream(incoming({ url: "https://cdn-mineru.openxlab.org.cn/a.zip", method: "GET" }), {
      fetcher: async () => new Response(small),
      maxResponseBytes: 20,
    })
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })
})

describe("happy path: the browser shim, the relay and a fake MinerU, the calls mineru.ts makes", () => {
  it("upload: ask for an upload URL, PUT the PDF, poll the batch, download the ZIP", async () => {
    const pdf = new Uint8Array(300 * 1024).map((_, i) => (i * 7) % 256) // larger than the in-memory body limit: streamed
    const zip = new Uint8Array([80, 75, 3, 4, 20, 0, 0, 0, 8, 0, 9, 8, 7])
    const uploadUrl = "https://mineru.oss-cn-shanghai.aliyuncs.com/api-upload/2026/a.pdf?Expires=9&OSSAccessKeyId=k&Signature=s%2Bx"
    const zipUrl = "https://cdn-mineru.openxlab.org.cn/pdf/2026/b-1.zip"
    let polls = 0
    upstream = (url, init) => {
      if (url === "https://mineru.net/api/v4/file-urls/batch" && init.method === "POST")
        return jsonAnswer({ code: 0, data: { batch_id: "b-1", file_urls: [uploadUrl] }, msg: "ok" })
      if (url === uploadUrl && init.method === "PUT") return new Response(null, { status: 200 })
      if (url === "https://mineru.net/api/v4/extract-results/batch/b-1") {
        polls++
        const state = polls < 2 ? "running" : "done"
        return jsonAnswer({ code: 0, data: { batch_id: "b-1", extract_result: [{ file_name: "a.pdf", state, full_zip_url: state === "done" ? zipUrl : undefined }] }, msg: "ok" })
      }
      if (url === zipUrl) return new Response(zip, { headers: { "Content-Type": "application/zip", "Content-Length": String(zip.byteLength) } })
      throw new Error(`unexpected outbound request to ${url}`)
    }

    // The browser: /api/relay goes to the Worker with the owner's cookie; any
    // other address would be a direct browser call (none is expected).
    const workerFetch = globalThis.fetch
    const browser = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (input !== "/api/relay") throw new Error(`the browser called ${String(input)} directly`)
      const headers = new Headers(init.headers)
      headers.set("Cookie", cookie)
      headers.set("Origin", ORIGIN)
      const body = init.body === undefined || init.body === null ? undefined : await bytesOf(init.body)
      headers.set("Content-Length", String(body?.byteLength ?? 0))
      vi.stubGlobal("fetch", workerFetch)
      try {
        return await req("/api/relay", { method: init.method, headers, body, signal: init.signal ?? undefined })
      } finally {
        vi.stubGlobal("fetch", browser)
      }
    })
    vi.stubGlobal("fetch", browser)

    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }
    const batch = await shimFetch("https://mineru.net/api/v4/file-urls/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({ files: [{ name: "a.pdf", data_id: "a.pdf" }], model_version: "vlm" }),
    })
    expect(batch.ok).toBe(true)
    const batchJson = (await batch.json()) as { data: { batch_id: string; file_urls: string[] } }
    expect(batchJson.data.file_urls[0]).toBe(uploadUrl)

    const put = await shimFetch(batchJson.data.file_urls[0], { method: "PUT", body: pdf.buffer })
    expect(put.ok).toBe(true)

    let zipAt = ""
    for (let i = 0; i < 3 && !zipAt; i++) {
      const poll = await shimFetch(`https://mineru.net/api/v4/extract-results/batch/${batchJson.data.batch_id}`, { headers })
      const pj = (await poll.json()) as { data: { extract_result: Array<{ state: string; full_zip_url?: string }> } }
      if (pj.data.extract_result[0].state === "done") zipAt = pj.data.extract_result[0].full_zip_url!
    }
    expect(zipAt).toBe(zipUrl)

    const download = await shimFetch(zipAt, {})
    expect(download.ok).toBe(true)
    expect(download.headers.get("Content-Type")).toBe("application/zip")
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(zip)

    // What the fake MinerU saw.
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "POST https://mineru.net/api/v4/file-urls/batch",
      `PUT ${uploadUrl}`,
      "GET https://mineru.net/api/v4/extract-results/batch/b-1",
      "GET https://mineru.net/api/v4/extract-results/batch/b-1",
      `GET ${zipUrl}`,
    ])
    expect(seen[0].headers).toEqual({ authorization: `Bearer ${TOKEN}`, "content-type": "application/json" })
    // The presigned PUT: the PDF bytes arrive whole, and no token or invented header goes to the store.
    expect(seen[1].headers).toEqual({})
    expect(seen[1].body).toEqual(pdf)
    expect(seen[4].headers).toEqual({})
    expect(browser).toHaveBeenCalledTimes(5)
  })
})
