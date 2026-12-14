// agent_tool read tools: wiki.search, wiki.read_page, source.search, graph.search
// (src-tauri/src/agent/tools.rs), through the real invoke path.
import { describe, expect, it } from "vitest"
import { call, fresh, P, project, put, putBytes, tool, toolFails } from "./agent-helpers"

type Ctx = { relatedTo?: string[]; tags?: string[]; outgoingLinks?: string[]; backlinks?: string[]; linkCount: number; latestVersion?: { timestamp: number; author: string; tool: string } }
type Ref = { title: string; path: string; kind: string; snippet?: string; score?: number; knowledgeContext?: Ctx }
type WikiSearch = { mode: string; tokenHits: number; vectorHits: number; graphHits: number; references: Ref[] }

const ALPHA = "---\ntitle: Alpha\ntags: [core, test]\n---\n# Alpha\n\nAlpha explains retrieval. See [[Beta]]."
const BETA = "---\ntitle: Beta\ntags:\n  - linked\n---\n# Beta\n\nBeta covers storage. Back to [[entities/alpha]]."

describe("wiki.search", () => {
  it("returns references with knowledge context and the latest file version", async () => {
    const s = fresh()
    await project(s, { history: true })
    await put(s, "wiki/entities/alpha.md", ALPHA)
    await put(s, "wiki/entities/beta.md", BETA)
    const out = await tool<WikiSearch>(s, "wiki.search", { query: "retrieval", topK: 3 })
    // Beta links to Alpha, so the one-hop graph blend adds it: mode hybrid.
    expect(out.mode).toBe("hybrid")
    expect(out.vectorHits).toBe(0)
    expect(out.tokenHits).toBe(1)
    expect(out.graphHits).toBe(1)
    const alpha = out.references.find((r) => r.path === "wiki/entities/alpha.md")!
    expect(alpha.title).toBe("Alpha")
    expect(alpha.kind).toBe("wiki")
    expect(typeof alpha.score).toBe("number")
    expect(alpha.snippet).toContain("retrieval")
    expect(alpha.knowledgeContext).toMatchObject({
      tags: ["core", "test"],
      outgoingLinks: ["Beta"],
      backlinks: ["wiki/entities/beta.md"],
      linkCount: 2,
      latestVersion: { author: "human", tool: "ui.write_file" },
    })
    expect(alpha.knowledgeContext).not.toHaveProperty("relatedTo")
    expect(Object.keys(out)).toEqual(["mode", "tokenHits", "vectorHits", "graphHits", "references"])
  })

  it("marks graph-blended hits as kind graph with relatedTo", async () => {
    const s = fresh()
    await project(s)
    await put(s, "wiki/entities/alpha.md", ALPHA)
    await put(s, "wiki/entities/beta.md", BETA)
    const out = await tool<WikiSearch>(s, "wiki.search", { query: "retrieval", topK: 5 })
    const beta = out.references.find((r) => r.path === "wiki/entities/beta.md")
    expect(out.graphHits).toBe(1)
    expect(beta?.kind).toBe("graph")
    // relatedTo carries the seed page titles (search.rs graph_related_to).
    expect(beta?.knowledgeContext).toEqual({
      relatedTo: ["Alpha"],
      tags: ["linked"],
      outgoingLinks: ["entities/alpha"],
      backlinks: ["wiki/entities/alpha.md"],
      linkCount: 2,
    })
    // No history: no latestVersion key.
    expect(beta?.knowledgeContext).not.toHaveProperty("latestVersion")
  })

  it("never includes page content, even with includeContent", async () => {
    const s = fresh()
    await project(s)
    await put(s, "wiki/a.md", "# A\n\nneedle body")
    const out = await tool<WikiSearch>(s, "wiki.search", { query: "needle", includeContent: true })
    expect(out.references).toHaveLength(1)
    expect(out.references[0]).not.toHaveProperty("content")
  })

  it("clamps topK to 10 and works without a wiki folder", async () => {
    const s = fresh()
    await project(s)
    for (let i = 0; i < 12; i++) await put(s, `wiki/p${i}.md`, `# P${i}\n\nshared word`)
    const out = await tool<WikiSearch>(s, "wiki.search", { query: "shared", topK: 50 })
    expect(out.references).toHaveLength(10)
    await call(s, "delete_file", { path: `${P}/wiki` })
    expect((await tool<WikiSearch>(s, "wiki.search", { query: "shared" })).references).toEqual([])
  })

  it("requires a query", async () => {
    const s = fresh()
    await project(s)
    expect(await toolFails(s, "wiki.search", { query: "  " })).toBe("wiki.search requires query")
  })
})

