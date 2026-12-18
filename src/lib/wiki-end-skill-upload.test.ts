import { describe, expect, it } from "vitest"
import { bytesToBase64, MAX_UPLOAD_FILE_BYTES, planSkillFolderUpload, runWithLimit } from "./wiki-end-skill-upload"

const P = "/projects/wiki"
const f = (relativePath: string, size = 10) => ({ relativePath, size })
const targets = (files: { relativePath: string; size: number }[]) =>
  planSkillFolderUpload(P, files).items.map((i) => i.path)

describe("planSkillFolderUpload", () => {
  it("drops the picked folder's own name so each skill lands in .llm-wiki/skills", () => {
    const plan = planSkillFolderUpload(P, [f("skills/seo/SKILL.md"), f("skills/seo/refs/a.md"), f("skills/tdd/SKILL.md")])
    expect(plan.items.map((i) => i.path)).toEqual([
      `${P}/.llm-wiki/skills/seo/SKILL.md`,
      `${P}/.llm-wiki/skills/seo/refs/a.md`,
      `${P}/.llm-wiki/skills/tdd/SKILL.md`,
    ])
    expect(plan.skills).toBe(2)
    expect(plan.skipped).toBe(0)
  })

  it("keeps the folder name when the picked folder is itself one skill", () => {
    const plan = planSkillFolderUpload(P, [f("seo/SKILL.md"), f("seo/scripts/run.py")])
    expect(plan.items.map((i) => i.path)).toEqual([
      `${P}/.llm-wiki/skills/seo/SKILL.md`,
      `${P}/.llm-wiki/skills/seo/scripts/run.py`,
    ])
    expect(plan.skills).toBe(1)
  })

  it("keeps the index of each picked file so the right bytes are sent", () => {
    const plan = planSkillFolderUpload(P, [f("s/a/node_modules/x.js"), f("s/a/SKILL.md")])
    expect(plan.items).toEqual([{ index: 1, path: `${P}/.llm-wiki/skills/a/SKILL.md`, skill: "a" }])
  })

  it("skips tool folders and hidden folders or files", () => {
    const skipped = [
      "s/a/node_modules/x.js",
      "s/a/.git/HEAD",
      "s/a/__pycache__/m.py",
      "s/a/.venv/bin/python",
      "s/a/venv/lib/x.py",
      "s/a/ms-playwright/chrome.txt",
      "s/a/.env",
      "s/.hidden/SKILL.md",
    ]
    const plan = planSkillFolderUpload(P, skipped.map((p) => f(p)))
    expect(plan.items).toEqual([])
    expect(plan.skipped).toBe(skipped.length)
    expect(plan.skills).toBe(0)
  })

  it("skips program and media files by extension, any case", () => {
    const names = ["a.dll", "a.EXE", "a.pak", "a.dat", "a.bin", "a.so", "a.dylib", "a.zip", "a.mp4", "a.MOV", "a.wav", "a.mp3", "a.ttf", "a.otf", "a.woff", "a.woff2", "a.pyc"]
    const plan = planSkillFolderUpload(P, names.map((n) => f(`s/a/${n}`)))
    expect(plan.items).toEqual([])
    expect(plan.skipped).toBe(names.length)
  })

  it("keeps text, scripts and images", () => {
    const names = ["SKILL.md", "x.js", "x.py", "x.json", "x.png", "x.svg", "x.sh", "LICENSE"]
    expect(targets(names.map((n) => f(`s/a/${n}`)))).toHaveLength(names.length)
  })

  it("skips files over 25 MB but keeps one of exactly 25 MB", () => {
    const plan = planSkillFolderUpload(P, [f("s/a/big.png", MAX_UPLOAD_FILE_BYTES + 1), f("s/a/ok.png", MAX_UPLOAD_FILE_BYTES)])
    expect(plan.items.map((i) => i.path)).toEqual([`${P}/.llm-wiki/skills/a/ok.png`])
    expect(plan.skipped).toBe(1)
  })

  it("skips files with no folder in their path and empty or unsafe parts", () => {
    const plan = planSkillFolderUpload(P, [f("loose.md"), f(""), f("s/a/../b.md"), f("s//a/SKILL.md")])
    expect(plan.items.map((i) => i.path)).toEqual([`${P}/.llm-wiki/skills/a/SKILL.md`])
    expect(plan.skipped).toBe(3)
  })

  it("reads Windows-style separators", () => {
    expect(targets([f("skills\\seo\\SKILL.md")])).toEqual([`${P}/.llm-wiki/skills/seo/SKILL.md`])
  })

  it("does not count a loose file at the top as a skill", () => {
    const plan = planSkillFolderUpload(P, [f("skills/README.md"), f("skills/seo/SKILL.md")])
    expect(plan.items.map((i) => i.path)).toEqual([`${P}/.llm-wiki/skills/README.md`, `${P}/.llm-wiki/skills/seo/SKILL.md`])
    expect(plan.skills).toBe(1)
  })

  it("handles an empty pick", () => {
    expect(planSkillFolderUpload(P, [])).toEqual({ items: [], skipped: 0, skills: 0 })
  })
})

describe("runWithLimit", () => {
  it("never runs more than the limit at once and finishes every item", async () => {
    let running = 0
    let peak = 0
    const done: number[] = []
    const result = await runWithLimit(
      Array.from({ length: 20 }, (_, i) => i),
      6,
      async (n) => {
        running++
        peak = Math.max(peak, running)
        await new Promise((r) => setTimeout(r, n % 3))
        running--
      },
      (count) => done.push(count),
    )
    expect(peak).toBeLessThanOrEqual(6)
    expect(peak).toBeGreaterThan(1)
    expect(result.ok).toBe(20)
    expect(result.errors).toEqual([])
    expect(done[done.length - 1]).toBe(20)
    expect(done).toHaveLength(20)
  })

  it("keeps going after a failure and reports each error as text", async () => {
    const result = await runWithLimit([1, 2, 3, 4], 2, async (n) => {
      if (n === 2) throw new Error("boom")
      if (n === 3) throw "bare string"
    })
    expect(result.ok).toBe(2)
    expect(result.errors).toEqual([
      { item: 2, error: "boom" },
      { item: 3, error: "bare string" },
    ])
  })

  it("handles no items", async () => {
    expect(await runWithLimit([], 6, async () => {})).toEqual({ ok: 0, errors: [] })
  })
})

describe("bytesToBase64", () => {
  it("encodes bytes unchanged, including large inputs", () => {
    expect(bytesToBase64(new Uint8Array([0, 255, 104, 105]))).toBe("AP9oaQ==")
    const big = new Uint8Array(100_000).map((_, i) => i % 256)
    const back = Uint8Array.from(atob(bytesToBase64(big)), (c) => c.charCodeAt(0))
    expect(back).toEqual(big)
  })
})
