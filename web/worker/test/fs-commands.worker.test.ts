// Contract tests for the Tauri fs commands, re-implemented over the SQLite VFS.
// Each case cites the Rust behaviour it mirrors (src-tauri/src/commands/fs.rs).
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

type Stub = DurableObjectStub<import("../src/store").WikiStore>

function fresh(): Stub {
  return env.WIKI.getByName(`t-${crypto.randomUUID()}`) as unknown as Stub
}

async function call<T = unknown>(stub: Stub, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await stub.invoke(cmd, args)) as { ok: true; result: T } | { ok: false; error: string }
  if (!r.ok) throw r.error
  return r.result
}

async function fails(stub: Stub, cmd: string, args: Record<string, unknown>): Promise<string> {
  const r = (await stub.invoke(cmd, args)) as { ok: boolean; error?: string }
  expect(r.ok).toBe(false)
  expect(typeof r.error).toBe("string")
  return r.error as string
}

const P = "/projects/demo"

describe("paths", () => {
  it("rejects relative paths with the Rust message (fs.rs:39)", async () => {
    const s = fresh()
    expect(await fails(s, "write_file", { path: "notes.md", contents: "x" })).toBe(
      "write_file requires an absolute path; got relative path 'notes.md'",
    )
  })
  it("rejects .. segments", async () => {
    const s = fresh()
    const e = await fails(s, "write_file", { path: "/projects/a/../../etc", contents: "x" })
    expect(e).toContain("'..'")
  })
  it("rejects paths outside /projects and /uploads", async () => {
    const s = fresh()
    expect(await fails(s, "write_file", { path: "/etc/passwd", contents: "x" })).toContain("/projects")
  })
  it("treats backslashes and double slashes as one separator", async () => {
    const s = fresh()
    await call(s, "write_file", { path: "\\projects\\demo//a.md", contents: "hi" })
    expect(await call(s, "read_file", { path: `${P}/a.md` })).toBe("hi")
  })
  it("file_exists answers false for an invalid path instead of failing", async () => {
    const s = fresh()
    expect(await call(s, "file_exists", { path: "relative" })).toBe(false)
  })
  it("rejects unknown commands", async () => {
    const s = fresh()
    expect(await fails(s, "shell_exec", {})).toContain("not available in the web version")
  })
})

describe("write_file / read_file", () => {
  it("creates parent folders and round-trips UTF-8 (fs.rs:1243)", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/wiki/concepts/ä.md`, contents: "สวัสดี 👋\n" })
    expect(await call(s, "read_file", { path: `${P}/wiki/concepts/ä.md` })).toBe("สวัสดี 👋\n")
    expect(await call(s, "file_exists", { path: `${P}/wiki/concepts` })).toBe(true)
    expect(await call(s, "file_exists", { path: `${P}/wiki` })).toBe(true)
  })
  it("overwrites existing content", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/a.md`, contents: "one" })
    await call(s, "write_file", { path: `${P}/a.md`, contents: "two" })
    expect(await call(s, "read_file", { path: `${P}/a.md` })).toBe("two")
  })
  it("stores an empty file", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/empty.md`, contents: "" })
    expect(await call(s, "read_file", { path: `${P}/empty.md` })).toBe("")
    expect(await call(s, "get_file_size", { path: `${P}/empty.md` })).toBe(0)
  })
  it("round-trips content larger than one 1 MiB chunk", async () => {
    const s = fresh()
    const big = "abcdefghij".repeat(300_000) + "é"
    await call(s, "write_file", { path: `${P}/big.md`, contents: big })
    expect(await call(s, "read_file", { path: `${P}/big.md` })).toBe(big)
    expect(await call(s, "get_file_size", { path: `${P}/big.md` })).toBe(3_000_002)
  })
  it("missing file gives the Rust message (fs.rs:115)", async () => {
    const s = fresh()
    expect(await fails(s, "read_file", { path: `${P}/nope.md` })).toBe(`File does not exist: '${P}/nope.md'`)
  })
  it("non-UTF-8 bytes give the 'likely binary' message (fs.rs:117)", async () => {
    const s = fresh()
    await call(s, "write_file_base64", { path: `${P}/bin.dat`, base64: "//79" })
    const e = await fails(s, "read_file", { path: `${P}/bin.dat` })
    expect(e.startsWith(`Failed to read file '${P}/bin.dat' as text: `)).toBe(true)
    expect(e.endsWith("(likely binary, locked, or non-UTF-8)")).toBe(true)
  })
  it("keeps a leading BOM like fs::read_to_string", async () => {
    const s = fresh()
    await call(s, "write_file_base64", { path: `${P}/bom.md`, base64: "77u/aGk=" })
    expect(await call(s, "read_file", { path: `${P}/bom.md` })).toBe("\uFEFFhi")
  })
  it("cannot write over a directory", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: `${P}/dir` })
    expect(await fails(s, "write_file", { path: `${P}/dir`, contents: "x" })).toContain("Failed to write file")
  })
  it("cannot create a file under an existing file", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/f.md`, contents: "x" })
    expect(await fails(s, "write_file", { path: `${P}/f.md/child.md`, contents: "x" })).toContain(
      "Failed to create parent dirs",
    )
  })
  it("rejects contents that is not a string", async () => {
    const s = fresh()
    expect(await fails(s, "write_file", { path: `${P}/a.md`, contents: 5 })).toContain("contents")
  })
})

