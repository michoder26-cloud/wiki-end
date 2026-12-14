// Ports of the Rust #[test]s in src-tauri/src/commands/search.rs plus web
// edge cases. Each test names the Rust test or source line it mirrors.
import { describe, expect, it } from "vitest"
import {
  buildSnippet,
  extractImageRefs,
  extractTitle,
  graphResultQuota,
  searchMode,
  searchPages,
  tokenizeQuery,
  type WikiFile,
} from "../../src/wiki"

const page = (rel: string, content: string): WikiFile => ({ rel, content })

describe("tokenizeQuery (search.rs:995)", () => {
  // search.rs:1816 tokenizes_cjk_bigrams_and_chars
  it("tokenizes CJK bigrams and chars", () => {
    const tokens = tokenizeQuery("默会知识")
    expect(tokens).toContain("默会")
    expect(tokens).toContain("知识")
    expect(tokens).toContain("默")
  })

  it("drops stop words and one-char tokens, lowercases, sorts by bytes, dedupes", () => {
    expect(tokenizeQuery("What is the Attention of a model? attention")).toEqual([
      "attention",
      "model",
    ])
  })

  it("returns the BTreeSet byte order, not UTF-16 order", () => {
    // U+FF21 (fullwidth A, 3 UTF-8 bytes) sorts before U+1F600 (4 bytes, a
    // surrogate pair in UTF-16 that JS's default sort would put first).
    expect(tokenizeQuery("😀😀 ＡＡ")).toEqual(["ａａ", "😀😀"])
  })

  it("splits on ASCII punctuation and the CJK punctuation list (search.rs:1029)", () => {
    expect(tokenizeQuery("foo-bar，baz…qux")).toEqual(["bar", "baz", "foo", "qux"])
  })

  it("keeps a two-char CJK token whole and drops CJK stop-word chars (search.rs:1008-1016)", () => {
    expect(tokenizeQuery("知识")).toEqual(["知识"])
    // 的 is a stop word, so it is not emitted as a single char.
    expect(tokenizeQuery("知识的图")).toEqual(["图", "的图", "知", "知识", "知识的图", "识", "识的"])
  })

  it("treats U+3000 as whitespace but not U+FEFF", () => {
    expect(tokenizeQuery("ab　cd")).toEqual(["ab", "cd"])
    expect(tokenizeQuery("ab﻿cd")).toEqual(["ab﻿cd"])
  })
})

describe("extractImageRefs (search.rs:1147)", () => {
  // search.rs:1824 extracts_image_refs_without_duplicates
  it("extracts image refs without duplicates", () => {
    const refs = extractImageRefs("![a](wiki/media/x.png)\n![b](wiki/media/x.png)")
    expect(refs).toHaveLength(1)
    expect(refs[0].alt).toBe("a")
  })

  it("skips urls with whitespace and stops at an unterminated ref", () => {
    expect(extractImageRefs("![a](x y.png) ![b](ok.png) ![c](never")).toEqual([
      { url: "ok.png", alt: "b" },
    ])
    expect(extractImageRefs("![a](　)")).toEqual([])
  })
})

