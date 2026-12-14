// agent_tool write tools (wiki.write_page, workspace.write_file/append_file) and
// skill.read_file (src-tauri/src/agent/tools.rs, runtime.rs:2498-2768).
import { describe, expect, it } from "vitest"
import { call, fresh, P, project, put, putBytes, tool, toolFails, type Stub } from "./agent-helpers"

type HistoryEntry = { author: string; tool: string; content: string }
const history = (s: Stub, rel: string) => call<HistoryEntry[]>(s, "list_file_history", { projectPath: P, filePath: `${P}/${rel}` })
const changes = async (s: Stub) =>
  (await call<{ changes: { path: string; kind: string }[] }>(s, "get_external_changes", { projectPath: P, since: 0 })).changes.map((c) => [c.path, c.kind])
const read = (s: Stub, rel: string) => call<string>(s, "read_file", { path: `${P}/${rel}` })
const TWO_MB = 2 * 1024 * 1024

describe("wiki.write_page", () => {
  it("creates a page: reference output, file history, change log", async () => {
    const s = fresh()
    await project(s, { history: true })
    const out = await tool(s, "wiki.write_page", { path: "wiki/queries/new-page.md", content: "---\ntitle: New Page\n---\n# New Page\n\nBody text." })
    expect(out).toEqual({
      title: "New Page",
      path: "wiki/queries/new-page.md",
      kind: "wiki",
      snippet: "# New Page Body text.",
      existedBefore: false,
    })
    expect(await read(s, "wiki/queries/new-page.md")).toContain("Body text.")
    expect((await history(s, "wiki/queries/new-page.md")).map((e) => [e.author, e.tool])).toEqual([["agent", "wiki.write_page"]])
    expect(await changes(s)).toEqual([["wiki/queries/new-page.md", "created"]])
  })

  it("title falls back to the file stem; snippet is cut at 500 chars", async () => {
    const s = fresh()
    await project(s)
    const out = await tool<{ title: string; snippet: string }>(s, "wiki.write_page", { path: "wiki/my-new-note.md", content: "z".repeat(600) })
    expect(out.title).toBe("my new note")
    expect(out.snippet).toBe("z".repeat(500) + "...")
    const blank = await tool(s, "wiki.write_page", { path: "wiki/blank.md", content: "\n---\n" })
    expect(blank).not.toHaveProperty("snippet")
  })

  it("refuses to overwrite unless allowOverwrite (or allow_overwrite) is true", async () => {
    const s = fresh()
    await project(s, { history: true })
    await put(s, "wiki/page.md", "# Original")
    expect(await toolFails(s, "wiki.write_page", { path: "wiki/page.md", content: "# Replaced" })).toBe(
      "wiki.write_page refuses to overwrite an existing page without allowOverwrite=true",
    )
    expect(await toolFails(s, "wiki.write_page", { path: "wiki/page.md", content: "# Replaced", allowOverwrite: "yes" })).toContain("refuses to overwrite")
    expect(await read(s, "wiki/page.md")).toBe("# Original")
    const out = await tool(s, "wiki.write_page", { path: "wiki/page.md", content: "# Replaced", allowOverwrite: true })
    expect(out).toEqual({ title: "Replaced", path: "wiki/page.md", kind: "wiki", snippet: "# Replaced", existedBefore: true, previousContent: "# Original" })
    const again = await tool<{ title: string }>(s, "wiki.write_page", { path: "wiki/page.md", content: "# Third", allow_overwrite: true })
    expect(again.title).toBe("Third")
    expect((await history(s, "wiki/page.md")).map((e) => [e.author, e.tool, e.content])).toEqual([
      ["agent", "wiki.write_page", "# Third"],
      ["agent", "wiki.write_page", "# Replaced"],
      ["human", "ui.write_file", "# Original"],
    ])
    expect(await changes(s)).toEqual([
      ["wiki/page.md", "modified"],
      ["wiki/page.md", "modified"],
    ])
  })

  it("rejects paths that escape, are hidden, or are not wiki Markdown", async () => {
    const s = fresh()
    await project(s)
    const cases: [string, string][] = [
      ["../secret.md", "wiki.write_page path must be a Markdown file under wiki/"],
      ["wiki/../../other/wiki/x.md", "wiki.write_page cannot write hidden paths"],
      ["/wiki/absolute.md", "wiki.write_page path must stay inside the project"],
      ["/projects/p/wiki/abs.md", "wiki.write_page path must stay inside the project"],
      ["raw/sources/a.md", "wiki.write_page path must be a Markdown file under wiki/"],
      ["agent-workspace/a.md", "wiki.write_page path must be a Markdown file under wiki/"],
      ["wiki/a.txt", "wiki.write_page path must be a Markdown file under wiki/"],
      ["wiki/.hidden/a.md", "wiki.write_page cannot write hidden paths"],
      ["wiki/con.md", "wiki.write_page path uses a Windows reserved device name"],
      ["wiki/a?b.md", "wiki.write_page path contains characters that are invalid on Windows"],
      ["wiki/topic./a.md", "wiki.write_page path contains a segment ending with a space or dot, which is not portable to Windows"],
    ]
    for (const [path, msg] of cases) expect(await toolFails(s, "wiki.write_page", { path, content: "# A" }), path).toBe(msg)
    expect(await call(s, "file_exists", { path: "/projects/other/wiki/x.md" })).toBe(false)
    expect(await call(s, "file_exists", { path: `${P}/wiki/a.txt` })).toBe(false)
  })

  it("caps content at 2 MB of UTF-8 and needs path, content and a project", async () => {
    const s = fresh()
    await project(s)
    expect(await toolFails(s, "wiki.write_page", { path: "wiki/huge.md", content: "x".repeat(TWO_MB + 1) })).toBe("wiki.write_page content is too large")
    // 699,051 three-byte characters are fewer than 2 MB chars but more than 2 MB bytes.
    expect(await toolFails(s, "wiki.write_page", { path: "wiki/cjk.md", content: "煤".repeat(699_051) })).toBe("wiki.write_page content is too large")
    expect(await tool(s, "wiki.write_page", { path: "wiki/edge.md", content: "x".repeat(TWO_MB) })).toMatchObject({ path: "wiki/edge.md" })
    expect(await toolFails(s, "wiki.write_page", { content: "# A" })).toBe("wiki.write_page requires path")
    expect(await toolFails(s, "wiki.write_page", { path: "wiki/a.md" })).toBe("wiki.write_page requires content")
    const t = fresh()
    expect(await toolFails(t, "wiki.write_page", { path: "wiki/a.md", content: "# A" })).toBe(
      "Failed to resolve project path: No such file or directory (os error 2)",
    )
  })

  it("does not write over a folder", async () => {
    const s = fresh()
    await project(s)
    await call(s, "create_directory", { path: `${P}/wiki/dir.md` })
    expect(await toolFails(s, "wiki.write_page", { path: "wiki/dir.md", content: "# A", allowOverwrite: true })).toBe(
      "Failed to replace wiki page: Is a directory (os error 21)",
    )
  })
})