describe("read_file special types (fs.rs:92-108)", () => {
  it("describes images with size in KB", async () => {
    const s = fresh()
    await call(s, "write_file_base64", { path: `${P}/raw/assets/p.PNG`, base64: btoa("x".repeat(2048)) })
    expect(await call(s, "read_file", { path: `${P}/raw/assets/p.PNG` })).toBe("[Image: p.PNG (2.0 KB)]")
  })
  it("describes media with size in MB", async () => {
    const s = fresh()
    await call(s, "write_file_base64", { path: `${P}/raw/sources/a.mp3`, base64: btoa("x".repeat(1024)) })
    expect(await call(s, "read_file", { path: `${P}/raw/sources/a.mp3` })).toBe("[Media: a.mp3 (0.0 MB)]")
  })
  it("refuses legacy Apple formats", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/x.pages`, contents: "x" })
    expect(await call(s, "read_file", { path: `${P}/x.pages` })).toBe(
      "[Document: x.pages — text extraction not supported for .pages format]",
    )
  })
  it("uses a fresh .cache text for any extension (fs.rs:186)", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/raw/sources/a.pdf`, contents: "%PDF" })
    await call(s, "write_file", { path: `${P}/raw/sources/.cache/a.pdf.txt`, contents: "extracted" })
    expect(await call(s, "read_file", { path: `${P}/raw/sources/a.pdf` })).toBe("extracted")
  })
  it("ignores a stale .cache text", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/n.txt`, contents: "old" })
    await call(s, "write_file", { path: `${P}/.cache/n.txt.txt`, contents: "cached" })
    await new Promise((r) => setTimeout(r, 5))
    await call(s, "write_file", { path: `${P}/n.txt`, contents: "new" })
    expect(await call(s, "read_file", { path: `${P}/n.txt` })).toBe("new")
  })
  it("office caches need the parser marker", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/d.docx`, contents: "zip" })
    await call(s, "write_file", { path: `${P}/.cache/d.docx.txt`, contents: "cached" })
    const noMarker = await fails(s, "read_file", { path: `${P}/d.docx` })
    expect(noMarker).toContain("not available in the web version")
    await call(s, "write_file", { path: `${P}/.cache/d.docx.txt.parser`, contents: "anydoc-0.1.6-v1\n" })
    expect(await call(s, "read_file", { path: `${P}/d.docx` })).toBe("cached")
  })
  it("converts .org to Markdown", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/n.org`, contents: "* Heading\ntext\n" })
    const out = await call<string>(s, "read_file", { path: `${P}/n.org` })
    expect(out).toContain("# Heading")
  })
})

describe("write_file_base64 / read_file_as_base64 (fs.rs:1270, 1970)", () => {
  it("round-trips bytes with a mime type", async () => {
    const s = fresh()
    await call(s, "write_file_base64", { path: `${P}/i.jpeg`, base64: "AAEC/w==" })
    expect(await call(s, "read_file_as_base64", { path: `${P}/i.jpeg` })).toEqual({
      base64: "AAEC/w==",
      mimeType: "image/jpeg",
    })
  })
  it("rejects invalid base64", async () => {
    const s = fresh()
    expect(await fails(s, "write_file_base64", { path: `${P}/i.png`, base64: "@@" })).toContain(
      `Invalid base64 for '${P}/i.png'`,
    )
  })
  it("unknown extensions are octet-stream", async () => {
    const s = fresh()
    await call(s, "write_file_base64", { path: `${P}/x.bin`, base64: "AA==" })
    expect((await call<{ mimeType: string }>(s, "read_file_as_base64", { path: `${P}/x.bin` })).mimeType).toBe(
      "application/octet-stream",
    )
  })
  it("missing file", async () => {
    const s = fresh()
    expect(await fails(s, "read_file_as_base64", { path: `${P}/x.bin` })).toContain(`Failed to read '${P}/x.bin'`)
  })
})

describe("write_file_atomic", () => {
  it("writes the file and leaves no temp file", async () => {
    const s = fresh()
    await call(s, "write_file_atomic", { path: `${P}/w/a.json`, contents: "{}" })
    expect(await call(s, "read_file", { path: `${P}/w/a.json` })).toBe("{}")
    const list = await call<Array<{ name: string }>>(s, "list_directory", { path: `${P}/w`, includeHidden: true })
    expect(list.map((n) => n.name)).toEqual(["a.json"])
  })
})

describe("list_directory (fs.rs:1568)", () => {
  async function seed(s: Stub) {
    await call(s, "write_file", { path: `${P}/b.md`, contents: "" })
    await call(s, "write_file", { path: `${P}/B.md`, contents: "" })
    await call(s, "write_file", { path: `${P}/a/z.md`, contents: "" })
    await call(s, "write_file", { path: `${P}/a/deep/x.md`, contents: "" })
    await call(s, "write_file", { path: `${P}/.hidden/h.md`, contents: "" })
    await call(s, "write_file", { path: `${P}/.dot.md`, contents: "" })
    await call(s, "create_directory", { path: `${P}/empty` })
  }
  it("lists directories first, then byte order, hides dot names", async () => {
    const s = fresh()
    await seed(s)
    const list = await call<Array<{ name: string; path: string; is_dir: boolean; children?: unknown[] }>>(
      s,
      "list_directory",
      { path: P, includeHidden: false },
    )
    expect(list.map((n) => n.name)).toEqual(["a", "empty", "B.md", "b.md"])
    expect(list[0]).toEqual({
      name: "a",
      path: `${P}/a`,
      is_dir: true,
      children: [
        { name: "deep", path: `${P}/a/deep`, is_dir: true, children: [{ name: "x.md", path: `${P}/a/deep/x.md`, is_dir: false }] },
        { name: "z.md", path: `${P}/a/z.md`, is_dir: false },
      ],
    })
    // empty directory: no children key at all
    expect(list[1]).toEqual({ name: "empty", path: `${P}/empty`, is_dir: true })
    expect("children" in list[2]).toBe(false)
  })
  it("includes hidden entries when asked", async () => {
    const s = fresh()
    await seed(s)
    const list = await call<Array<{ name: string }>>(s, "list_directory", { path: P, includeHidden: true })
    expect(list.map((n) => n.name)).toEqual([".hidden", "a", "empty", ".dot.md", "B.md", "b.md"])
  })
  it("maxDepth 1 omits children; clamps out-of-range depths", async () => {
    const s = fresh()
    await seed(s)
    const d1 = await call<Array<{ name: string; children?: unknown }>>(s, "list_directory", {
      path: P,
      includeHidden: false,
      maxDepth: 1,
    })
    expect(d1.find((n) => n.name === "a")).toEqual({ name: "a", path: `${P}/a`, is_dir: true })
    const d0 = await call(s, "list_directory", { path: P, includeHidden: false, maxDepth: 0 })
    expect(d0).toEqual(d1)
    const d2 = await call<Array<{ name: string; children?: Array<{ name: string; children?: unknown }> }>>(
      s,
      "list_directory",
      { path: P, includeHidden: false, maxDepth: 2 },
    )
    const deep = d2.find((n) => n.name === "a")!.children!.find((c) => c.name === "deep")!
    expect(deep.children).toBeUndefined()
  })
  it("missing path and file path errors", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/f.md`, contents: "" })
    expect(await fails(s, "list_directory", { path: `${P}/nope`, includeHidden: false })).toBe(
      `Path does not exist: '${P}/nope'`,
    )
    expect(await fails(s, "list_directory", { path: `${P}/f.md`, includeHidden: false })).toBe(
      `Path is not a directory: '${P}/f.md'`,
    )
  })
  it("listing the projects root works", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: "/projects/one" })
    const list = await call<Array<{ name: string }>>(s, "list_directory", { path: "/projects", includeHidden: false, maxDepth: 1 })
    expect(list.map((n) => n.name)).toEqual(["one"])
  })
})