describe("extractTitle (search.rs:1118)", () => {
  // search.rs:1842 extract_title_uses_frontmatter_or_heading_not_body_title_lines
  it("uses frontmatter or heading, not body title lines", () => {
    expect(
      extractTitle("---\ntitle: Real Title\n---\n\ntitle: Body Label\n# Heading", "fallback-name.md"),
    ).toBe("Real Title")
    expect(extractTitle("intro\ntitle: Body Label\n# Real Heading", "fallback-name.md")).toBe(
      "Real Heading",
    )
    expect(extractTitle("plain body", "vector-database.md")).toBe("vector database")
  })

  it("handles CRLF frontmatter and quoted titles", () => {
    expect(extractTitle("---\r\ntitle: \"Quoted\"\r\n---\r\n# H", "x.md")).toBe("Quoted")
    expect(extractTitle("---\ntitle: '\"Mixed\"'\n---", "x.md")).toBe('"Mixed"')
  })

  it("ignores headings inside an unterminated frontmatter", () => {
    expect(extractTitle("---\nkey: v\n# Not A Title", "my-page.md")).toBe("my page")
  })

  it("does not treat a BOM as whitespace (Rust trim keeps U+FEFF)", () => {
    expect(extractTitle("﻿# Hi", "a-b.md")).toBe("a b")
  })

  it("strips repeated .md suffixes in the fallback (trim_end_matches)", () => {
    expect(extractTitle("", "a-b.md.md")).toBe("a b")
    expect(extractTitle("", "A.MD")).toBe("A.MD")
  })

  it("does not treat a bare # line as a heading (strip_prefix(\"# \") after trim)", () => {
    expect(extractTitle("#   \nbody", "x.md")).toBe("x")
  })
})

describe("buildSnippet (search.rs:1718)", () => {
  it("is char based on multi-byte text", () => {
    const content = "😀".repeat(100) + "needle" + "😀".repeat(100)
    expect(buildSnippet(content, "needle")).toBe(
      "..." + "😀".repeat(80) + "needle" + "😀".repeat(80) + "...",
    )
  })

  it("replaces newlines and falls back to the start when nothing matches", () => {
    expect(buildSnippet("a\nb", "zzz")).toBe("a b")
    expect(buildSnippet("", "x")).toBe("")
  })

  it("mirrors Rust's byte-offset quirk when lowercasing changes UTF-8 length", () => {
    // U+0130 is 2 bytes but lowercases to 3, so the match offset found in
    // the lowercased text points 100 bytes further into the original.
    const content = "İ".repeat(100) + "x".repeat(200) + "needle" + "y".repeat(200)
    expect(buildSnippet(content, "needle")).toBe("..." + "y".repeat(166) + "...")
  })

  it("uses the last char when the offset runs past the content", () => {
    const content = "İ".repeat(10) + "abc"
    expect(buildSnippet(content, "abc")).toBe(content)
  })
})

describe("searchMode and graphResultQuota", () => {
  // search.rs:2109 search_mode_distinguishes_keyword_vector_and_hybrid
  it("distinguishes keyword, vector and hybrid", () => {
    expect(searchMode(false, 0, 0)).toBe("keyword")
    expect(searchMode(true, 3, 0)).toBe("vector")
    expect(searchMode(false, 3, 0)).toBe("hybrid")
    expect(searchMode(false, 0, 1)).toBe("hybrid")
  })

  // search.rs:2117 graph_quota_scales_from_thirty_to_fifteen_percent
  it("scales the graph quota from thirty to fifteen percent", () => {
    expect(graphResultQuota(1, 0)).toBe(0)
    expect(graphResultQuota(20, 0)).toBe(6)
    expect(graphResultQuota(20, 10)).toBe(5)
    expect(graphResultQuota(20, 20)).toBe(3)
    expect(graphResultQuota(10, 100)).toBe(2)
    expect(graphResultQuota(2, 0)).toBe(1)
  })
})