describe("workspace.write_file / workspace.append_file", () => {
  it("writes under agent-workspace with history and the change log", async () => {
    const s = fresh()
    await project(s, { history: true })
    const out = await tool(s, "workspace.write_file", { path: "cover-image/cover.svg", content: "<svg>煤</svg>" })
    expect(out).toEqual({ path: "agent-workspace/cover-image/cover.svg", bytes: 14, existedBefore: false })
    const raw = await call<{ base64: string }>(s, "read_file_as_base64", { path: `${P}/agent-workspace/cover-image/cover.svg` })
    expect(new TextDecoder().decode(Uint8Array.from(atob(raw.base64), (c) => c.charCodeAt(0)))).toBe("<svg>煤</svg>")
    const again = await tool(s, "workspace.write_file", { path: "cover-image/cover.svg", content: "<svg/>" })
    expect(again).toEqual({ path: "agent-workspace/cover-image/cover.svg", bytes: 6, existedBefore: true, previousContent: "<svg>煤</svg>" })
    expect((await history(s, "agent-workspace/cover-image/cover.svg")).map((e) => [e.author, e.tool])).toEqual([
      ["agent", "workspace.write_file"],
      ["agent", "workspace.write_file"],
    ])
    expect(await changes(s)).toEqual([
      ["agent-workspace/cover-image/cover.svg", "created"],
      ["agent-workspace/cover-image/cover.svg", "modified"],
    ])
  })

  it("appends, reporting the whole file size", async () => {
    const s = fresh()
    await project(s, { history: true })
    await tool(s, "workspace.write_file", { path: "ppt/index.html", content: "<html>" })
    const out = await tool(s, "workspace.append_file", { path: "ppt/index.html", content: "</html>" })
    expect(out).toEqual({ path: "agent-workspace/ppt/index.html", bytes: 13, existedBefore: true, previousContent: "<html>" })
    expect(await read(s, "agent-workspace/ppt/index.html")).toBe("<html></html>")
    const created = await tool(s, "workspace.append_file", { path: "log.txt", content: "one" })
    expect(created).toEqual({ path: "agent-workspace/log.txt", bytes: 3, existedBefore: false })
    expect((await history(s, "agent-workspace/ppt/index.html")).map((e) => [e.tool, e.content])).toEqual([
      ["workspace.append_file", "<html></html>"],
      ["workspace.write_file", "<html>"],
    ])
  })

  it("keeps previousContent only up to 512 KB", async () => {
    const s = fresh()
    await project(s)
    await tool(s, "workspace.write_file", { path: "big.txt", content: "x".repeat(512 * 1024 + 1) })
    expect(await tool(s, "workspace.write_file", { path: "big.txt", content: "y" })).toEqual({ path: "agent-workspace/big.txt", bytes: 1, existedBefore: true })
    await tool(s, "workspace.write_file", { path: "edge.txt", content: "x".repeat(512 * 1024) })
    const edge = await tool<{ previousContent?: string }>(s, "workspace.write_file", { path: "edge.txt", content: "y" })
    expect(edge.previousContent).toHaveLength(512 * 1024)
  })

  it("refuses wiki/, raw/, hidden, escaping and non-portable paths", async () => {
    const s = fresh()
    await project(s)
    const rel = (t: string) => `${t} path must be a relative file under agent-workspace`
    for (const t of ["workspace.write_file", "workspace.append_file"]) {
      for (const path of ["../escape.txt", "a/../../escape.txt", "wiki/page.md", "WIKI/page.md", "raw/sources/x.txt", ".hidden/file.txt", "a/.git/config"]) {
        expect(await toolFails(s, t, { path, content: "x" }), `${t} ${path}`).toBe(rel(t))
      }
      expect(await toolFails(s, t, { path: "cover./file.txt", content: "x" })).toBe(
        `${t} path contains a segment ending with a space or dot, which is not portable to Windows`,
      )
      expect(await toolFails(s, t, { path: "x/a:b.txt", content: "x" })).toBe(`${t} path contains characters that are invalid on Windows`)
      // A drive prefix is Component::Prefix, as on Windows.
      expect(await toolFails(s, t, { path: "C:/x.txt", content: "x" })).toBe(`${t} path must stay inside agent-workspace`)
      expect(await toolFails(s, t, { path: "x.txt", content: "x".repeat(TWO_MB + 1) })).toBe(`${t} content is too large`)
      expect(await toolFails(s, t, { content: "x" })).toBe(`${t} requires path`)
      expect(await toolFails(s, t, { path: "x.txt" })).toBe(`${t} requires content`)
    }
    expect(await call(s, "file_exists", { path: "/projects/escape.txt" })).toBe(false)
    expect(await call(s, "file_exists", { path: `${P}/wiki/page.md` })).toBe(false)
    expect(await call(s, "file_exists", { path: `${P}/escape.txt` })).toBe(false)
  })

  it("strips a leading slash like Rust and needs an existing project", async () => {
    const s = fresh()
    await project(s)
    expect(await tool(s, "workspace.write_file", { path: "/notes/a.md", content: "a" })).toEqual({ path: "agent-workspace/notes/a.md", bytes: 1, existedBefore: false })
    const t = fresh()
    expect(await toolFails(t, "workspace.write_file", { path: "a.txt", content: "a" })).toBe("workspace.write_file project directory is not available")
    expect(await toolFails(t, "workspace.append_file", { path: "a.txt", content: "a" })).toBe("workspace.append_file project directory is not available")
  })

  it("reports a folder in the way", async () => {
    const s = fresh()
    await project(s)
    await call(s, "create_directory", { path: `${P}/agent-workspace/out.txt` })
    expect(await toolFails(s, "workspace.write_file", { path: "out.txt", content: "x" })).toBe("workspace.write_file failed: Is a directory (os error 21)")
    expect(await toolFails(s, "workspace.append_file", { path: "out.txt", content: "x" })).toBe("workspace.append_file failed: Is a directory (os error 21)")
    await put(s, "agent-workspace/file", "x")
    expect(await toolFails(s, "workspace.write_file", { path: "file/inner.txt", content: "x" })).toBe(
      "workspace.write_file failed to create directory: Not a directory (os error 20)",
    )
  })
})

