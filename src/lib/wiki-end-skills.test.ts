import { describe, expect, it } from "vitest"
import { buildSkillFile, skillIdFromName, STARTER_SKILLS, starterSkillFiles, WEB_SKILLS_DIR } from "./wiki-end-skills"

// A small reader for these tests. The real server reader is checked in
// web/worker/test/agent-skills.worker.test.ts ("skills made on the web Skills page").
function readBack(content: string) {
  const m = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!m) return { name: null, description: null, body: content.trim() }
  const field = (key: string) => m[1].split("\n").find((l) => l.startsWith(`${key}: `))?.slice(key.length + 2) ?? null
  return { name: field("name"), description: field("description"), body: m[2].trim() }
}

describe("skillIdFromName", () => {
  it("turns a name into a short folder name", () => {
    expect(skillIdFromName("Product Review Writer", new Set())).toBe("product-review-writer")
  })

  it("gives a Thai-only name a plain folder name", () => {
    expect(skillIdFromName("ตอบภาษาไทยแบบง่าย", new Set())).toBe("skill")
  })

  it("never reuses a folder that is already there", () => {
    expect(skillIdFromName("Notes", new Set(["notes", "notes-2"]))).toBe("notes-3")
    expect(skillIdFromName("ตรวจ", new Set(["skill"]))).toBe("skill-2")
  })

  it("matches existing folders whatever their case", () => {
    expect(skillIdFromName("Notes", new Set(["NOTES"]))).toBe("notes-2")
  })

  it("keeps folder names short", () => {
    expect(skillIdFromName("a".repeat(100), new Set()).length).toBeLessThanOrEqual(48)
  })
})

describe("buildSkillFile", () => {
  const project = "/projects/wiki"

  it("saves the skill where the web version looks for skills", () => {
    const out = buildSkillFile(project, { name: "Review Writer", description: "Writes reviews", instructions: "Write a review." }, new Set())
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.id).toBe("review-writer")
    expect(out.path).toBe(`${project}/${WEB_SKILLS_DIR}/review-writer/SKILL.md`)
  })

  it("writes a file the server reads back with the same name, description and instructions", () => {
    const out = buildSkillFile(project, { name: "ตอบภาษาไทยแบบง่าย", description: "ใช้เมื่อถามเป็นภาษาไทย", instructions: "ตอบสั้นๆ\n\nทีละขั้น" }, new Set())
    if (!out.ok) throw new Error(out.error)
    expect(readBack(out.content)).toEqual({ name: "ตอบภาษาไทยแบบง่าย", description: "ใช้เมื่อถามเป็นภาษาไทย", body: "ตอบสั้นๆ\n\nทีละขั้น" })
  })

  it("keeps a name or description that was typed over several lines on one line", () => {
    const out = buildSkillFile(project, { name: "Two\nlines", description: "first\r\nsecond", instructions: "x" }, new Set())
    if (!out.ok) throw new Error(out.error)
    expect(readBack(out.content).name).toBe("Two lines")
    expect(readBack(out.content).description).toBe("first second")
  })

  it("refuses a skill without a name, a description or instructions", () => {
    expect(buildSkillFile(project, { name: " ", description: "d", instructions: "i" }, new Set())).toEqual({ ok: false, error: "name" })
    expect(buildSkillFile(project, { name: "n", description: "  ", instructions: "i" }, new Set())).toEqual({ ok: false, error: "description" })
    expect(buildSkillFile(project, { name: "n", description: "d", instructions: "\n" }, new Set())).toEqual({ ok: false, error: "instructions" })
  })

  it("refuses a skill the server would skip because it is too big", () => {
    expect(buildSkillFile(project, { name: "n", description: "d", instructions: "ก".repeat(25_000) }, new Set())).toEqual({ ok: false, error: "too-large" })
  })

  it("does not let instructions that start with --- break the header", () => {
    const out = buildSkillFile(project, { name: "n", description: "d", instructions: "---\nname: other\n---\nbody" }, new Set())
    if (!out.ok) throw new Error(out.error)
    expect(readBack(out.content).name).toBe("n")
  })
})

describe("starter skills", () => {
  it("has three skills that the server accepts", () => {
    expect(STARTER_SKILLS).toHaveLength(3)
    const files = starterSkillFiles("/projects/wiki", new Set())
    expect(files.map((f) => f.id)).toEqual(STARTER_SKILLS.map((s) => s.id))
    for (const f of files) {
      const back = readBack(f.content)
      expect(back.description).toBeTruthy()
      expect(back.body.length).toBeGreaterThan(50)
    }
  })

  it("skips skills that are already in the wiki", () => {
    const files = starterSkillFiles("/projects/wiki", new Set([STARTER_SKILLS[0].id]))
    expect(files.map((f) => f.id)).toEqual(STARTER_SKILLS.slice(1).map((s) => s.id))
  })
})
