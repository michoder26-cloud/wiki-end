import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { exportProjectArchive, importProjectArchive, type ArchiveDeps } from "./archive"

type Node = { name: string; path: string; is_dir: boolean; children?: Node[] }

/** A tiny in-memory stand-in for the server's file commands. */
function fakeServer(initial: Record<string, string | Uint8Array> = {}) {
  const files = new Map<string, Uint8Array>()
  const dirs = new Set<string>()
  const enc = new TextEncoder()
  const addParents = (p: string) => {
    const parts = p.split("/").filter(Boolean)
    for (let i = 1; i < parts.length; i++) dirs.add("/" + parts.slice(0, i).join("/"))
  }
  for (const [p, v] of Object.entries(initial)) {
    files.set(p, typeof v === "string" ? enc.encode(v) : v)
    addParents(p)
  }
  const calls: Array<[string, Record<string, unknown>]> = []
  const childrenOf = (dir: string, hidden: boolean): Node[] => {
    const names = new Set<string>()
    for (const p of [...files.keys(), ...dirs]) {
      if (p.startsWith(dir + "/")) names.add(p.slice(dir.length + 1).split("/")[0])
    }
    return [...names]
      .filter((n) => hidden || !n.startsWith("."))
      .sort()
      .map((n) => {
        const path = `${dir}/${n}`
        const isDir = dirs.has(path)
        const node: Node = { name: n, path, is_dir: isDir }
        if (isDir) {
          const kids = childrenOf(path, hidden)
          if (kids.length) node.children = kids
        }
        return node
      })
  }
  const invoke = async (cmd: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    calls.push([cmd, args])
    const path = String(args.path ?? "")
    switch (cmd) {
      case "list_directory":
        if (!dirs.has(path)) throw `No such file or directory (os error 2)`
        return childrenOf(path, args.includeHidden === true)
      case "file_exists":
        return files.has(path) || dirs.has(path)
      case "read_file_as_base64": {
        const b = files.get(path)
        if (!b) throw `No such file or directory (os error 2)`
        return { base64: Buffer.from(b).toString("base64"), mimeType: "application/octet-stream" }
      }
      case "write_file_base64":
        files.set(path, new Uint8Array(Buffer.from(String(args.base64), "base64")))
        addParents(path)
        return null
      case "create_directory":
        dirs.add(path)
        addParents(path)
        return null
      case "delete_file":
        for (const k of [...files.keys()]) if (k === path || k.startsWith(path + "/")) files.delete(k)
        for (const k of [...dirs]) if (k === path || k.startsWith(path + "/")) dirs.delete(k)
        return null
      default:
        throw `unexpected command ${cmd}`
    }
  }
  return { files, dirs, calls, invoke }
}

function deps(server: ReturnType<typeof fakeServer>, extra: Partial<ArchiveDeps> = {}) {
  const downloads: Array<{ name: string; bytes: Uint8Array }> = []
  const d: ArchiveDeps = {
    invoke: server.invoke,
    fetchBytes: async (p) => {
      const b = server.files.get(p)
      if (!b) throw `No such file or directory (os error 2)`
      return b
    },
    download: async (name, bytes) => {
      downloads.push({ name, bytes })
    },
    ...extra,
  }
  return { d, downloads }
}

/** A ZIP whose entry name is written byte for byte (JSZip would clean it up when writing). */
async function zipWithRawName(rawName: string, base: Record<string, string>): Promise<Uint8Array> {
  const placeholder = "Q".repeat(rawName.length)
  const bytes = await zipOf({ ...base, [placeholder]: "evil" })
  const from = new TextEncoder().encode(placeholder)
  const to = new TextEncoder().encode(rawName)
  let hits = 0
  for (let i = 0; i + from.length <= bytes.length; i++) {
    if (from.every((b, k) => bytes[i + k] === b)) {
      bytes.set(to, i)
      hits++
    }
  }
  if (hits !== 2) throw new Error(`expected the name twice (local + central), found ${hits}`)
  return bytes
}