describe("skill.read_file", () => {
  const S = ".llm-wiki/skills"
  const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} skill\n---\nUse references lazily.`
  async function seed(s: Stub) {
    await project(s)
    await put(s, `${S}/baoyu-cover-image/SKILL.md`, skill("baoyu-cover-image"))
    await put(s, `${S}/baoyu-cover-image/references/types.md`, "type guide")
    await put(s, `${S}/other-skill/SKILL.md`, skill("other-skill"))
    await put(s, `${S}/three/SKILL.md`, skill("three"))
    await put(s, `${S}/three/foo.md`, "wrong")
    await put(s, `${S}/baoyu-cover-image/three/foo.md`, "right")
  }
  const read = (s: Stub, input: Record<string, unknown>, skillIds: string[]) => tool<{ skill: string; path: string; content: string }>(s, "skill.read_file", input, { skillIds })
  const readFails = (s: Stub, input: Record<string, unknown>, skillIds: string[]) => toolFails(s, "skill.read_file", input, { skillIds })

  it("reads a relative file of the only active skill", async () => {
    const s = fresh()
    await seed(s)
    expect(await read(s, { path: "references/types.md" }, ["baoyu-cover-image"])).toEqual({
      skill: "baoyu-cover-image",
      path: "references/types.md",
      content: "type guide",
    })
  })

  it("resolves prefixed, colon, suffix and absolute paths with several skills", async () => {
    const s = fresh()
    await seed(s)
    const ids = ["baoyu-cover-image", "other-skill"]
    expect(await read(s, { path: "baoyu-cover-image/references/types.md" }, ids)).toMatchObject({ path: "references/types.md", content: "type guide" })
    expect(await read(s, { path: "baoyu-cover-image:references/types.md" }, ids)).toMatchObject({ path: "references/types.md" })
    expect(await read(s, { skill: "baoyu-cover-image", path: "baoyu-cover-image:references/types.md" }, ids)).toMatchObject({ path: "references/types.md" })
    expect(await read(s, { path: "references/types.md" }, ids)).toMatchObject({ skill: "baoyu-cover-image" })
    expect(await read(s, { path: "cover-image/SKILL.md" }, ids)).toMatchObject({ skill: "baoyu-cover-image", path: "SKILL.md" })
    expect(await read(s, { path: `${P}/${S}/baoyu-cover-image/references/types.md` }, ids)).toMatchObject({
      skill: "baoyu-cover-image",
      path: "references/types.md",
    })
  })

  it("prefers an existing relative path before a skill prefix", async () => {
    const s = fresh()
    await seed(s)
    expect(await read(s, { path: "three/foo.md" }, ["three", "baoyu-cover-image"])).toMatchObject({ skill: "baoyu-cover-image", content: "right" })
  })

  it("rejects reads without active skills, ambiguous or unknown skills, and mismatched prefixes", async () => {
    const s = fresh()
    await seed(s)
    expect(await readFails(s, { path: "SKILL.md" }, [])).toBe("skill.read_file requires an active skill")
    expect(await readFails(s, { path: "SKILL.md" }, ["missing-skill"])).toBe("skill.read_file requires an active skill")
    expect(await readFails(s, { path: " " }, ["three"])).toBe("skill.read_file requires path")
    expect(await readFails(s, { path: "SKILL.md" }, ["three", "other-skill"])).toBe("skill.read_file path is ambiguous: SKILL.md")
    expect(await readFails(s, { path: "nothing.md" }, ["three", "other-skill"])).toBe("skill.read_file requires skill when multiple skills are active")
    expect(await readFails(s, { skill: "nope", path: "SKILL.md" }, ["three"])).toBe("Active skill not found: nope")
    expect(await readFails(s, { skill: "three", path: "other-skill/SKILL.md" }, ["three", "other-skill"])).toBe(
      "skill.read_file path prefix does not match requested skill",
    )
  })

  it("stays inside the skill folder", async () => {
    const s = fresh()
    await seed(s)
    await put(s, "wiki/secret.md", "secret")
    const unsafe = "skill.read_file path must be a safe relative path inside the skill directory"
    expect(await readFails(s, { path: "../other-skill/SKILL.md" }, ["three"])).toBe(unsafe)
    expect(await readFails(s, { path: "../../../../wiki/secret.md" }, ["three"])).toBe(unsafe)
    expect(await readFails(s, { path: `${P}/wiki/secret.md` }, ["three"])).toBe(unsafe)
    expect(await readFails(s, { skill: "three", path: `${P}/wiki/secret.md` }, ["three"])).toBe("skill.read_file absolute path does not belong to requested skill")
    expect(await readFails(s, { path: "/etc/passwd" }, ["three"])).toBe("Failed to resolve skill file: No such file or directory (os error 2)")
  })

  it("reports missing files, folders, oversize and non-UTF-8", async () => {
    const s = fresh()
    await seed(s)
    await put(s, `${S}/three/big.md`, "x".repeat(256 * 1024 + 1))
    await put(s, `${S}/three/edge.md`, "x".repeat(256 * 1024))
    await putBytes(s, `${S}/three/bin.dat`, new Uint8Array([0xff, 0xfe]))
    await call(s, "create_directory", { path: `${P}/${S}/three/refs` })
    expect(await readFails(s, { path: "missing.md" }, ["three"])).toBe("Failed to resolve skill file: No such file or directory (os error 2)")
    expect(await readFails(s, { path: "refs" }, ["three"])).toBe("skill.read_file target is not a regular file")
    expect(await readFails(s, { path: "big.md" }, ["three"])).toBe("skill.read_file target is too large (max 262144 bytes)")
    expect((await read(s, { path: "./edge.md" }, ["three"])).content).toHaveLength(256 * 1024)
    expect(await readFails(s, { path: "bin.dat" }, ["three"])).toBe("Failed to read skill file as UTF-8 text: stream did not contain valid UTF-8")
  })
})
