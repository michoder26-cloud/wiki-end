// The vector branches of search_project (search.rs:434-472, 497-539, 794-926)
// as pure functions: chunk → page ranking, vector-only results, RRF fusion and
// the graph quota. Each test names the Rust test or line it mirrors.
import { describe, expect, it } from "vitest"
import {
  buildVectorSnippet,
  rankVectorPages,
  searchPages,
  vectorPageId,
  type ChunkHit,
  type PageVectorResult,
  type WikiFile,
} from "../../src/wiki"

const page = (rel: string, content: string): WikiFile => ({ rel, content })
const f = Math.fround
const hit = (page_id: string, chunk_index: number, score: number, text = `${page_id} ${chunk_index}`, heading = ""): ChunkHit => ({
  chunk_id: `${page_id}#${chunk_index}`,
  page_id,
  chunk_index,
  chunk_text: text,
  heading_path: heading,
  score: f(score),
})
const vr = (id: string, score: number, chunkText = "chunk", headingPath = ""): PageVectorResult => ({ id, score: f(score), chunkText, headingPath })

describe("rankVectorPages (search.rs:802 search_by_embedding)", () => {
  it("page score = top + min(0.3 * sum(rest), max(0, 1 - top)) in f32", () => {
    const ranked = rankVectorPages([hit("a", 0, 0.5), hit("a", 1, 0.4), hit("a", 2, 0.2), hit("b", 0, 0.6)], 10)
    const tail = f(f(0.4) + f(0.2))
    const a = f(f(0.5) + Math.min(f(tail * f(0.3)), Math.max(f(1 - f(0.5)), 0)))
    // a: 0.5 + min(0.18, 0.5) = 0.68 beats b's single 0.6 chunk
    expect(ranked.map((r) => [r.id, r.score])).toEqual([
      ["a", a],
      ["b", f(0.6)],
    ])
    expect(ranked[0].chunkText).toBe("a 0")
  })
  it("caps the tail bonus at 1 - top, so a page never passes 1", () => {
    const ranked = rankVectorPages([hit("a", 0, 0.9), hit("a", 1, 0.9), hit("a", 2, 0.9)], 10)
    expect(ranked[0].score).toBe(f(f(0.9) + f(1 - f(0.9))))
  })
  it("ties: chunks by index, pages by id; keeps topK pages", () => {
    const ranked = rankVectorPages([hit("c", 0, 0.5), hit("b", 0, 0.5)], 1)
    expect(ranked).toHaveLength(1)
    expect(ranked[0].id).toBe("b")
    const c = rankVectorPages([hit("c", 3, 0.5, "late"), hit("c", 1, 0.5, "early", "H")], 5)[0]
    expect([c.chunkText, c.headingPath]).toEqual(["early", "H"])
  })
  it("nothing in, nothing out", () => {
    expect(rankVectorPages([], 10)).toEqual([])
  })
})

describe("vectorPageId / buildVectorSnippet (search.rs:1768, 911)", () => {
  it("vector ids are wiki-relative paths without .md", () => {
    expect(vectorPageId("wiki/concepts/rag.md")).toBe("concepts/rag")
    expect(vectorPageId("wiki/A.MD")).toBe("A")
    expect(vectorPageId("wiki/notes.txt")).toBeUndefined()
    expect(vectorPageId("wiki/.md")).toBeUndefined()
  })
  // vector_snippet_empty_chunk_does_not_echo_query
  it("snippet: heading: first 160 chars..., empty chunk gives empty", () => {
    expect(buildVectorSnippet(vr("e", 0.5, "  ", "Heading"))).toBe("")
    expect(buildVectorSnippet(vr("e", 0.5, " line one\nline two ", ""))).toBe("line one line two")
    const long = "é".repeat(200)
    expect(buildVectorSnippet(vr("e", 0.5, long, " A > B "))).toBe(`A > B: ${"é".repeat(160)}...`)
  })
})

const PAGES = [
  page("wiki/concepts/both.md", "# Both\nalpha retrieval [[graph-friend]]"),
  page("wiki/concepts/token-only.md", "# Token Only\nalpha"),
  page("wiki/custom/deep-page.md", "---\ntitle: Deep Page\n---\n\n# Deep Page\n\nThe literal query is absent here. ![d](img.png)"),
  page("wiki/concepts/graph-friend.md", "# Graph Friend\nnothing"),
]

