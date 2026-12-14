// The MinerU relay allow-list, shared by the browser shim (which decides what
// to send through /api/relay) and the Worker (which refuses everything else).
import { describe, expect, it } from "vitest"
import { matchRelayRule, relayAllowed, RELAY_FORWARD_HEADERS } from "../../src/relay-rules"

describe("relay allow-list: hosts that are allowed", () => {
  it.each([
    ["POST", "https://mineru.net/api/v4/extract/task"],
    ["GET", "https://mineru.net/api/v4/extract/task/abc-123"],
    ["POST", "https://mineru.net/api/v4/file-urls/batch"],
    ["GET", "https://mineru.net/api/v4/extract-results/batch/b-1"],
    ["PUT", "https://mineru.oss-cn-shanghai.aliyuncs.com/api-upload/x.pdf?Expires=1&OSSAccessKeyId=a&Signature=b"],
    ["PUT", "https://mineru-upload.oss-accelerate.aliyuncs.com/a.pdf"],
    ["GET", "https://cdn-mineru.openxlab.org.cn/pdf/2026/abc.zip"],
    // The URL parser lowercases the host and drops the default port.
    ["POST", "https://MINERU.NET/api/v4/extract/task"],
    ["POST", "https://mineru.net:443/api/v4/extract/task"],
    ["GET", "https://CDN-MINERU.openxlab.org.cn/x.zip"],
  ])("%s %s", (method, url) => {
    expect(matchRelayRule(url)).not.toBeNull()
    expect(relayAllowed(url, method)).toBe(true)
  })

  it("accepts lower-case method names", () => {
    expect(relayAllowed("https://mineru.net/api/v4/extract/task", "post")).toBe(true)
  })
})

describe("relay allow-list: look-alikes and tricks are refused", () => {
  it.each([
    "https://mineru.net.evil.com/api/v4/extract/task",
    "https://evilmineru.net/api/v4/extract/task",
    "https://www.mineru.net/api/v4/extract/task",
    "https://api.mineru.net/api/v4/extract/task",
    "https://mineru.net./api/v4/extract/task", // trailing dot
    "http://mineru.net/api/v4/extract/task", // not https
    "https://mineru.net:8443/api/v4/extract/task", // other port
    "https://mineru.net:80/api/v4/extract/task",
    "https://user:pw@mineru.net/api/v4/extract/task", // userinfo
    "https://user@mineru.net/api/v4/extract/task",
    "https://mineru.net/api/v3/extract/task", // other API
    "https://mineru.net/api/v4", // no trailing slash
    "https://mineru.net/",
    "https://mineru.net/api/v4/../../login", // normalised to /login
    "https://mineru.net/api/v4/%2e%2e/%2e%2e/login",
    "https://mineru.aliyuncs.com.evil.com/a.pdf",
    "https://evilmineru.oss-cn-shanghai.aliyuncs.com/a.pdf",
    "https://x.mineru.oss-cn-shanghai.aliyuncs.com/a.pdf",
    "https://mineru.oss-cn-shanghai.aliyuncs.com./a.pdf",
    "https://mineru.oss-cn-shanghai.aliyuncs.com:8080/a.pdf",
    "https://mineru_x.aliyuncs.com/a.pdf",
    "https://cdn-mineru.openxlab.org.cn.evil.com/x.zip",
    "https://xcdn-mineru.openxlab.org.cn/x.zip",
    "https://openxlab.org.cn/x.zip",
    "http://cdn-mineru.openxlab.org.cn/x.zip",
    "https://1.2.3.4/api/v4/extract/task", // IP literals
    "https://[::1]/api/v4/extract/task",
    "https://127.0.0.1/x.zip",
    "https://localhost/api/v4/extract/task",
    "ftp://mineru.net/api/v4/extract/task",
    "not a url",
    "",
  ])("%s", (url) => {
    expect(matchRelayRule(url)).toBeNull()
    for (const method of ["GET", "POST", "PUT"]) expect(relayAllowed(url, method)).toBe(false)
  })
})

describe("relay allow-list: each host allows only what MinerU needs", () => {
  it("mineru.net: GET and POST only", () => {
    const u = "https://mineru.net/api/v4/extract/task"
    expect(relayAllowed(u, "GET")).toBe(true)
    expect(relayAllowed(u, "POST")).toBe(true)
    for (const m of ["PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "CONNECT", "TRACE", ""]) expect(relayAllowed(u, m)).toBe(false)
  })
  it("the upload store: PUT only", () => {
    const u = "https://mineru.oss-cn-shanghai.aliyuncs.com/a.pdf"
    expect(relayAllowed(u, "PUT")).toBe(true)
    for (const m of ["GET", "POST", "DELETE", "HEAD"]) expect(relayAllowed(u, m)).toBe(false)
  })
  it("the result CDN: GET only", () => {
    const u = "https://cdn-mineru.openxlab.org.cn/a.zip"
    expect(relayAllowed(u, "GET")).toBe(true)
    for (const m of ["POST", "PUT", "DELETE", "HEAD"]) expect(relayAllowed(u, m)).toBe(false)
  })
  it("accepts URL objects too", () => {
    expect(relayAllowed(new URL("https://mineru.net/api/v4/x"), "GET")).toBe(true)
  })
})

describe("relay header allow-list", () => {
  it("is exactly what mineru.ts sends: Authorization, Content-Type (and Accept)", () => {
    expect([...RELAY_FORWARD_HEADERS].sort()).toEqual(["accept", "authorization", "content-type"])
  })
})