describe("searchPages (search.rs:327)", () => {
  // search.rs:2219 keyword_search_prefers_filename_exact_match
  it("prefers a filename exact match", () => {
    const out = searchPages(
      [
        page("wiki/concepts/attention.md", "---\ntitle: Attention\n---\n\n# Attention\n\nbody about attention."),
        page("wiki/concepts/random.md", "---\ntitle: Random\n---\n\n# Random\n\nattention is mentioned briefly."),
      ],
      "attention",
      { topK: 20 },
    )
    expect(out.mode).toBe("keyword")
    expect(out.results[0].title).toBe("Attention")
    expect(out.results[0].titleMatch).toBe(true)
    expect(out.results[0].score).toBeGreaterThan(100)
  })

  // search.rs:2250 keyword_search_always_blends_available_graph_neighbors
  it("always blends available graph neighbors", () => {
    const out = searchPages(
      [
        page(
          "wiki/concepts/agent.md",
          "---\ntitle: Agent Runtime\n---\n\n# Agent Runtime\n\nagent runtime details. [[Tool Registry]]",
        ),
        page("wiki/concepts/tool-registry.md", "---\ntitle: Tool Registry\n---\n\n# Tool Registry\n\nDefines callable tools."),
        page("wiki/concepts/unrelated.md", "---\ntitle: Unrelated\n---\n\n# Unrelated\n\nNo graph connection."),
      ],
      "agent runtime",
      { topK: 10 },
    )
    expect(out.mode).toBe("hybrid")
    expect(out.graphHits).toBe(1)
    expect(out.results.some((r) => r.title === "Agent Runtime")).toBe(true)
    expect(
      out.results.some(
        (r) =>
          r.title === "Tool Registry" &&
          r.snippet.includes("Graph neighbor") &&
          JSON.stringify(r.graphRelatedTo) === JSON.stringify(["Agent Runtime"]),
      ),
    ).toBe(true)
    expect(out.results.some((r) => r.title === "Unrelated")).toBe(false)
  })

  // search.rs:2379 keyword_search_handles_cjk_bigram_queries
  it("handles CJK bigram queries", () => {
    const out = searchPages(
      [page("wiki/concepts/tacit.md", "---\ntitle: 默会知识\n---\n\n# 默会知识\n\n默会知识强调难以言明的实践经验。")],
      "默会知识",
      { topK: 20 },
    )
    expect(out.results[0].title).toBe("默会知识")
    expect(out.results[0].snippet).toContain("默会知识")
  })

  // search.rs:2403 keyword_search_phrase_in_content_beats_scattered_tokens
  it("ranks a phrase in content above scattered tokens", () => {
    const out = searchPages(
      [
        page("wiki/concepts/phrase.md", "---\ntitle: Phrase\n---\n\n# Phrase\n\nThe phrase vector database appears together."),
        page("wiki/concepts/scattered.md", "---\ntitle: Scattered\n---\n\n# Scattered\n\nvector appears here. database appears later."),
      ],
      "vector database",
      { topK: 20 },
    )
    expect(out.results[0].title).toBe("Phrase")
  })

  it("rejects an empty or Rust-whitespace query (search.rs:334)", () => {
    expect(() => searchPages([], "", {})).toThrow("query is required")
    expect(() => searchPages([], " \t\n　\u0085", {})).toThrow("query is required")
    // U+FEFF is not Rust whitespace, so this is a real (if odd) query.
    expect(searchPages([], "﻿", {}).results).toEqual([])
  })

  it("emits the serde shape: field order, omitted optionals, no vector fields", () => {
    const out = searchPages(
      [page("wiki/a.md", "# Alpha\n\nalpha body ![pic](wiki/media/p.png)")],
      "alpha",
      {},
    )
    expect(Object.keys(out)).toEqual(["mode", "results", "tokenHits", "vectorHits", "graphHits"])
    expect(out.vectorHits).toBe(0)
    expect(Object.keys(out.results[0])).toEqual(["path", "title", "snippet", "titleMatch", "score", "images"])
    expect(out.results[0].images).toEqual([{ url: "wiki/media/p.png", alt: "pic" }])
    const withContent = searchPages([page("wiki/a.md", "# Alpha")], "alpha", { includeContent: true })
    expect(Object.keys(withContent.results[0])).toEqual([
      "path",
      "title",
      "snippet",
      "titleMatch",
      "score",
      "images",
      "content",
    ])
    expect(withContent.results[0].content).toBe("# Alpha")
  })

  it("computes the exact Rust score (search.rs:960-970)", () => {
    // filename exact 200 + title phrase 50 + 3 content phrase occ * 20 +
    // title tokens 1 * 5 + content tokens 1 * 1
    const out = searchPages([page("wiki/x/foo.md", "# Foo\nfoo foo")], "foo", {})
    expect(out.results[0].score).toBe(200 + 50 + 60 + 5 + 1)
    expect(out.results[0].snippet).toBe("# Foo foo foo")
  })

  it("clamps topK to 1..50 (search.rs:337)", () => {
    const pages = Array.from({ length: 60 }, (_, i) => page(`wiki/p${String(i).padStart(2, "0")}.md`, "zebra"))
    expect(searchPages(pages, "zebra", { topK: 0 }).results).toHaveLength(1)
    expect(searchPages(pages, "zebra", { topK: 500 }).results).toHaveLength(50)
    expect(searchPages(pages, "zebra", {}).results).toHaveLength(20)
    expect(searchPages(pages, "zebra", {}).tokenHits).toBe(60)
  })

  it("sorts equal scores by path in byte order", () => {
    const out = searchPages([page("wiki/b.md", "zebra"), page("wiki/a.md", "zebra"), page("wiki/B.md", "zebra")], "zebra", {})
    expect(out.results.map((r) => r.path)).toEqual(["wiki/B.md", "wiki/a.md", "wiki/b.md"])
  })

  it("applies the extension rule case-insensitively and includes hidden dirs (search.rs:354-361)", () => {
    const out = searchPages(
      [
        page("wiki/upper.MD", "zebra"),
        page("wiki/.hidden/h.md", "zebra"),
        page("wiki/.md", "zebra"),
        page("wiki/notes.txt", "zebra"),
        page("raw/sources/s.md", "zebra"),
      ],
      "zebra",
      {},
    )
    expect(out.results.map((r) => r.path).sort()).toEqual(["wiki/.hidden/h.md", "wiki/upper.MD"])
  })

  it("stops after 10,000 Markdown files in walk order (search.rs:363-369)", () => {
    const pages: WikiFile[] = []
    for (let i = 0; i < 10_001; i++) pages.push(page(`wiki/p${String(i).padStart(5, "0")}.md`, "needle"))
    pages.push(page("wiki/aaa.txt", "needle"))
    const out = searchPages(pages.reverse(), "needle", { topK: 50 })
    expect(out.tokenHits).toBe(10_000)
    expect(out.results.some((r) => r.path === "wiki/p10000.md")).toBe(false)
  })

  it("returns an empty keyword response when nothing matches", () => {
    const out = searchPages([page("wiki/a.md", "")], "anything", {})
    expect(out).toEqual({ mode: "keyword", results: [], tokenHits: 0, vectorHits: 0, graphHits: 0 })
  })

  it("keeps an existing result that is also a graph candidate, adding graphRelatedTo (search.rs:659-668)", () => {
    // topK 2: seeds are a and b; c ranks third, is a neighbor of a, so it
    // takes the graph slot and keeps its own keyword row.
    const out = searchPages(
      [
        page("wiki/a.md", "# A\nkiwi kiwi kiwi [[c]]"),
        page("wiki/b.md", "# B\nkiwi"),
        page("wiki/c.md", "# C\nkiwi"),
      ],
      "kiwi",
      { topK: 2 },
    )
    expect(out.graphHits).toBe(1)
    expect(out.results.map((r) => r.path)).toEqual(["wiki/a.md", "wiki/c.md"])
    expect(out.results[1].graphRelatedTo).toEqual(["A"])
    expect(out.results[1].snippet).not.toContain("Graph neighbor")
    expect(Object.keys(out.results[1]).at(-1)).toBe("graphRelatedTo")
  })

  it("does not count self links or unresolved links as graph edges", () => {
    const out = searchPages([page("wiki/a.md", "# A\nkiwi [[a]] [[nowhere]]"), page("wiki/z.md", "# Z")], "kiwi", {})
    expect(out.graphHits).toBe(0)
    expect(out.mode).toBe("keyword")
  })
})
