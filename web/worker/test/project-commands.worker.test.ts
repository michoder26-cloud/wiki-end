// Contract tests for create_project / open_project (src-tauri/src/commands/project.rs)
// and the web-only no-ops for OS actions.
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

type Stub = DurableObjectStub<import("../src/store").WikiStore>
const fresh = () => env.WIKI.getByName(`p-${crypto.randomUUID()}`) as unknown as Stub

async function call<T = unknown>(s: Stub, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await s.invoke(cmd, args)) as { ok: true; result: T } | { ok: false; error: string }
  if (!r.ok) throw r.error
  return r.result
}
async function fails(s: Stub, cmd: string, args: Record<string, unknown>): Promise<string> {
  const r = (await s.invoke(cmd, args)) as { ok: boolean; error?: string }
  expect(r.ok).toBe(false)
  return r.error as string
}

describe("create_project (project.rs:16)", () => {
  it("creates the full template and returns name and path", async () => {
    const s = fresh()
    expect(await call(s, "create_project", { name: "wiki", path: "/projects" })).toEqual({
      name: "wiki",
      path: "/projects/wiki",
    })
    for (const dir of ["raw/sources", "raw/assets", "wiki/entities", "wiki/concepts", "wiki/sources", "wiki/queries", "wiki/comparisons", "wiki/synthesis", ".obsidian"]) {
      expect(await call(s, "file_exists", { path: `/projects/wiki/${dir}` }), dir).toBe(true)
    }
    const schema = await call<string>(s, "read_file", { path: "/projects/wiki/schema.md" })
    expect(schema.startsWith("# Wiki Schema\n")).toBe(true)
    const log = await call<string>(s, "read_file", { path: "/projects/wiki/wiki/log.md" })
    expect(log).toMatch(/^# Research Log\n\n## \d{4}-\d{2}-\d{2}\n\n- Project created\n$/)
    expect(await call(s, "read_file", { path: "/projects/wiki/wiki/index.md" })).toContain("## Synthesis")
    expect(JSON.parse(await call<string>(s, "read_file", { path: "/projects/wiki/.obsidian/app.json" })).attachmentFolderPath).toBe("raw/assets")
    for (const f of ["purpose.md", "wiki/overview.md", ".obsidian/appearance.json", ".obsidian/core-plugins.json"]) {
      expect(await call(s, "file_exists", { path: `/projects/wiki/${f}` }), f).toBe(true)
    }
  })
  it("refuses an existing folder with the Rust message", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: "/projects/wiki" })
    expect(await fails(s, "create_project", { name: "wiki", path: "/projects" })).toBe(
      "Directory already exists: '/projects/wiki'",
    )
  })
  it("rejects names that would escape the projects folder", async () => {
    const s = fresh()
    expect(await fails(s, "create_project", { name: "../x", path: "/projects" })).toContain("'..'")
    expect(await fails(s, "create_project", { name: "", path: "/projects" })).toContain("name")
    expect(await fails(s, "create_project", { name: "a/b", path: "/projects" })).toContain("name")
  })
  it("the created project opens", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "notes", path: "/projects" })
    expect(await call(s, "open_project", { path: "/projects/notes" })).toEqual({ name: "notes", path: "/projects/notes" })
  })
})

describe("open_project (project.rs:244, 342)", () => {
  it("error strings", async () => {
    const s = fresh()
    expect(await fails(s, "open_project", { path: "/projects/none" })).toBe("Path does not exist: '/projects/none'")
    await call(s, "write_file", { path: "/projects/file.md", contents: "" })
    expect(await fails(s, "open_project", { path: "/projects/file.md" })).toBe("Path is not a directory: '/projects/file.md'")
    await call(s, "create_directory", { path: "/projects/bare/wiki" })
    expect(await fails(s, "open_project", { path: "/projects/bare" })).toBe(
      "Not a valid wiki project (missing schema.md): '/projects/bare'",
    )
    await call(s, "write_file", { path: "/projects/half/schema.md", contents: "" })
    expect(await fails(s, "open_project", { path: "/projects/half" })).toBe(
      "Not a valid wiki project (missing wiki/ directory): '/projects/half'",
    )
  })
})

describe("OS-only actions are harmless no-ops on the web", () => {
  it("open_project_folder and open_path_in_project validate, then do nothing", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    expect(await call(s, "open_project_folder", { path: "/projects/wiki" })).toBeNull()
    expect(await call(s, "open_path_in_project", { projectPath: "/projects/wiki", targetPath: "wiki/index.md" })).toBeNull()
    expect(await fails(s, "open_project_folder", { path: "/projects/none" })).toBe("Path does not exist: '/projects/none'")
  })
})