describe("copy / delete / create_directory", () => {
  it("copy_file creates parents and overwrites (fs.rs:1660)", async () => {
    const s = fresh()
    await call(s, "write_file", { path: "/uploads/u1/a.txt", contents: "data" })
    await call(s, "write_file", { path: `${P}/raw/sources/a.txt`, contents: "old" })
    await call(s, "copy_file", { source: "/uploads/u1/a.txt", destination: `${P}/raw/sources/a.txt` })
    expect(await call(s, "read_file", { path: `${P}/raw/sources/a.txt` })).toBe("data")
    await call(s, "copy_file", { source: "/uploads/u1/a.txt", destination: `${P}/new/dir/a.txt` })
    expect(await call(s, "read_file", { path: `${P}/new/dir/a.txt` })).toBe("data")
  })
  it("copy_file of a missing source", async () => {
    const s = fresh()
    expect(await fails(s, "copy_file", { source: `${P}/no`, destination: `${P}/b` })).toContain(
      `Failed to copy '${P}/no' to '${P}/b'`,
    )
  })
  it("copy_directory skips dot entries and returns copied files", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/src/a.md`, contents: "a" })
    await call(s, "write_file", { path: `${P}/src/sub/b.md`, contents: "b" })
    await call(s, "write_file", { path: `${P}/src/.git/c`, contents: "c" })
    await call(s, "create_directory", { path: `${P}/src/emptydir` })
    const out = await call<string[]>(s, "copy_directory", { source: `${P}/src`, destination: `${P}/dst` })
    expect([...out].sort()).toEqual([`${P}/dst/a.md`, `${P}/dst/sub/b.md`])
    expect(await call(s, "file_exists", { path: `${P}/dst/.git` })).toBe(false)
    expect(await call(s, "file_exists", { path: `${P}/dst/emptydir` })).toBe(true)
    expect(await fails(s, "copy_directory", { source: `${P}/src/a.md`, destination: `${P}/x` })).toBe(
      `'${P}/src/a.md' is not a directory`,
    )
  })
  it("delete_file removes files and whole folders", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/d/a.md`, contents: "a" })
    await call(s, "write_file", { path: `${P}/d/e/b.md`, contents: "b" })
    await call(s, "write_file", { path: `${P}/dd.md`, contents: "keep" })
    await call(s, "delete_file", { path: `${P}/d` })
    expect(await call(s, "file_exists", { path: `${P}/d/e/b.md` })).toBe(false)
    expect(await call(s, "file_exists", { path: `${P}/d` })).toBe(false)
    expect(await call(s, "read_file", { path: `${P}/dd.md` })).toBe("keep")
    expect(await fails(s, "delete_file", { path: `${P}/d` })).toContain(`Failed to delete file '${P}/d'`)
  })
  it("create_directory is idempotent and needs an absolute path", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: `${P}/x/y` })
    await call(s, "create_directory", { path: `${P}/x/y` })
    expect(await call(s, "file_exists", { path: `${P}/x` })).toBe(true)
    expect(await fails(s, "create_directory", { path: "x" })).toBe(
      "create_directory requires an absolute path; got relative path 'x'",
    )
  })
})