describe("wiki.read_page", () => {
  it("returns path, content and knowledgeContext", async () => {
    const s = fresh()
    await project(s, { history: true })
    await put(s, "wiki/entities/alpha.md", ALPHA)
    await put(s, "wiki/entities/beta.md", BETA)
    const out = await tool<{ path: string; content: string; knowledgeContext: Ctx | null }>(s, "wiki.read_page", { path: " wiki/entities/alpha.md " })
    expect(out.path).toBe("wiki/entities/alpha.md")
    expect(out.content).toBe(ALPHA)
    expect(out.knowledgeContext).toMatchObject({ tags: ["core", "test"], backlinks: ["wiki/entities/beta.md"], linkCount: 2 })
    expect(out.knowledgeContext?.latestVersion?.tool).toBe("ui.write_file")
  })

  it("accepts a leading slash and backslashes like normalize_rel_path; non-Markdown has knowledgeContext null", async () => {
    const s = fresh()
    await project(s)
    await put(s, "wiki/notes.txt", "plain")
    const out = await tool<{ path: string; knowledgeContext: unknown }>(s, "wiki.read_page", { path: "/wiki\\notes.txt" })
    expect(out).toEqual({ path: "/wiki\\notes.txt", content: "plain", knowledgeContext: null })
  })

  it("rejects paths outside wiki/, hidden or escaping", async () => {
    const s = fresh()
    await project(s)
    await put(s, "raw/sources/a.txt", "x")
    await put(s, "wiki/.secret/a.md", "x")
    const msg = "wiki.read_page path must stay under wiki/"
    for (const path of ["../p/wiki/a.md", "wiki/../../x.md", "raw/sources/a.txt", "wiki/.secret/a.md", ".llm-wiki/history-settings.json", "schema.md"]) {
      expect(await toolFails(s, "wiki.read_page", { path })).toBe(msg)
    }
    expect(await toolFails(s, "wiki.read_page", { path: "  " })).toBe("wiki.read_page requires path")
    expect(await toolFails(s, "wiki.read_page", {})).toBe("wiki.read_page requires path")
  })

  it("reports missing files, folders, oversize and non-UTF-8 like Rust", async () => {
    const s = fresh()
    await project(s)
    await call(s, "create_directory", { path: `${P}/wiki/folder` })
    await put(s, "wiki/big.md", "x".repeat(2 * 1024 * 1024 + 1))
    await put(s, "wiki/edge.md", "x".repeat(2 * 1024 * 1024))
    await putBytes(s, "wiki/bin.md", new Uint8Array([0x23, 0x20, 0xff, 0xfe]))
    expect(await toolFails(s, "wiki.read_page", { path: "wiki/missing.md" })).toBe("Failed to read page metadata: No such file or directory (os error 2)")
    expect(await toolFails(s, "wiki.read_page", { path: "wiki/folder" })).toBe("wiki.read_page path is not a file")
    expect(await toolFails(s, "wiki.read_page", { path: "wiki/big.md" })).toBe("wiki.read_page file is too large")
    expect((await tool<{ content: string }>(s, "wiki.read_page", { path: "wiki/edge.md" })).content).toHaveLength(2 * 1024 * 1024)
    expect(await toolFails(s, "wiki.read_page", { path: "wiki/bin.md" })).toBe("Failed to read wiki page: stream did not contain valid UTF-8")
  })
})

describe("source.search", () => {
  it("finds text sources with a snippet, title = file name", async () => {
    const s = fresh()
    await project(s)
    await put(s, "raw/sources/paper.txt", "Coal mine safety case study.")
    expect(await tool(s, "source.search", { query: "safety" })).toEqual([
      { title: "paper.txt", path: "raw/sources/paper.txt", kind: "source", snippet: "Coal mine safety case study." },
    ])
  })

  it("reads org text and the fresh .cache extraction of a PDF, not a stale one", async () => {
    const s = fresh()
    await project(s)
    await put(s, "raw/sources/notes.org", "* Policy\nExact org wording")
    await put(s, "raw/sources/regulation.pdf", "%PDF placeholder")
    await put(s, "raw/sources/.cache/regulation.pdf.txt", "Exact cached regulation wording")
    await put(s, "raw/sources/.cache/old.pdf.txt", "stale cached regulation")
    await put(s, "raw/sources/old.pdf", "%PDF newer than its cache")
    const org = await tool<Ref[]>(s, "source.search", { query: "org wording" })
    // The PDF cache matches the term "wording"; old.pdf's cache is stale and skipped.
    expect(org.map((r) => r.path)).toEqual(["raw/sources/notes.org", "raw/sources/regulation.pdf"])
    const pdf = await tool<Ref[]>(s, "source.search", { query: "cached regulation" })
    expect(pdf.map((r) => r.path)).toEqual(["raw/sources/regulation.pdf"])
    expect(pdf[0].snippet).toContain("cached regulation")
  })

  it("skips hidden paths and unknown extensions", async () => {
    const s = fresh()
    await project(s)
    await put(s, "raw/sources/.cache/secret.txt", "needle secret")
    await put(s, "raw/sources/.private/a.md", "needle")
    await put(s, "raw/sources/image.svg", "needle")
    expect(await tool(s, "source.search", { query: "needle" })).toEqual([])
  })

  it("falls back to keyword terms and stops at topK", async () => {
    const s = fresh()
    await project(s)
    await put(s, "raw/sources/煤矿.txt", "煤矿安全治理 source details.")
    expect((await tool<Ref[]>(s, "source.search", { query: "原始资料 煤矿安全" })).map((r) => r.title)).toEqual(["煤矿.txt"])
    for (let i = 0; i < 4; i++) await put(s, `raw/sources/n${i}.md`, `note ${i} about policy`)
    expect((await tool<Ref[]>(s, "source.search", { query: "policy", topK: 2 })).map((r) => r.path)).toEqual(["raw/sources/n0.md", "raw/sources/n1.md"])
  })

  it("returns [] without raw/sources and requires a query", async () => {
    const s = fresh()
    await project(s)
    expect(await tool(s, "source.search", { query: "x" })).toEqual([])
    expect(await toolFails(s, "source.search", { query: "" })).toBe("source.search requires query")
  })
})

