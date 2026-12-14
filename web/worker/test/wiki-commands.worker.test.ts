// The search/link commands wired into the store. The algorithms themselves are
// unit-tested (and compared with the Rust code) in test/unit/; these tests check
// the wiring: argument names, path handling, errors, writes and history.
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

type Stub = DurableObjectStub<import("../src/store").WikiStore>
const fresh = () => env.WIKI.getByName(`w-${crypto.randomUUID()}`) as unknown as Stub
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

const P = "/projects/wiki"
async function seed(s: Stub) {
  await call(s, "create_project", { name: "wiki", path: "/projects" })
  await call(s, "write_file", {
    path: `${P}/wiki/concepts/retrieval.md`,
    contents: "---\ntype: concept\ntitle: Retrieval\n---\n# Retrieval\nRetrieval augmented generation uses [[paper]] and [[missing-thing]].\n",
  })
  await call(s, "write_file", {
    path: `${P}/wiki/sources/paper.md`,
    contents: "---\ntype: source\ntitle: The Paper\n---\n# The Paper\nFrom \"paper.pdf\". Links back to [[retrieval]].\n",
  })
}

type SearchResponse = { mode: string; results: Array<{ path: string; title: string }> }

describe("search_project", () => {
  it("finds pages by keyword with the app's argument names", async () => {
    const s = fresh()
    await seed(s)
    const r = await call<SearchResponse>(s, "search_project", {
      projectPath: P,
      query: "retrieval",
      topK: 20,
      includeContent: false,
      queryEmbedding: null,
      embeddingConfig: null,
    })
    expect(r.results.length).toBeGreaterThan(0)
    expect(r.results[0].title).toBe("Retrieval")
  })
  it("sees new writes (the page cache follows changes)", async () => {
    const s = fresh()
    await seed(s)
    await call(s, "search_project", { projectPath: P, query: "zebra" })
    await call(s, "write_file", { path: `${P}/wiki/concepts/zebra.md`, contents: "# Zebra\nstriped\n" })
    const r = await call<SearchResponse>(s, "search_project", { projectPath: P, query: "zebra" })
    expect(r.results.map((x) => x.title)).toContain("Zebra")
    await call(s, "delete_file", { path: `${P}/wiki/concepts/zebra.md` })
    const gone = await call<SearchResponse>(s, "search_project", { projectPath: P, query: "zebra" })
    expect(gone.results.map((x) => x.title)).not.toContain("Zebra")
  })
  it("an empty query is refused", async () => {
    const s = fresh()
    await seed(s)
    expect(await fails(s, "search_project", { projectPath: P, query: "  " })).toContain("query")
  })
})

describe("get_page_links", () => {
  it("returns outgoing, backlinks and missing links", async () => {
    const s = fresh()
    await seed(s)
    const r = await call<{ outgoing: Array<{ path: string | null }>; backlinks: Array<{ path: string | null }>; missing: Array<{ title: string }> }>(
      s,
      "get_page_links",
      { projectPath: P, filePath: `${P}/wiki/concepts/retrieval.md` },
    )
    expect(r.outgoing.map((x) => x.path)).toContain("wiki/sources/paper.md")
    expect(r.backlinks.map((x) => x.path)).toContain("wiki/sources/paper.md")
    expect(r.missing.map((x) => x.title)).toContain("missing-thing")
  })
  it("errors like the desktop app", async () => {
    const s = fresh()
    await seed(s)
    expect(await fails(s, "get_page_links", { projectPath: "/projects/none", filePath: `${P}/wiki/a.md` })).toBe(
      "Failed to resolve project path: No such file or directory (os error 2)",
    )
    expect(await fails(s, "get_page_links", { projectPath: P, filePath: `${P}/wiki/none.md` })).toBe(
      "Failed to resolve page path: No such file or directory (os error 2)",
    )
    expect(await fails(s, "get_page_links", { projectPath: P, filePath: `${P}/purpose.md` })).toBe(
      "Page links target must be an existing Markdown file under wiki/",
    )
  })
})

describe("find_related_wiki_pages", () => {
  it("returns absolute paths of pages naming the source", async () => {
    const s = fresh()
    await seed(s)
    const r = await call<string[]>(s, "find_related_wiki_pages", { projectPath: P, sourceName: "raw/sources/paper.pdf" })
    expect(r).toContain(`${P}/wiki/sources/paper.md`)
  })
  it("no wiki folder gives an empty list", async () => {
    const s = fresh()
    await call(s, "create_directory", { path: "/projects/empty" })
    expect(await call(s, "find_related_wiki_pages", { projectPath: "/projects/empty", sourceName: "x.pdf" })).toEqual([])
  })
})

describe("create_missing_wiki_page", () => {
  it("creates wiki/concepts/<stem>.md with a default body and suffixes collisions", async () => {
    const s = fresh()
    await seed(s)
    const first = await call<string>(s, "create_missing_wiki_page", { projectPath: P, title: "Missing Thing" })
    expect(first).toMatch(/^wiki\/concepts\/.+\.md$/)
    const body = await call<string>(s, "read_file", { path: `${P}/${first}` })
    expect(body).toContain('title: "Missing Thing"')
    expect(body).toContain("# Missing Thing")
    const second = await call<string>(s, "create_missing_wiki_page", { projectPath: P, title: "Missing Thing", content: "custom" })
    expect(second).toBe(first.replace(/\.md$/, "-2.md"))
    expect(await call(s, "read_file", { path: `${P}/${second}` })).toBe("custom")
  })
  it("validates the title and needs a wiki folder", async () => {
    const s = fresh()
    await seed(s)
    expect(await fails(s, "create_missing_wiki_page", { projectPath: P, title: "   " })).toBe(
      "Missing-link page title must contain 1 to 200 characters",
    )
    await call(s, "create_directory", { path: "/projects/bare" })
    expect(await fails(s, "create_missing_wiki_page", { projectPath: "/projects/bare", title: "x" })).toBe(
      "Failed to resolve wiki directory: No such file or directory (os error 2)",
    )
  })
})

describe("rebuild_wiki_index", () => {
  it("rewrites wiki/index.md grouped by type and counts pages", async () => {
    const s = fresh()
    await seed(s)
    expect(await call(s, "rebuild_wiki_index", { projectPath: P })).toEqual({ pages: 2, groups: 2 })
    const index = await call<string>(s, "read_file", { path: `${P}/wiki/index.md` })
    expect(index).toBe("# Wiki Index\n\n## concept\n\n- [[concepts/retrieval|Retrieval]]\n\n## source\n\n- [[sources/paper|The Paper]]\n\n")
    expect(await call(s, "file_exists", { path: `${P}/wiki/.index.md.rebuild.tmp` })).toBe(false)
  })
})