describe("metadata commands", () => {
  it("size, mtime and md5 of a file", async () => {
    const s = fresh()
    const before = Date.now()
    await call(s, "write_file", { path: `${P}/a.md`, contents: "hello" })
    expect(await call(s, "get_file_size", { path: `${P}/a.md` })).toBe(5)
    const mtime = await call<number>(s, "get_file_modified_time", { path: `${P}/a.md` })
    expect(mtime).toBeGreaterThanOrEqual(before - 1)
    expect(await call(s, "get_file_md5", { path: `${P}/a.md` })).toBe("5d41402abc4b2a76b9719d911017c592")
  })
  it("errors for a missing file (fs.rs:2022 errors, despite its comment)", async () => {
    const s = fresh()
    expect(await fails(s, "get_file_modified_time", { path: `${P}/x` })).toContain(`Failed to get metadata for '${P}/x'`)
    expect(await fails(s, "get_file_size", { path: `${P}/x` })).toContain(`Failed to get metadata for '${P}/x'`)
    expect(await fails(s, "get_file_md5", { path: `${P}/x` })).toContain(`Failed to open file '${P}/x'`)
  })
  it("mtime increases on every write", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/a.md`, contents: "1" })
    const m1 = await call<number>(s, "get_file_modified_time", { path: `${P}/a.md` })
    await call(s, "write_file", { path: `${P}/a.md`, contents: "2" })
    const m2 = await call<number>(s, "get_file_modified_time", { path: `${P}/a.md` })
    expect(m2).toBeGreaterThan(m1)
  })
})

describe("apply_text_selection_edit (fs.rs:1346)", () => {
  it("replaces the selection when the file is unchanged", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/wiki/a.md`, contents: "one two three" })
    const out = await call(s, "apply_text_selection_edit", {
      projectPath: P,
      filePath: `${P}/wiki/a.md`,
      prefix: "one ",
      selectedText: "two",
      suffix: " three",
      replacement: "2",
    })
    expect(out).toBe("one 2 three")
    expect(await call(s, "read_file", { path: `${P}/wiki/a.md` })).toBe("one 2 three")
  })
  it("refuses when the file changed", async () => {
    const s = fresh()
    await call(s, "write_file", { path: `${P}/wiki/a.md`, contents: "changed" })
    expect(
      await fails(s, "apply_text_selection_edit", {
        projectPath: P,
        filePath: `${P}/wiki/a.md`,
        prefix: "",
        selectedText: "x",
        suffix: "",
        replacement: "y",
      }),
    ).toBe(
      "The file changed after the selection was captured. Re-select the text before applying the Agent suggestion.",
    )
  })
  it("refuses files outside the project", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: P })
    await call(s, "write_file", { path: "/projects/other/a.md", contents: "x" })
    expect(
      await fails(s, "apply_text_selection_edit", {
        projectPath: P,
        filePath: "/projects/other/a.md",
        prefix: "",
        selectedText: "x",
        suffix: "",
        replacement: "y",
      }),
    ).toBe("Selection edit target must be an existing file inside the project")
  })
  it("fails like canonicalize when the project folder is missing", async () => {
    const s = fresh()
    await call(s, "write_file", { path: "/projects/other/a.md", contents: "x" })
    expect(
      await fails(s, "apply_text_selection_edit", {
        projectPath: "/projects/missing",
        filePath: "/projects/other/a.md",
        prefix: "",
        selectedText: "x",
        suffix: "",
        replacement: "y",
      }),
    ).toBe("Failed to resolve project path: No such file or directory (os error 2)")
  })
})

describe("file sync stubs (spec §4)", () => {
  it("returns an empty queue", async () => {
    const s = fresh()
    const empty = { queue: { version: 1, tasks: [] }, changedTasks: [] }
    expect(
      await call(s, "start_project_file_watcher", { projectId: "x", projectPath: P, sourceWatchConfig: {} }),
    ).toEqual(empty)
    expect(await call(s, "rescan_project_files", { projectId: "x", projectPath: P, sourceWatchConfig: {}, watchRootsOnly: true })).toEqual(empty)
    expect(await call(s, "get_file_change_queue", { projectPath: P })).toEqual({ version: 1, tasks: [] })
    expect(await call(s, "stop_project_file_watcher", {})).toBeNull()
  })
})
