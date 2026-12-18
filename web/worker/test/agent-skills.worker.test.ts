// agent_list_skills / agent_load_skills (src-tauri/src/agent/skills.rs), project root only.
import { describe, expect, it } from "vitest"
import { call, fresh, P, project, put, type Stub } from "./agent-helpers"
import { buildSkillFile, STARTER_SKILLS, starterSkillFiles } from "../../../src/lib/wiki-end-skills"

const S = ".llm-wiki/skills"
const skill = (name: string | null, description: string | null, body = "Do the thing.") => {
  const fm = [name === null ? null : `name: ${name}`, description === null ? null : `description: ${description}`].filter(Boolean)
  return `---\n${fm.join("\n")}\n---\n${body}`
}
type Listed = { id: string; name: string; description: string; source: string }
type Loaded = Listed & { location: string; root: string; body: string }
const list = (s: Stub) => call<Listed[]>(s, "agent_list_skills", { projectPath: P })
const load = (s: Stub, ids: string[]) => call<Loaded[]>(s, "agent_load_skills", { projectPath: P, ids })

describe("agent_list_skills", () => {
  it("lists <id>.md and <id>/SKILL.md, sorted by id, source project", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/reviewer.md`, skill("reviewer", "Review source quality", "Check claims."))
    await put(s, `${S}/illustrator/SKILL.md`, skill("illustrator", "Draw article images", "Create image prompts."))
    expect(await list(s)).toEqual([
      { id: "illustrator", name: "illustrator", description: "Draw article images", source: "project" },
      { id: "reviewer", name: "reviewer", description: "Review source quality", source: "project" },
    ])
  })

  it("returns [] without a skills folder or project", async () => {
    const s = fresh()
    expect(await list(s)).toEqual([])
    await project(s)
    expect(await list(s)).toEqual([])
  })

  it("matches .md and SKILL.md case-insensitively", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/Reviewer.MD`, skill("reviewer", "Review"))
    await put(s, `${S}/designer/SKILL.MD`, skill("designer", "Design assets"))
    expect((await list(s)).map((x) => x.id)).toEqual(["Reviewer", "designer"])
    const [d] = await load(s, ["designer"])
    expect(d.location).toBe(`${P}/${S}/designer/SKILL.MD`)
  })

  it("uses the id as name when frontmatter has none, and the frontmatter name otherwise", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/plain.md`, skill(null, "No name here"))
    await put(s, `${S}/article.md`, skill("Article Illustrator", "Draw article images"))
    const byId = Object.fromEntries((await list(s)).map((x) => [x.id, x.name]))
    expect(byId).toEqual({ article: "Article Illustrator", plain: "plain" })
  })

  it("skips skills without description, without body, or over 64,000 bytes", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/anonymous.md`, skill("anonymous", null))
    await put(s, `${S}/blank.md`, skill("blank", "   "))
    await put(s, `${S}/empty.md`, skill("empty", "Has description", "  \n "))
    await put(s, `${S}/nofm.md`, "Just text, no frontmatter")
    const header = "---\nname: huge\ndescription: Huge\n---\n"
    await put(s, `${S}/huge.md`, header + "x".repeat(64_000 - header.length + 1))
    await put(s, `${S}/edge.md`, "---\nname: edge\ndescription: Edge\n---\n" + "y".repeat(64_000 - 37))
    expect((await list(s)).map((x) => x.id)).toEqual(["edge"])
    expect(await load(s, ["anonymous", "blank", "empty", "nofm", "huge"])).toEqual([])
  })

  it("skips hidden folders, node_modules and non-portable folder names", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/.hidden/secret/SKILL.md`, skill("secret", "Hidden"))
    await put(s, `${S}/node_modules/pkg/SKILL.md`, skill("pkg", "Package"))
    await put(s, `${S}/bad./thing/SKILL.md`, skill("thing", "Bad parent"))
    await put(s, `${S}/ok/SKILL.md`, skill("ok", "Fine"))
    expect((await list(s)).map((x) => x.id)).toEqual(["ok"])
  })

  it("finds nested skills up to 8 folders deep, not 9", async () => {
    const s = fresh()
    await project(s)
    const d7 = "a/b/c/d/e/f/g"
    await put(s, `${S}/${d7}/deep8/SKILL.md`, skill("Deep Eight", "At depth 8"))
    await put(s, `${S}/${d7}/h/deep9/SKILL.md`, skill("Deep Nine", "At depth 9"))
    await put(s, `${S}/writing/article-illustrator/SKILL.md`, skill("Article Illustrator", "Draw", "Use draw.sh after reading references."))
    expect((await list(s)).map((x) => x.id)).toEqual(["article-illustrator", "deep8"])
    const [a] = await load(s, ["article-illustrator"])
    expect(a.location).toBe(`${P}/${S}/writing/article-illustrator/SKILL.md`)
    expect(a.root).toBe(`${P}/${S}/writing/article-illustrator`)
    expect(a.body).toBe("Use draw.sh after reading references.")
    expect(await load(s, ["deep9"])).toEqual([])
  })

  it("keeps the first skill found for an id (walk order)", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/a/dup/SKILL.md`, skill("dup from a", "First"))
    await put(s, `${S}/b/dup/SKILL.md`, skill("dup from b", "Second"))
    // c/two has no description: the listing moves on to d/two (skills.rs:52).
    await put(s, `${S}/c/two/SKILL.md`, skill("two from c", null))
    await put(s, `${S}/d/two/SKILL.md`, skill("two from d", "Fourth"))
    expect(await list(s)).toEqual([
      { id: "dup", name: "dup from a", description: "First", source: "project" },
      { id: "two", name: "two from d", description: "Fourth", source: "project" },
    ])
    const loaded = await load(s, ["dup", "two"])
    // Loading takes the first candidate even when it is broken (skills.rs:139-142).
    expect(loaded.map((x) => x.name)).toEqual(["dup from a"])
  })
})