describe("graph.search", () => {
  // tools.rs search_graph_returns_relationship_references
  it("returns the matched entity and its direct neighbours", async () => {
    const s = fresh()
    await project(s)
    await put(s, "wiki/concepts/agent.md", "---\ntitle: Agent Graph\n---\n# Agent Graph\n\nLinks to [[Tool Registry]] and [[Context Builder]].")
    await put(s, "wiki/concepts/tool-registry.md", "---\ntitle: Tool Registry\n---\n# Tool Registry\n\nTool definitions.")
    await put(s, "wiki/concepts/context-builder.md", "---\ntitle: Context Builder\n---\n# Context Builder\n\nContext assembly.")
    await put(s, "wiki/concepts/unrelated.md", "---\ntitle: Unrelated Hub\n---\n# Unrelated Hub\n\n[[Missing A]] [[Missing B]] [[Missing C]].")
    const refs = await tool<Ref[]>(s, "graph.search", { query: "Agent Graph" })
    expect(refs.map((r) => [r.title, r.kind, r.snippet, r.score])).toEqual([
      ["Agent Graph", "graph", "matched entity; 2 related link(s)", 10002],
      ["Context Builder", "graph", "direct neighbor; 1 related link(s)", 5001],
      ["Tool Registry", "graph", "direct neighbor; 1 related link(s)", 5001],
    ])
    expect(refs[0].knowledgeContext).toEqual({ outgoingLinks: ["Context Builder", "Tool Registry"], linkCount: 2 })
    expect(refs[1].knowledgeContext).toEqual({ backlinks: ["wiki/concepts/agent.md"], linkCount: 1 })
  })

  it("matches query terms, sorts by score then path, and cuts at topK", async () => {
    const s = fresh()
    await project(s)
    await put(s, "wiki/b.md", "# B\n\nabout storage")
    await put(s, "wiki/a.md", "# A\n\nabout storage")
    await put(s, "wiki/c.md", "# C\n\nabout retrieval")
    const refs = await tool<Ref[]>(s, "graph.search", { query: "storage, retrieval", topK: 2 })
    expect(refs.map((r) => r.path)).toEqual(["wiki/a.md", "wiki/b.md"])
  })

  it("skips hidden pages and returns [] when nothing matches", async () => {
    const s = fresh()
    await project(s)
    await put(s, "wiki/.hidden/secret.md", "# Secret\n\nneedle [[A]]")
    await put(s, "wiki/a.md", "# A")
    expect(await tool(s, "graph.search", { query: "needle" })).toEqual([])
    expect(await toolFails(s, "graph.search", {})).toBe("graph.search requires query")
  })
})

describe("agent_tool dispatch", () => {
  it("rejects unknown tools and the tools the browser handles", async () => {
    const s = fresh()
    await project(s)
    expect(await toolFails(s, "nope.tool", {})).toBe("Unknown Agent tool: nope.tool")
    expect(await toolFails(s, "shell.exec", { command: "ls" })).toBe(
      "shell.exec is not available in the web version: there is no shell. Write files with workspace.write_file instead.",
    )
    expect(await toolFails(s, "anytxt.search", { query: "x" })).toBe(
      "anytxt.search is not available in the web version: AnyTXT is a program on your own computer.",
    )
    expect(await toolFails(s, "web.search", { query: "x" })).toBe("web.search runs in the browser in the web version, not on the server.")
    expect(await toolFails(s, "deep_research.run", { query: "x" })).toBe("deep_research.run is not available in the web version.")
  })

  it("treats a non-object input as empty and checks the argument types", async () => {
    const s = fresh()
    await project(s)
    expect(await toolFails(s, "wiki.read_page", "wiki/a.md")).toBe("wiki.read_page requires path")
    const r = (await s.invoke("agent_tool", { projectPath: P, input: {} })) as { ok: boolean; error?: string }
    expect(r.error).toBe("invalid args `tool` for command `agent_tool`: expected a string")
    expect(await toolFails(s, "wiki.search", { query: "x" }, { projectPath: "projects/p" })).toBe(
      "agent_tool requires an absolute path; got relative path 'projects/p'",
    )
  })
})
