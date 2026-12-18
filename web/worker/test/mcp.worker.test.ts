// End-to-end: an MCP client registers, the owner signs in and allows it,
// the client exchanges the code (PKCE) for a token and calls the tools.
import { exports } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

const ORIGIN = "https://wiki.test"
const PASSWORD = "correct horse battery staple"
const REDIRECT = "https://client.example/callback"
let ip = 0

function req(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", `192.0.2.${++ip % 250}`)
  return exports.default.fetch(new Request(ORIGIN + path, { ...init, headers, redirect: "manual" }))
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

function cookiesFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ")
}

async function ownerCookie(): Promise<string> {
  const res = await req("/login", { method: "POST", headers: { Origin: ORIGIN }, body: new URLSearchParams({ password: PASSWORD }) })
  return cookiesFrom(res)
}

async function connect(opts: { allowWrite: boolean }): Promise<string> {
  const reg = await req("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Test <b>Client</b>", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  })
  expect(reg.status).toBe(201)
  const { client_id } = (await reg.json()) as { client_id: string }

  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: "wiki:read wiki:write",
    resource: `${ORIGIN}/mcp`,
  })

  // Not signed in: sent to the sign-in page, which comes back here.
  const anon = await req(`/authorize?${query}`)
  expect(anon.status).toBe(303)
  expect(anon.headers.get("Location")).toBe(`/login?next=${encodeURIComponent(`/authorize?${query}`)}`)

  const owner = await ownerCookie()
  const page = await req(`/authorize?${query}`, { headers: { Cookie: owner } })
  expect(page.status).toBe(200)
  const html = await page.text()
  expect(html).toContain("Test &#60;b&#62;Client&#60;/b&#62;")
  expect(html).not.toContain("<b>Client</b>")
  expect(html).toContain("client.example")
  const handle = /name="handle" value="([^"]+)"/.exec(html)![1]
  const consentCookie = cookiesFrom(page)

  const form = new URLSearchParams({ handle, decision: "approve" })
  form.append("scope", "wiki:read")
  if (opts.allowWrite) form.append("scope", "wiki:write")
  const approved = await req("/authorize", {
    method: "POST",
    headers: { Origin: ORIGIN, Cookie: `${owner}; ${consentCookie}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  })
  expect(approved.status).toBe(302)
  const location = new URL(approved.headers.get("Location")!)
  expect(location.origin + location.pathname).toBe(REDIRECT)
  expect(location.searchParams.get("state")).toBe("s1")
  const code = location.searchParams.get("code")!

  const token = await req("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: `${ORIGIN}/mcp` }),
  })
  expect(token.status).toBe(200)
  const t = (await token.json()) as { access_token: string; scope: string }
  expect(t.scope.split(" ").sort()).toEqual(opts.allowWrite ? ["wiki:read", "wiki:write"] : ["wiki:read"])
  return t.access_token
}

let rpcId = 0
async function rpc(token: string, method: string, params: unknown = {}): Promise<{ result?: any; error?: any }> {
  const res = await req("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
  const type = res.headers.get("Content-Type") ?? ""
  const text = await res.text()
  if (type.includes("text/event-stream")) {
    const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())
    return JSON.parse(data[data.length - 1])
  }
  return JSON.parse(text)
}

async function init(token: string) {
  const r = await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
  expect(r.result.serverInfo.name).toBe("wiki-end")
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await rpc(token, "tools/call", { name, arguments: args })
  return r.result as { content: Array<{ type: string; text: string }>; isError?: boolean }
}

async function seedProject() {
  const owner = await ownerCookie()
  const call = (cmd: string, args: unknown) =>
    req("/api/invoke", { method: "POST", headers: { Cookie: owner, Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ cmd, args }) })
  await call("create_project", { name: "wiki", path: "/projects" })
  await call("write_file", { path: "/projects/wiki/wiki/concepts/rag.md", contents: "---\ntype: concept\ntitle: RAG\n---\n# RAG\nSee [[overview]].\n" })
  await call("write_file", { path: "/projects/wiki/.llm-wiki/secret.json", contents: "{}" })
  await call("write_file", { path: "/projects/wiki/wiki/.private/note.md", contents: "hidden" })
}

describe("OAuth + MCP end to end", () => {
  it("full flow: register, sign in, allow, token, tools", async () => {
    await seedProject()
    const token = await connect({ allowWrite: true })
    await init(token)

    const list = await rpc(token, "tools/list")
    const names = list.result.tools.map((t: { name: string }) => t.name).sort()
    expect(names).toEqual([
      "llm_wiki_files",
      "llm_wiki_graph",
      "llm_wiki_projects",
      "llm_wiki_read_file",
      "llm_wiki_search",
      "llm_wiki_skill_file",
      "llm_wiki_skill_folder",
      "llm_wiki_skill_get",
      "llm_wiki_skills_for_task",
      "llm_wiki_skills_search",
      "llm_wiki_status",
      "llm_wiki_write_page",
    ])

    const skills = JSON.parse((await tool(token, "llm_wiki_skills_search")).content[0].text)
    expect(skills).toMatchObject({ project: "wiki", total: 0, skills: [] })

    const status = JSON.parse((await tool(token, "llm_wiki_status")).content[0].text)
    expect(status).toMatchObject({ server: "wiki-end", currentProject: "wiki", access: "read and write" })

    const files = JSON.parse((await tool(token, "llm_wiki_files", { root: "all" })).content[0].text)
    const paths = files.files.map((f: { path: string }) => f.path)
    expect(paths).toContain("wiki/concepts/rag.md")
    expect(paths.some((p: string) => p.startsWith(".llm-wiki") || p.startsWith(".obsidian"))).toBe(false)

    const read = JSON.parse((await tool(token, "llm_wiki_read_file", { path: "wiki/concepts/rag.md" })).content[0].text)
    expect(read.content).toContain("# RAG")
    const hidden = await tool(token, "llm_wiki_read_file", { path: ".llm-wiki/secret.json" })
    expect(hidden.isError).toBe(true)
    const hiddenInWiki = await tool(token, "llm_wiki_read_file", { path: "wiki/.private/note.md" })
    expect(hiddenInWiki.isError).toBe(true)
    expect(paths).not.toContain("wiki/.private/note.md")
    const escape = await tool(token, "llm_wiki_read_file", { path: "../other/wiki/x.md" })
    expect(escape.isError).toBe(true)

    const created = JSON.parse((await tool(token, "llm_wiki_write_page", { path: "wiki/concepts/new.md", content: "# New\n" })).content[0].text)
    expect(created).toMatchObject({ path: "wiki/concepts/new.md", created: true, verified: true })
    const again = await tool(token, "llm_wiki_write_page", { path: "wiki/concepts/new.md", content: "# Changed\n" })
    expect(again.isError).toBe(true)
    expect(again.content[0].text).toContain("allow_overwrite")
    const over = JSON.parse((await tool(token, "llm_wiki_write_page", { path: "wiki/concepts/new.md", content: "# Changed\n", allow_overwrite: true })).content[0].text)
    expect(over.created).toBe(false)
    const outside = await tool(token, "llm_wiki_write_page", { path: "purpose.md", content: "x" })
    expect(outside.isError).toBe(true)
  })

  it("search and graph tools", async () => {
    await seedProject()
    const owner = await ownerCookie()
    await req("/api/invoke", {
      method: "POST",
      headers: { Cookie: owner, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "write_file", args: { path: "/projects/wiki/wiki/entities/openai.md", contents: "---\ntype: entity\ntitle: OpenAI\n---\nWorks on [[rag]].\n" } }),
    })
    const token = await connect({ allowWrite: false })
    await init(token)
    const search = JSON.parse((await tool(token, "llm_wiki_search", { query: "RAG", top_k: 5 })).content[0].text)
    expect(search.results[0].path).toBe("wiki/concepts/rag.md")
    expect(search.results.length).toBeLessThanOrEqual(5)
    const empty = await tool(token, "llm_wiki_search", { query: "   " })
    expect(empty.isError).toBe(true)

    const graph = JSON.parse((await tool(token, "llm_wiki_graph", {})).content[0].text)
    const ids = graph.nodes.map((n: { id: string }) => n.id)
    expect(ids).toContain("wiki/concepts/rag.md")
    expect(ids).toContain("wiki/entities/openai.md")
    expect(graph.nodes.find((n: { id: string }) => n.id === "wiki/entities/openai.md")).toMatchObject({ title: "OpenAI", type: "entity" })
    expect(graph.edges).toContainEqual({ source: "wiki/entities/openai.md", target: "wiki/concepts/rag.md" })
    const onlyEntities = JSON.parse((await tool(token, "llm_wiki_graph", { node_type: "entity", edge_scope: "filtered" })).content[0].text)
    expect(onlyEntities.nodes.map((n: { id: string }) => n.id)).toEqual(["wiki/entities/openai.md"])
    expect(onlyEntities.edges).toContainEqual({ source: "wiki/entities/openai.md", target: "wiki/concepts/rag.md" })
    const pageScope = JSON.parse((await tool(token, "llm_wiki_graph", { node_type: "entity" })).content[0].text)
    expect(pageScope.edges).toEqual([])
    const paged = JSON.parse((await tool(token, "llm_wiki_graph", { limit: 1, offset: 1 })).content[0].text)
    expect(paged.nodes.length).toBe(1)
    expect(paged.total).toBeGreaterThanOrEqual(3)
  })

  it("a read-only grant cannot write", async () => {
    await seedProject()
    const token = await connect({ allowWrite: false })
    await init(token)
    const r = await tool(token, "llm_wiki_write_page", { path: "wiki/concepts/ro.md", content: "x" })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain("read-only")
    const status = JSON.parse((await tool(token, "llm_wiki_status")).content[0].text)
    expect(status.access).toBe("read only")
  })

  it("the consent page ticks write access only when the app asked for it", async () => {
    const reg = await req("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Reader", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
    })
    const { client_id } = (await reg.json()) as { client_id: string }
    const owner = await ownerCookie()
    const page = async (scope: string) => {
      const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, state: "s", code_challenge: "x".repeat(43), code_challenge_method: "S256", scope, resource: `${ORIGIN}/mcp` })
      const html = await (await req(`/authorize?${q}`, { headers: { Cookie: owner } })).text()
      return /<input type="checkbox" name="scope" value="wiki:write"([^>]*)>/.exec(html)?.[1]
    }
    const readOnly = await page("wiki:read")
    expect(readOnly).toBeDefined()
    expect(readOnly).not.toContain("checked")
    expect(await page("wiki:read wiki:write")).toContain("checked")
  })
  it("rejects a made-up token", async () => {
    const res = await req("/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer nope:nope:nope", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
    expect(res.status).toBe(401)
  })

  it("a consent handle cannot be used without its browser cookie", async () => {
    const reg = await req("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "x", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
    })
    const { client_id } = (await reg.json()) as { client_id: string }
    const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, state: "s", code_challenge: "a".repeat(43), code_challenge_method: "S256" })
    const owner = await ownerCookie()
    const html = await (await req(`/authorize?${q}`, { headers: { Cookie: owner } })).text()
    const handle = /name="handle" value="([^"]+)"/.exec(html)![1]
    const res = await req("/authorize", {
      method: "POST",
      headers: { Origin: ORIGIN, Cookie: owner, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ handle, decision: "approve", scope: "wiki:read" }),
    })
    expect(res.status).toBe(400)
  })
})
