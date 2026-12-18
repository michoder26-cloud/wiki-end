// PUT /api/skill-upload: lets the owner's own computer copy a skills folder into
// <project>/.llm-wiki/skills with a secret upload key (SKILL_UPLOAD_TOKEN),
// without a browser session. The key below is a fake test value from
// vitest.worker.config.ts.
import { exports } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

const ORIGIN = "https://wiki.test"
const KEY = "test-upload-key-0123456789abcdefghijklmnop"
let ip = 0
const freshIp = () => `192.0.2.${++ip}`

function put(path: string, body: string | Uint8Array, key: string | null = KEY, query = "", addr = "198.51.100.7"): Promise<Response> {
  const headers = new Headers({ "CF-Connecting-IP": addr })
  if (key !== null) headers.set("Authorization", `Bearer ${key}`)
  const q = `?path=${encodeURIComponent(path)}${query}`
  return exports.default.fetch(new Request(`${ORIGIN}/api/skill-upload${q}`, { method: "PUT", headers, body }))
}

async function readSkill(rel: string, project = "wiki"): Promise<string | null> {
  const res = await exports.default.fetch(
    new Request(`${ORIGIN}/api/skill-upload?path=${encodeURIComponent(rel)}&project=${project}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${KEY}`, "CF-Connecting-IP": "198.51.100.7" },
    }),
  )
  return res.status === 200 ? res.text() : null
}

describe("skill upload with the upload key", () => {
  it("stores a file under .llm-wiki/skills and creates its folders", async () => {
    const res = await put("my-skill/SKILL.md", "---\nname: my-skill\n---\nHello")
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, path: "/projects/wiki/.llm-wiki/skills/my-skill/SKILL.md" })
    expect(await readSkill("my-skill/SKILL.md")).toContain("Hello")
  })

  it("overwrites the same file on a second upload", async () => {
    await put("over/SKILL.md", "one")
    await put("over/SKILL.md", "two")
    expect(await readSkill("over/SKILL.md")).toBe("two")
  })

  it("stores deep files and binary bytes as they are", async () => {
    const bytes = new Uint8Array([0, 255, 1, 254])
    expect((await put("deep/a/b/c.bin", bytes)).status).toBe(200)
  })

  it("can target another project by name", async () => {
    expect((await put("p/SKILL.md", "x", KEY, "&project=notes")).status).toBe(200)
    expect(await readSkill("p/SKILL.md", "notes")).toBe("x")
  })

  it("refuses a missing or wrong key", async () => {
    expect((await put("x/SKILL.md", "x", null, "", freshIp())).status).toBe(401)
    expect((await put("x/SKILL.md", "x", "wrong-key-wrong-key-wrong-key-wrong", "", freshIp())).status).toBe(401)
  })

  it("stops guessing after many wrong keys from one address", async () => {
    const addr = freshIp()
    let last = 0
    for (let i = 0; i < 30; i++) last = (await put("x/SKILL.md", "x", `bad-${i}-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`, "", addr)).status
    expect(last).toBe(429)
    // Even the right key is refused from that address for a while.
    expect((await put("x/SKILL.md", "x", KEY, "", addr)).status).toBe(429)
  })

  it.each([
    "../escape.md",
    "a/../../escape.md",
    "/abs/SKILL.md",
    "a\\b.md",
    ".hidden/SKILL.md",
    "a/.git/config",
    "",
    "a//b.md",
    "a/./b.md",
  ])("refuses the unsafe path %j", async (p) => {
    expect((await put(p, "x")).status).toBe(400)
  })

  it("refuses a bad project name", async () => {
    expect((await put("a/SKILL.md", "x", KEY, "&project=../etc")).status).toBe(400)
  })

  it("only allows PUT, GET and DELETE", async () => {
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/api/skill-upload?path=a/SKILL.md`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` } }),
    )
    expect(res.status).toBe(405)
  })
})

describe("skill upload: DELETE removes files the computer no longer has", () => {
  function del(path: string, key: string | null = KEY, addr = "198.51.100.7"): Promise<Response> {
    const headers = new Headers({ "CF-Connecting-IP": addr })
    if (key !== null) headers.set("Authorization", `Bearer ${key}`)
    return exports.default.fetch(new Request(`${ORIGIN}/api/skill-upload?path=${encodeURIComponent(path)}`, { method: "DELETE", headers }))
  }

  it("deletes a file and the folders it leaves empty, but not the skills folder", async () => {
    await put("gone/references/a.md", "a")
    await put("gone/SKILL.md", "s")
    expect((await del("gone/references/a.md")).status).toBe(200)
    expect(await readSkill("gone/references/a.md")).toBeNull()
    expect(await readSkill("gone/SKILL.md")).toBe("s")
    expect((await del("gone/SKILL.md")).status).toBe(200)
    // The skills folder itself is still there for the next upload.
    expect((await put("again/SKILL.md", "x")).status).toBe(200)
  })

  it("answers 404 for a file that is not there, and refuses a wrong key or a folder path", async () => {
    expect((await del("never/SKILL.md")).status).toBe(404)
    expect((await del("x/SKILL.md", "wrong-key-wrong-key-wrong-key-wrong", freshIp())).status).toBe(401)
    await put("folder/SKILL.md", "x")
    expect((await del("folder")).status).toBe(400)
    expect((await del("../escape.md")).status).toBe(400)
  })
})
