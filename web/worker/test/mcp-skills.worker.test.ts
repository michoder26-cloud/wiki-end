// MCP skill tools: the wiki as a skill library for any AI app (wiki-end only).
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"
import { call, type Stub } from "./agent-helpers"

const P = "/projects/wiki"
const S = `${P}/.llm-wiki/skills`
const READ = ["wiki:read"]

const fresh = (): Stub => env.WIKI.getByName(`skills-${crypto.randomUUID()}`) as unknown as Stub
const skill = (name: string, description: string, body = "Do the thing.") => `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`

async function seed(s: Stub) {
  await call(s, "write_file", { path: `${P}/schema.md`, contents: "# Schema\n" })
  await call(s, "create_directory", { path: `${P}/wiki` })
  await call(s, "write_file", { path: `${S}/seo-audit/SKILL.md`, contents: skill("seo-audit", "Full SEO audit of a website", "Check titles.") })
  await call(s, "write_file", { path: `${S}/seo-audit/references/checklist.md`, contents: "# Checklist\n- titles\n" })
  await call(s, "write_file", { path: `${S}/seo-audit/scripts/run.py`, contents: "print('hi')\n" })
  await call(s, "write_file", { path: `${S}/impeccable/SKILL.md`, contents: skill("impeccable", "Design web pages with craft", "Look at the page.") })
  await call(s, "write_file", { path: `${S}/debug-mantra/SKILL.md`, contents: skill("debug-mantra", "Find the root cause of a bug") })
  await call(s, "write_file_base64", { path: `${S}/impeccable/logo.png`, base64: btoa("\x89PNG\r\n\x1a\n\x00\x00") })
  await call(s, "write_file", {
    path: `${S}/bundles.json`,
    contents: JSON.stringify({
      bundles: [
        { id: "web", label: "Web page / design", keywords: ["หน้าเว็บ", "design", "ui"], skills: ["impeccable", "missing-skill"] },
        { id: "bug", label: "Fix a bug", keywords: ["พัง", "bug"], skills: ["debug-mantra"] },
        { id: "seo", label: "SEO", keywords: ["seo"], skills: ["seo-audit"] },
      ],
    }),
  })
}

async function run<T = any>(s: Stub, toolName: string, args: Record<string, unknown> = {}, scopes = READ): Promise<T> {
  const r = await s.mcpTool(toolName, args, scopes)
  expect(r.isError, r.text).toBe(false)
  return JSON.parse(r.text) as T
}
async function runFails(s: Stub, toolName: string, args: Record<string, unknown> = {}, scopes = READ): Promise<string> {
  const r = await s.mcpTool(toolName, args, scopes)
  expect(r.isError, `expected ${toolName} to fail: ${r.text}`).toBe(true)
  return r.text
}

describe("skills_search", () => {
  it("lists every skill with an empty query, sorted by id", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skills_search", {})
    expect(r.total).toBe(3)
    expect(r.skills.map((x: any) => x.id)).toEqual(["debug-mantra", "impeccable", "seo-audit"])
    expect(r.skills[0]).toEqual({ id: "debug-mantra", name: "debug-mantra", description: "Find the root cause of a bug" })
  })

  it("ranks by words in id, name and description", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skills_search", { query: "seo audit website" })
    expect(r.skills[0].id).toBe("seo-audit")
    expect(r.skills.map((x: any) => x.id)).not.toContain("debug-mantra")
  })

  it("respects top_k and works with no skills folder", async () => {
    const s = fresh()
    await seed(s)
    expect((await run(s, "skills_search", { top_k: 1 })).skills).toHaveLength(1)
    const empty = fresh()
    await call(empty, "write_file", { path: `${P}/schema.md`, contents: "# Schema\n" })
    await call(empty, "create_directory", { path: `${P}/wiki` })
    expect(await run(empty, "skills_search", {})).toMatchObject({ total: 0, skills: [] })
  })

  it("needs read access", async () => {
    const s = fresh()
    await seed(s)
    await runFails(s, "skills_search", {}, [])
  })
})

describe("skill_get", () => {
  it("returns SKILL.md and the list of the skill's other files", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skill_get", { id: "seo-audit" })
    expect(r.id).toBe("seo-audit")
    expect(r.description).toBe("Full SEO audit of a website")
    expect(r.content).toContain("Check titles.")
    expect(r.files.map((f: any) => f.path)).toEqual(["references/checklist.md", "scripts/run.py"])
  })

  it("refuses unknown and unsafe ids", async () => {
    const s = fresh()
    await seed(s)
    expect(await runFails(s, "skill_get", { id: "nope" })).toContain("No skill")
    await runFails(s, "skill_get", { id: "../wiki" })
    await runFails(s, "skill_get", {})
  })
})

describe("skill_file", () => {
  it("reads a text file inside the skill folder", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skill_file", { id: "seo-audit", path: "references/checklist.md" })
    expect(r.content).toBe("# Checklist\n- titles\n")
  })

  it("returns binary files as base64", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skill_file", { id: "impeccable", path: "logo.png" })
    expect(r.encoding).toBe("base64")
    expect(atob(r.content).startsWith("\x89PNG")).toBe(true)
  })

  it("never leaves the skill folder", async () => {
    const s = fresh()
    await seed(s)
    for (const path of ["../impeccable/SKILL.md", "/projects/wiki/schema.md", "../../schema.md", "missing.md", ""]) {
      await runFails(s, "skill_file", { id: "seo-audit", path })
    }
  })
})

describe("skills_for_task", () => {
  it("returns every bundle the task matches, with the skills that exist", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skills_for_task", { task: "ปุ่มบนหน้าเว็บพัง" })
    expect(r.bundles.map((b: any) => b.id)).toEqual(["web", "bug"])
    expect(r.skills.map((x: any) => x.id)).toEqual(["impeccable", "debug-mantra"])
    expect(r.missing).toEqual(["missing-skill"])
    expect(r.instructions).toContain("every")
  })

  it("matches English keywords as whole words only", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skills_for_task", { task: "build the guide" })
    expect(r.bundles).toEqual([])
  })

  it("falls back to search when no bundle matches or there is no bundles file", async () => {
    const s = fresh()
    await seed(s)
    const r = await run(s, "skills_for_task", { task: "root cause analysis" })
    expect(r.bundles).toEqual([])
    expect(r.skills.map((x: any) => x.id)).toContain("debug-mantra")
    await runFails(s, "skills_for_task", {})
  })
})