/** A ZIP whose entry `name` claims to be `claimed` bytes when expanded (a zip bomb lies like this). */
async function zipWithLyingSize(entries: Record<string, string>, name: string, claimed: number): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [n, c] of Object.entries(entries)) zip.file(n, c)
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const target = new TextEncoder().encode(name)
  let patched = 0
  for (let i = 0; i + 46 < bytes.length; i++) {
    const sig = view.getUint32(i, true)
    const nameAt = sig === 0x04034b50 ? i + 30 : sig === 0x02014b50 ? i + 46 : -1
    if (nameAt < 0) continue
    const nameLen = view.getUint16(i + (sig === 0x04034b50 ? 26 : 28), true)
    if (nameLen !== target.length || !target.every((b, k) => bytes[nameAt + k] === b)) continue
    view.setUint32(i + (sig === 0x04034b50 ? 22 : 24), claimed, true)
    patched++
  }
  if (patched !== 2) throw new Error(`expected 2 headers for ${name}, patched ${patched}`)
  return bytes
}

function compressionMethods(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i + 10 < bytes.length; i++) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 3 && bytes[i + 3] === 4) out.push(bytes[i + 8])
  }
  return out
}

async function zipOf(entries: Record<string, string | null>, opts: { symlink?: string } = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(entries)) {
    if (content === null) zip.folder(name.replace(/\/$/, ""))
    else zip.file(name, content)
  }
  if (opts.symlink) zip.file(opts.symlink, "target", { unixPermissions: 0o120777 })
  return zip.generateAsync({ type: "uint8array", platform: opts.symlink ? "UNIX" : "DOS" })
}

describe("export_project_archive", () => {
  it("zips every file and folder of the project, hidden ones included, and downloads it under the chosen name", async () => {
    const server = fakeServer({
      "/projects/wiki/wiki/index.md": "# Index",
      "/projects/wiki/wiki/concepts/a.md": "A",
      "/projects/wiki/.llm-wiki/project.json": "{}",
      "/projects/wiki/raw/sources/pic.png": new Uint8Array([137, 80, 78, 71, 0, 255]),
    })
    const { d, downloads } = deps(server)
    await expect(
      exportProjectArchive({ projectPath: "/projects/wiki", destination: "/uploads/x1/wiki.llmwiki.zip" }, d),
    ).resolves.toBeNull()
    expect(downloads).toHaveLength(1)
    expect(downloads[0].name).toBe("wiki.llmwiki.zip")
    const zip = await JSZip.loadAsync(downloads[0].bytes)
    const names = Object.keys(zip.files).sort()
    expect(names).toEqual(
      [
        ".llm-wiki/",
        ".llm-wiki/project.json",
        "raw/",
        "raw/sources/",
        "raw/sources/pic.png",
        "wiki/",
        "wiki/concepts/",
        "wiki/concepts/a.md",
        "wiki/index.md",
      ].sort(),
    )
    expect(await zip.file("wiki/index.md")!.async("string")).toBe("# Index")
    expect([...(await zip.file("raw/sources/pic.png")!.async("uint8array"))]).toEqual([137, 80, 78, 71, 0, 255])
    // Deflate (method 8), like the desktop.
    expect(compressionMethods(downloads[0].bytes)).toContain(8)
    const listCall = server.calls.find(([c]) => c === "list_directory")!
    expect(listCall[1]).toMatchObject({ path: "/projects/wiki", includeHidden: true })
  })

  it("refuses a destination inside the project and relative paths, with the desktop wording", async () => {
    const { d, downloads } = deps(fakeServer({ "/projects/wiki/wiki/index.md": "x" }))
    await expect(
      exportProjectArchive({ projectPath: "/projects/wiki", destination: "/projects/wiki/out.zip" }, d),
    ).rejects.toBe("Export destination must be outside the project directory")
    await expect(exportProjectArchive({ projectPath: "projects/wiki", destination: "/uploads/a/b.zip" }, d)).rejects.toBe(
      "Project and archive paths must be absolute",
    )
    expect(downloads).toHaveLength(0)
  })
})