describe("agent_load_skills", () => {
  it("loads by id: sorted and de-duplicated like Rust's BTreeSet, unknown and unsafe ids skipped", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/reviewer.md`, skill("reviewer", "Review source quality", "\n  Check claims carefully.  \n"))
    await put(s, `${S}/article-illustrator/SKILL.md`, skill("article-illustrator", "Draw article images", "Use the bundled scripts when useful."))
    await put(s, `${S}/article-illustrator/references/style.md`, "# Style\nPrefer editorial illustration.")
    const loaded = await load(s, ["reviewer", "../secret", "missing", "article-illustrator", "reviewer", "con"])
    expect(loaded).toEqual([
      {
        id: "article-illustrator",
        name: "article-illustrator",
        description: "Draw article images",
        source: "project",
        location: `${P}/${S}/article-illustrator/SKILL.md`,
        root: `${P}/${S}/article-illustrator`,
        body: "Use the bundled scripts when useful.",
      },
      {
        id: "reviewer",
        name: "reviewer",
        description: "Review source quality",
        source: "project",
        location: `${P}/${S}/reviewer.md`,
        root: `${P}/${S}`,
        body: "Check claims carefully.",
      },
    ])
    expect(await load(s, [])).toEqual([])
  })

  it("reads CRLF frontmatter and a BOM", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/reviewer.md`, "﻿---\r\nname: reviewer\r\ndescription: Review source quality\r\n---\r\nCheck claims carefully.")
    const [r] = await load(s, ["reviewer"])
    expect([r.name, r.description, r.body]).toEqual(["reviewer", "Review source quality", "Check claims carefully."])
  })

  it("prefers <id>.md over <id>/SKILL.md", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/both.md`, skill("file", "From the file"))
    await put(s, `${S}/both/SKILL.md`, skill("folder", "From the folder"))
    const [b] = await load(s, ["both"])
    expect(b.name).toBe("file")
  })

  it("rejects a bad ids argument", async () => {
    const s = fresh()
    const r = (await s.invoke("agent_load_skills", { projectPath: P, ids: "reviewer" })) as { ok: boolean; error?: string }
    expect(r).toEqual({ ok: false, error: "invalid args `ids` for command `agent_load_skills`: expected a list of strings" })
  })
})

describe("skills made on the web Skills page (src/lib/wiki-end-skills.ts)", () => {
  it("lists and loads the example skills with their names, descriptions and instructions", async () => {
    const s = fresh()
    await project(s)
    for (const f of starterSkillFiles(P, new Set())) await put(s, f.path.slice(P.length + 1), f.content)
    const listed = await list(s)
    expect(listed.map((x) => x.id).sort()).toEqual(STARTER_SKILLS.map((x) => x.id).sort())
    for (const sk of STARTER_SKILLS) {
      expect(listed.find((x) => x.id === sk.id)).toMatchObject({ name: sk.name, description: sk.description, source: "project" })
    }
    const [loaded] = await load(s, [STARTER_SKILLS[0].id])
    expect(loaded.body.trim()).toBe(STARTER_SKILLS[0].instructions.trim())
  })

  it("lists a skill made with the New skill form, Thai name and all", async () => {
    const s = fresh()
    await project(s)
    const out = buildSkillFile(P, { name: "ตอบภาษาไทยแบบง่าย", description: "ใช้เมื่อ\nถามเป็นภาษาไทย", instructions: "ตอบสั้นๆ" }, new Set())
    if (!out.ok) throw new Error(out.error)
    await put(s, out.path.slice(P.length + 1), out.content)
    expect(await list(s)).toEqual([{ id: "skill", name: "ตอบภาษาไทยแบบง่าย", description: "ใช้เมื่อ ถามเป็นภาษาไทย", source: "project" }])
  })
})

describe("agent_list_skills: reference pages are not skills (wiki-end)", () => {
  it("does not list .md files that sit inside a skill folder, even with a description", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/wix-app/SKILL.md`, skill("wix-app", "Build Wix apps"))
    await put(s, `${S}/wix-app/references/how-to-code-a-store.md`, skill("how-to-code-a-store", "Recipe for a store"))
    await put(s, `${S}/wix-app/notes.md`, skill("notes", "Notes next to SKILL.md"))
    // Loose .md skills outside any skill folder still count, as before.
    await put(s, `${S}/reviewer.md`, skill("reviewer", "Review source quality"))
    await put(s, `${S}/team/helper.md`, skill("helper", "A loose skill in a plain folder"))
    expect((await list(s)).map((x) => x.id)).toEqual(["helper", "reviewer", "wix-app"])
    expect(await load(s, ["how-to-code-a-store", "notes"])).toEqual([])
  })

  it("still finds a SKILL.md nested inside another skill folder", async () => {
    const s = fresh()
    await project(s)
    await put(s, `${S}/pack/SKILL.md`, skill("pack", "A pack"))
    await put(s, `${S}/pack/skills/inner/SKILL.md`, skill("inner", "An inner skill"))
    expect((await list(s)).map((x) => x.id)).toEqual(["inner", "pack"])
  })
})
