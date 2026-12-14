// Contract tests for file history (src-tauri/src/commands/file_history.rs).
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"
import { historyKey } from "../src/history"

type Stub = DurableObjectStub<import("../src/store").WikiStore>
const fresh = () => env.WIKI.getByName(`h-${crypto.randomUUID()}`) as unknown as Stub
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

const P = "/projects/h"
const F = `${P}/wiki/a.md`
type Entry = { id: string; path: string; timestamp: number; author: string; tool: string; content: string }

async function project(s: Stub, settings?: { enabled: boolean; maxVersionsPerFile?: number }) {
  await call(s, "create_directory", { path: `${P}/.llm-wiki` })
  await call(s, "create_directory", { path: `${P}/wiki` })
  if (settings) await call(s, "set_file_history_settings", { projectPath: P, settings })
}

describe("history key (file_history.rs:113)", () => {
  it("is FNV-1a 64 of the relative path, 16 hex digits", () => {
    // Reference values: FNV-1a 64 of "" is the offset basis; of "a" is af63dc4c8601ec8c.
    expect(historyKey("")).toBe("cbf29ce484222325")
    expect(historyKey("a")).toBe("af63dc4c8601ec8c")
    expect(historyKey("wiki/a.md")).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe("settings", () => {
  it("defaults to disabled with 10 versions", async () => {
    const s = fresh()
    await project(s)
    expect(await call(s, "get_file_history_settings", { projectPath: P })).toEqual({ enabled: false, maxVersionsPerFile: 10 })
  })
  it("caps at 30 and turns enabled+0 into 10", async () => {
    const s = fresh()
    await project(s)
    expect(await call(s, "set_file_history_settings", { projectPath: P, settings: { enabled: true, maxVersionsPerFile: 99 } })).toEqual({
      enabled: true,
      maxVersionsPerFile: 30,
    })
    expect(await call(s, "set_file_history_settings", { projectPath: P, settings: { enabled: true, maxVersionsPerFile: 0 } })).toEqual({
      enabled: true,
      maxVersionsPerFile: 10,
    })
    const json = await call<string>(s, "read_file", { path: `${P}/.llm-wiki/history-settings.json` })
    expect(JSON.parse(json)).toEqual({ enabled: true, maxVersionsPerFile: 10 })
  })
  it("needs a .llm-wiki folder", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: P })
    expect(await fails(s, "get_file_history_settings", { projectPath: P })).toBe("No such file or directory (os error 2)")
    await call(s, "write_file", { path: `${P}/.llm-wiki`, contents: "" })
    expect(await fails(s, "get_file_history_settings", { projectPath: P })).toBe("History project must contain .llm-wiki")
  })
})

describe("recording", () => {
  it("records nothing while disabled", async () => {
    const s = fresh()
    await project(s)
    await call(s, "write_file", { path: F, contents: "one" })
    expect(await call(s, "list_file_history", { projectPath: P, filePath: F })).toEqual([])
  })
  it("records baseline + human on write, newest first, without duplicates", async () => {
    const s = fresh()
    await project(s, { enabled: true })
    await call(s, "write_file", { path: F, contents: "one" })
    await call(s, "write_file", { path: F, contents: "two" })
    await call(s, "write_file", { path: F, contents: "two" })
    const list = await call<Entry[]>(s, "list_file_history", { projectPath: P, filePath: F })
    // first write: no file yet → no baseline; human "one". second: baseline "one" == last → skipped; human "two".
    // third: baseline "two" == last → skipped; human "two" == last → skipped.
    expect(list.map((e) => [e.author, e.tool, e.content])).toEqual([
      ["human", "ui.write_file", "two"],
      ["human", "ui.write_file", "one"],
    ])
    expect(list[0].path).toBe(F)
    expect(list[0].id).toMatch(/^[0-9a-f-]{36}$/)
  })
  it("keeps only maxVersionsPerFile entries", async () => {
    const s = fresh()
    await project(s, { enabled: true, maxVersionsPerFile: 2 })
    for (const c of ["1", "2", "3", "4"]) await call(s, "write_file", { path: F, contents: c })
    const list = await call<Entry[]>(s, "list_file_history", { projectPath: P, filePath: F })
    expect(list.map((e) => e.content)).toEqual(["4", "3"])
  })
  it("lowering the limit prunes existing files", async () => {
    const s = fresh()
    await project(s, { enabled: true, maxVersionsPerFile: 5 })
    for (const c of ["1", "2", "3"]) await call(s, "write_file", { path: F, contents: c })
    await call(s, "set_file_history_settings", { projectPath: P, settings: { enabled: true, maxVersionsPerFile: 1 } })
    const list = await call<Entry[]>(s, "list_file_history", { projectPath: P, filePath: F })
    expect(list.map((e) => e.content)).toEqual(["3"])
  })
  it("never records files inside .llm-wiki or files over 512 KB", async () => {
    const s = fresh()
    await project(s, { enabled: true })
    await call(s, "write_file", { path: `${P}/.llm-wiki/x.json`, contents: "{}" })
    const stats = await call<{ files: number }>(s, "get_file_history_stats", { projectPath: P })
    expect(stats.files).toBe(0)
    await call(s, "write_file", { path: F, contents: "x".repeat(512 * 1024 + 1) })
    expect(await call(s, "list_file_history", { projectPath: P, filePath: F })).toEqual([])
  })
  it("stores history at the Rust path", async () => {
    const s = fresh()
    await project(s, { enabled: true })
    await call(s, "write_file", { path: F, contents: "x" })
    expect(await call(s, "file_exists", { path: `${P}/.llm-wiki/history/${historyKey("wiki/a.md")}.json` })).toBe(true)
  })
})

describe("stats, clear, restore", () => {
  it("stats count files and entries; clear removes them", async () => {
    const s = fresh()
    await project(s, { enabled: true })
    await call(s, "write_file", { path: F, contents: "1" })
    await call(s, "write_file", { path: F, contents: "2" })
    await call(s, "write_file", { path: `${P}/wiki/b.md`, contents: "b" })
    const stats = await call<{ bytes: number; files: number; entries: number }>(s, "get_file_history_stats", { projectPath: P })
    expect(stats.files).toBe(2)
    expect(stats.entries).toBe(3)
    expect(stats.bytes).toBeGreaterThan(0)
    expect(await call(s, "clear_file_history", { projectPath: P })).toBeNull()
    expect((await call<{ files: number }>(s, "get_file_history_stats", { projectPath: P })).files).toBe(0)
  })
  it("restore writes the old content and backs up the current one", async () => {
    const s = fresh()
    await project(s, { enabled: true })
    await call(s, "write_file", { path: F, contents: "old" })
    await call(s, "write_file", { path: F, contents: "new" })
    // simulate an outside edit that history has not seen
    await call(s, "write_file_base64", { path: F, base64: btoa("edited") })
    const oldEntry = (await call<Entry[]>(s, "list_file_history", { projectPath: P, filePath: F })).find((e) => e.content === "old")!
    expect(await call(s, "restore_file_history", { projectPath: P, filePath: F, entryId: oldEntry.id })).toBe("old")
    expect(await call(s, "read_file", { path: F })).toBe("old")
    const after = await call<Entry[]>(s, "list_file_history", { projectPath: P, filePath: F })
    expect(after[0]).toMatchObject({ author: "human", tool: "before.history.restore", content: "edited" })
  })
  it("restore errors", async () => {
    const s = fresh()
    await project(s, { enabled: true })
    await call(s, "write_file", { path: F, contents: "a" })
    expect(await fails(s, "restore_file_history", { projectPath: P, filePath: F, entryId: "nope" })).toBe("History entry not found")
    await call(s, "write_file", { path: "/projects/other/x.md", contents: "x" })
    expect(await fails(s, "list_file_history", { projectPath: P, filePath: "/projects/other/x.md" })).toBe(
      "History path must stay inside the project",
    )
    expect(await fails(s, "list_file_history", { projectPath: P, filePath: `${P}/.llm-wiki/history-settings.json` })).toBe(
      "History path must stay inside the project",
    )
  })
})
