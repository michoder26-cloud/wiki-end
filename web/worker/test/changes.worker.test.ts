// Changes made over MCP are journaled so an open browser tab can pick them up
// (the desktop app has a file watcher for this; the web build has the journal).
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

type Stub = DurableObjectStub<import("../src/store").WikiStore>
const fresh = () => env.WIKI.getByName(`c-${crypto.randomUUID()}`) as unknown as Stub
async function call<T = unknown>(s: Stub, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await s.invoke(cmd, args)) as { ok: true; result: T } | { ok: false; error: string }
  if (!r.ok) throw r.error
  return r.result
}
type Changes = { seq: number; gap: boolean; changes: Array<{ path: string; kind: string; at: number }> }
const RW = ["wiki:read", "wiki:write"]

describe("get_external_changes", () => {
  it("starts with a cursor and no changes", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    expect(await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: null })).toEqual({ seq: 0, gap: false, changes: [] })
  })
  it("lists MCP writes after the cursor, per project, and not the app's own writes", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    await call(s, "create_project", { name: "other", path: "/projects" })
    const start = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: null })
    await call(s, "write_file", { path: "/projects/wiki/wiki/own.md", contents: "app write" })
    expect((await s.mcpTool("write_page", { path: "wiki/concepts/a.md", content: "A" }, RW)).isError).toBe(false)
    expect((await s.mcpTool("write_page", { path: "wiki/concepts/a.md", content: "A2", allow_overwrite: true }, RW)).isError).toBe(false)
    expect((await s.mcpTool("write_page", { project_id: "other", path: "wiki/x.md", content: "X" }, RW)).isError).toBe(false)

    const got = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: start.seq })
    expect(got.changes.map((c) => [c.path, c.kind])).toEqual([
      ["wiki/concepts/a.md", "created"],
      ["wiki/concepts/a.md", "modified"],
    ])
    expect(got.seq).toBeGreaterThan(start.seq)
    const after = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: got.seq })
    expect(after.changes).toEqual([])
    const other = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/other", since: start.seq })
    expect(other.changes.map((c) => c.path)).toEqual(["wiki/x.md"])
  })
  it("the cursor excludes the change it points at", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    expect((await s.mcpTool("write_page", { path: "wiki/a.md", content: "A" }, RW)).isError).toBe(false)
    const first = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: 0 })
    expect(first.changes.map((c) => c.path)).toEqual(["wiki/a.md"])
    expect((await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: first.seq })).changes).toEqual([])
  })
  it("rejects a cursor that is not a whole number", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    await expect(call(s, "get_external_changes", { projectPath: "/projects/wiki", since: "1; DROP" })).rejects.toMatch(/whole number/)
    await expect(call(s, "get_external_changes", { projectPath: "/projects/wiki", since: 1.5 })).rejects.toMatch(/whole number/)
    await expect(call(s, "get_external_changes", { projectPath: "/projects/wiki", since: "5" })).rejects.toMatch(/whole number/)
    await expect(call(s, "get_external_changes", { projectPath: "/projects/wiki", since: true })).rejects.toMatch(/whole number/)
  })
  it("reports a gap when entries after the cursor were trimmed", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    const start = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: null })
    for (let i = 0; i < 505; i++) expect((await s.mcpTool("write_page", { path: `wiki/p${i}.md`, content: "x" }, RW)).isError).toBe(false)
    const got = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: start.seq })
    expect(got.gap).toBe(true)
    expect(got.changes.length).toBe(500)
    expect((await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: got.seq })).gap).toBe(false)
  })
  it("a failed MCP write is not journaled", async () => {
    const s = fresh()
    await call(s, "create_project", { name: "wiki", path: "/projects" })
    const start = await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: null })
    expect((await s.mcpTool("write_page", { path: "purpose.md", content: "x" }, RW)).isError).toBe(true)
    expect((await call<Changes>(s, "get_external_changes", { projectPath: "/projects/wiki", since: start.seq })).changes).toEqual([])
  })
})