describe("searchPages with vector results", () => {
  it("an empty vector result list changes nothing (RRF only runs with vector hits)", () => {
    const keyword = searchPages(PAGES, "alpha", { topK: 20 })
    const withEmpty = searchPages(PAGES, "alpha", { topK: 20, vectorResults: [] })
    expect(JSON.stringify(withEmpty)).toBe(JSON.stringify(keyword))
    expect(withEmpty.vectorHits).toBe(0)
    expect(keyword.results.find((r) => r.path === "wiki/concepts/both.md")!.score).toBeGreaterThan(1)
  })

  // rrf_combines_token_and_vector_ranks_and_keeps_vector_score
  it("fuses token and vector ranks with 1/(60+rank) and keeps vectorScore", () => {
    const r = searchPages(PAGES.slice(0, 3), "alpha", {
      topK: 20,
      vectorResults: [vr("concepts/both", 0.95), vr("custom/deep-page", 0.8, "A semantic chunk explains it.", "Section > Detail")],
    })
    expect(r.vectorHits).toBe(2)
    expect(r.mode).toBe("hybrid")
    const byPath = Object.fromEntries(r.results.map((x) => [x.path, x]))
    expect(r.results[0].path).toBe("wiki/concepts/both.md")
    expect(byPath["wiki/concepts/both.md"].score).toBeCloseTo(1 / 61 + 1 / 61, 12)
    expect(byPath["wiki/concepts/both.md"].vectorScore).toBe(0.95)
    expect(byPath["wiki/concepts/token-only.md"].score).toBeCloseTo(1 / 62, 12)
    expect(byPath["wiki/concepts/token-only.md"].vectorScore).toBeUndefined()
    expect(byPath["wiki/custom/deep-page.md"].score).toBeCloseTo(1 / 62, 12)
  })

  // vector_only_materialization_uses_chunk_snippet_and_any_wiki_subdir
  it("adds vector-only pages with their title, chunk snippet, images and vectorScore", () => {
    const r = searchPages(PAGES.slice(2, 3), "zzz-nothing", {
      topK: 20,
      includeContent: true,
      vectorResults: [vr("custom/deep-page", 0.91, "A semantic chunk explains the actual reason for retrieval.", "Section > Detail")],
    })
    expect(r.mode).toBe("vector")
    expect(r.tokenHits).toBe(0)
    expect(r.results).toHaveLength(1)
    const only = r.results[0]
    expect(only.path).toBe("wiki/custom/deep-page.md")
    expect(only.title).toBe("Deep Page")
    expect(only.vectorScore).toBe(0.91)
    expect(only.snippet).toBe("Section > Detail: A semantic chunk explains the actual reason for retrieval.")
    expect(only.images).toEqual([{ url: "img.png", alt: "d" }])
    expect(only.content).toContain("Deep Page")
    expect(only.titleMatch).toBe(false)
    // serde field order: vectorScore sits between score and images
    expect(Object.keys(only)).toEqual(["path", "title", "snippet", "titleMatch", "score", "vectorScore", "images", "content"])
  })

  // vector_only_materialization_prefers_qualified_rows_over_legacy_rows
  it("prefers a path-qualified vector id over a legacy basename id", () => {
    const r = searchPages([page("wiki/entities/topic.md", "# Topic\n\nCurrent content.")], "zzz", {
      topK: 20,
      vectorResults: [vr("topic", 0.99, "Stale legacy chunk"), vr("entities/topic", 0.82, "Current qualified chunk")],
    })
    expect(r.results).toHaveLength(1)
    expect(r.results[0].vectorScore).toBe(0.82)
    expect(r.results[0].snippet).toContain("Current qualified chunk")
  })

  it("a legacy basename id still finds its page when the stem is unique", () => {
    const r = searchPages([page("wiki/entities/topic.md", "# Topic\n\nx")], "zzz", { topK: 20, vectorResults: [vr("topic", 0.7)] })
    expect(r.results.map((x) => [x.path, x.vectorScore])).toEqual([["wiki/entities/topic.md", 0.7]])
  })

  it("vector ids without a page are ignored but still count as vector hits", () => {
    const r = searchPages(PAGES.slice(0, 2), "alpha", { topK: 20, vectorResults: [vr("concepts/deleted-page", 0.9)] })
    expect(r.vectorHits).toBe(1)
    expect(r.results.map((x) => x.path).sort()).toEqual(["wiki/concepts/both.md", "wiki/concepts/token-only.md"])
    expect(r.results.every((x) => x.vectorScore === undefined)).toBe(true)
  })

  it("graph blending still runs after fusion (quota uses vectorHits)", () => {
    const r0 = searchPages(PAGES, "alpha", { topK: 4 })
    expect(r0.graphHits).toBe(1)
    const r = searchPages(PAGES, "alpha", { topK: 4, vectorResults: [vr("concepts/both", 0.9)] })
    expect(r.graphHits).toBe(1)
    expect(r.results.find((x) => x.path === "wiki/concepts/graph-friend.md")?.graphRelatedTo).toEqual(["Both"])
  })
})