describe("import_project_archive", () => {
  it("writes every entry under the empty destination and returns its path", async () => {
    const archive = await zipOf({ "wiki/": null, "wiki/index.md": "# Index", ".llm-wiki/project.json": "{}", "raw/": null })
    const server = fakeServer({ "/uploads/u1/w.zip": archive })
    const { d } = deps(server)
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d)).resolves.toBe(
      "/projects/copy",
    )
    expect(new TextDecoder().decode(server.files.get("/projects/copy/wiki/index.md"))).toBe("# Index")
    expect(new TextDecoder().decode(server.files.get("/projects/copy/.llm-wiki/project.json"))).toBe("{}")
    expect(server.dirs.has("/projects/copy/raw")).toBe(true)
  })

  it("accepts Windows-style backslash names, as the desktop on Windows does", async () => {
    const archive = await zipOf({ "wiki\\index.md": "# Index" })
    const server = fakeServer({ "/uploads/u1/w.zip": archive })
    const { d } = deps(server)
    await importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d)
    expect(server.files.has("/projects/copy/wiki/index.md")).toBe(true)
  })

  it("refuses an archive without wiki/index.md and writes nothing", async () => {
    const archive = await zipOf({ "wiki/other.md": "x" })
    const server = fakeServer({ "/uploads/u1/w.zip": archive })
    const { d } = deps(server)
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d)).rejects.toBe(
      "Archive is not an LLM Wiki project (wiki/index.md is missing)",
    )
    expect([...server.files.keys()].some((p) => p.startsWith("/projects/copy"))).toBe(false)
  })

  it("does not count a folder named wiki/index.md as the index", async () => {
    const archive = await zipOf({ "wiki/index.md/": null, "wiki/index.md/x.md": "x" })
    const { d } = deps(fakeServer({ "/uploads/u1/w.zip": archive }))
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d)).rejects.toBe(
      "Archive is not an LLM Wiki project (wiki/index.md is missing)",
    )
  })

  it("refuses unsafe entry names before writing anything", async () => {
    for (const bad of ["../evil.md", "wiki/../../evil.md", "/abs.md", "./wiki/x.md", "wiki//x.md", "C:/win.md"]) {
      const archive = await zipWithRawName(bad, { "wiki/index.md": "x" })
      const server = fakeServer({ "/uploads/u1/w.zip": archive })
      const { d } = deps(server)
      const err = await importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d).catch(
        (e: unknown) => e,
      )
      expect(String(err)).toMatch(/^Unsafe archive path: /)
      expect([...server.files.keys()].some((p) => p.startsWith("/projects/copy"))).toBe(false)
    }
  })

  it("refuses symbolic links", async () => {
    const archive = await zipOf({ "wiki/index.md": "x" }, { symlink: "wiki/link.md" })
    const { d } = deps(fakeServer({ "/uploads/u1/w.zip": archive }))
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d)).rejects.toBe(
      "Archive contains an unsupported symbolic link: wiki/link.md",
    )
  })

  it("refuses a destination that already has something in it", async () => {
    const archive = await zipOf({ "wiki/index.md": "x" })
    const server = fakeServer({ "/uploads/u1/w.zip": archive, "/projects/copy/keep.md": "mine" })
    const { d } = deps(server)
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/copy" }, d)).rejects.toBe(
      "Import destination must be empty",
    )
    expect(new TextDecoder().decode(server.files.get("/projects/copy/keep.md"))).toBe("mine")
  })

  it("refuses relative paths and too many entries", async () => {
    const { d } = deps(fakeServer())
    await expect(importProjectArchive({ archivePath: "uploads/w.zip", destination: "/projects/c" }, d)).rejects.toBe(
      "Archive and destination paths must be absolute",
    )
    const many: Record<string, string> = { "wiki/index.md": "x" }
    for (let i = 0; i < 12; i++) many[`wiki/p${i}.md`] = "x"
    const server = fakeServer({ "/uploads/u1/w.zip": await zipOf(many) })
    const small = deps(server, { maxEntries: 10 }).d
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, small)).rejects.toBe(
      "Project archive contains too many entries",
    )
  })

  it("refuses an archive that expands past the size limit", async () => {
    const archive = await zipOf({ "wiki/index.md": "x".repeat(2000) })
    const { d } = deps(fakeServer({ "/uploads/u1/w.zip": archive }), { maxExpandedBytes: 1000 })
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, d)).rejects.toBe(
      "Project archive exceeds 4 GB expanded limit",
    )
  })

  it("rejects a file that is not a ZIP with a plain string", async () => {
    const { d } = deps(fakeServer({ "/uploads/u1/w.zip": new TextEncoder().encode("not a zip") }))
    const err = await importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, d).catch(
      (e: unknown) => e,
    )
    expect(typeof err).toBe("string")
    expect(err).not.toBe("")
  })

  it("stops a ZIP whose entries lie about their size, and leaves the destination as it was", async () => {
    const archive = await zipWithLyingSize({ "wiki/index.md": "# i", "wiki/big.md": "y".repeat(50_000) }, "wiki/big.md", 10)
    const server = fakeServer({ "/uploads/u1/w.zip": archive })
    const { d } = deps(server, { maxExpandedBytes: 1000 })
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, d)).rejects.toBe(
      "Project archive exceeds 4 GB expanded limit",
    )
    expect([...server.files.keys()].filter((k) => k.startsWith("/projects/c"))).toEqual([])
    expect(server.dirs.has("/projects/c")).toBe(false)
  })

  it("refuses a file larger than the web store's 25 MB limit, honest or lying, before writing it", async () => {
    const honest = await zipOf({ "wiki/index.md": "# i", "wiki/big.md": "z".repeat(3000) })
    const lying = await zipWithLyingSize({ "wiki/index.md": "# i", "wiki/big.md": "z".repeat(3000) }, "wiki/big.md", 5)
    for (const archive of [honest, lying]) {
      const server = fakeServer({ "/uploads/u1/w.zip": archive, "/projects/c/.keep": "" })
      server.files.delete("/projects/c/.keep") // an empty folder that already exists
      const { d } = deps(server, { maxEntryBytes: 1000 })
      await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, d)).rejects.toBe(
        "Archive file is too large for the web version (at most 25 MB per file): wiki/big.md",
      )
      expect([...server.files.keys()].filter((k) => k.startsWith("/projects/c/"))).toEqual([])
      expect(server.dirs.has("/projects/c")).toBe(true) // it existed before, so it stays (empty)
    }
  })

  it("removes what it wrote when a write fails partway", async () => {
    const archive = await zipOf({ "wiki/index.md": "# i", "wiki/a.md": "a", "wiki/b.md": "b" })
    const server = fakeServer({ "/uploads/u1/w.zip": archive })
    const realInvoke = server.invoke
    const { d } = deps(server, {
      invoke: async (cmd, args = {}) => {
        if (cmd === "write_file_base64" && String(args.path).endsWith("/b.md")) throw "disk full"
        return realInvoke(cmd, args)
      },
    })
    await expect(importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, d)).rejects.toBe("disk full")
    expect([...server.files.keys()].filter((k) => k.startsWith("/projects/c"))).toEqual([])
  })

  it("leaves out the desktop's LanceDB vector folder, which the web version cannot use", async () => {
    const archive = await zipOf({ "wiki/index.md": "# i", ".llm-wiki/lancedb/chunks.lance/data.bin": "v", ".llm-wiki/state.json": "{}" })
    const server = fakeServer({ "/uploads/u1/w.zip": archive })
    const { d } = deps(server)
    await importProjectArchive({ archivePath: "/uploads/u1/w.zip", destination: "/projects/c" }, d)
    const written = [...server.files.keys()].filter((k) => k.startsWith("/projects/c")).sort()
    expect(written).toEqual(["/projects/c/.llm-wiki/state.json", "/projects/c/wiki/index.md"])
  })
})
