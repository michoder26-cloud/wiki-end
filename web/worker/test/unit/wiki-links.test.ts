// Ports of get_page_links / extract_graph_links tests in
// src-tauri/src/commands/search.rs plus web edge cases.
import { describe, expect, it } from "vitest"
import { pageLinks, parseLinks, type WikiFile } from "../../src/wiki"

const page = (rel: string, content: string): WikiFile => ({ rel, content })
const TARGET_ERROR = "Page links target must be an existing Markdown file under wiki/"

describe("parseLinks (search.rs:707-780)", () => {
  // search.rs:1831 graph_links_include_frontmatter_related_and_dedupe_body_links
  it("includes frontmatter related and dedupes body links", () => {
    expect(parseLinks('---\nrelated: [foo, "[[bar]]"]\n---\n# Page\n[[foo]]')).toEqual(["bar", "foo"])
    expect(
      parseLinks("---\r\nrelated:\r\n  - wiki/entities/alpha.md\r\n  - beta\r\n---\r\n# Page"),
    ).toEqual(["wiki/entities/alpha.md", "beta"])
  })

  it("keeps duplicate body links but not duplicate related entries (search.rs:716-724)", () => {
    expect(parseLinks("[[a]] [[a]] [[ b | label ]] [[]] [[ |x]]")).toEqual(["a", "a", "b"])
    expect(parseLinks("---\nrelated: [a, a, c]\n---\n[[a]]")).toEqual(["a", "c"])
  })

  it("stops at an unterminated wikilink", () => {
    expect(parseLinks("[[a]] [[b")).toEqual(["a"])
  })

  it("ignores scalar related values and stops a block list at a non-dash line", () => {
    expect(parseLinks("---\nrelated: solo\n---")).toEqual([])
    expect(parseLinks("---\nrelated:\n- x\ntags: [y]\n- z\n---")).toEqual(["x"])
    expect(parseLinks("---\nrelated: []\n---")).toEqual([])
    expect(parseLinks("---\nrelated: ['\"q\"', \"'r'\"]\n---")).toEqual(['"q"', "r"])
  })

  it("needs frontmatter at the very start and a closing fence", () => {
    expect(parseLinks(" ---\nrelated: [a]\n---")).toEqual([])
    expect(parseLinks("---\nrelated: [a]\n")).toEqual([])
  })
})

describe("pageLinks (search.rs:168-292)", () => {
  // search.rs:2294 page_links_resolve_outgoing_backlinks_and_missing_targets
  it("resolves outgoing, backlinks and missing targets", () => {
    const links = pageLinks(
      [
        page(
          "wiki/concepts/Alpha.md",
          "---\ntitle: Alpha\n---\n# Alpha\n\n[[Beta|label]], [[Alpha]], [[Title Only]], and [[Missing Page]].",
        ),
        page("wiki/concepts/Beta.md", "---\ntitle: Beta\n---\n# Beta\n\nBeta details."),
        page("wiki/concepts/different-filename.md", "---\ntitle: Title Only\n---\n# Title Only\n"),
        page("wiki/concepts/gamma.md", "---\ntitle: Gamma\n---\n# Gamma\n\nGamma references [[Alpha]] here."),
      ],
      "wiki/concepts/Alpha.md",
    )
    expect(links.outgoing).toHaveLength(1)
    expect(links.outgoing[0].title).toBe("Beta")
    expect(links.backlinks).toHaveLength(1)
    expect(links.backlinks[0].title).toBe("Gamma")
    expect(links.backlinks[0].snippet).toContain("Alpha")
    expect(links.missing).toHaveLength(2)
    expect(links.missing.some((e) => e.title === "Missing Page")).toBe(true)
    expect(links.missing.some((e) => e.title === "Title Only")).toBe(true)
  })

  // search.rs:2344 page_links_require_markdown_input_and_exact_reader_paths
  it("requires Markdown input and exact reader paths", () => {
    const pages = [
      page("wiki/concepts/current.md", "[[wiki/concepts/target.md]] [[target#section]]"),
      page("wiki/concepts/target.md", "# Target"),
      page("wiki/concepts/not-markdown.txt", "text"),
    ]
    const links = pageLinks(pages, "wiki/concepts/current.md")
    expect(links.outgoing).toHaveLength(1)
    expect(links.outgoing[0].path).toBe("wiki/concepts/target.md")
    expect(links.missing).toHaveLength(1)
    expect(links.missing[0].title).toBe("target#section")
    expect(() => pageLinks(pages, "wiki/concepts/not-markdown.txt")).toThrow("Markdown")
  })

  it("emits the serde shape with nulls", () => {
    const links = pageLinks(
      [page("wiki/a.md", "# A\n[[b]] [[gone]]"), page("wiki/b.md", "# B\nsee [[a]]")],
      "wiki/a.md",
    )
    expect(links).toEqual({
      outgoing: [{ title: "B", path: "wiki/b.md", snippet: null }],
      backlinks: [{ title: "B", path: "wiki/b.md", snippet: "# B see [[a]]" }],
      missing: [{ title: "gone", path: null, snippet: null }],
    })
    expect(Object.keys(links)).toEqual(["outgoing", "backlinks", "missing"])
    expect(Object.keys(links.outgoing[0])).toEqual(["title", "path", "snippet"])
  })

  it("rejects targets that are not existing case-sensitive .md files under wiki/", () => {
    const pages = [page("wiki/a.md", "# A"), page("wiki/UP.MD", "# Up")]
    expect(() => pageLinks(pages, "wiki/UP.MD")).toThrow(TARGET_ERROR)
    expect(() => pageLinks(pages, "wiki/missing.md")).toThrow(TARGET_ERROR)
    expect(() => pageLinks([page("schema.md", "# S")], "schema.md")).toThrow(TARGET_ERROR)
    expect(() => pageLinks(pages, "wiki")).toThrow(TARGET_ERROR)
  })

  it("skips self links and dedupes outgoing and missing (search.rs:221-262)", () => {
    const links = pageLinks(
      [page("wiki/a.md", "[[a]] [[a.md]] [[b]] [[b]] [[x]] [[x]]"), page("wiki/b.md", "# B")],
      "wiki/a.md",
    )
    expect(links.outgoing.map((e) => e.path)).toEqual(["wiki/b.md"])
    expect(links.missing.map((e) => e.title)).toEqual(["x"])
  })

  it("dedupes outgoing only when the same path is adjacent after the title sort (dedup_by)", () => {
    const links = pageLinks(
      [
        page("wiki/cur.md", "[[wiki/a/same.md]] [[wiki/b/same2.md]] [[wiki/a/same.md]]"),
        page("wiki/a/same.md", "# Same"),
        page("wiki/b/same2.md", "# Same"),
      ],
      "wiki/cur.md",
    )
    expect(links.outgoing.map((e) => e.path)).toEqual(["wiki/a/same.md", "wiki/b/same2.md", "wiki/a/same.md"])
  })

  it("resolves bare links by exact, case-sensitive filename, first in byte order", () => {
    const links = pageLinks(
      [
        page("wiki/cur.md", "[[t]] [[T]] [[wiki\\a\\t.md]]"),
        page("wiki/a/t.md", "# lower a"),
        page("wiki/B/t.md", "# upper B"),
      ],
      "wiki/cur.md",
    )
    expect(links.outgoing.map((e) => e.path)).toEqual(["wiki/a/t.md", "wiki/B/t.md"])
    expect(links.missing.map((e) => e.title)).toEqual(["T"])
  })

  it("sorts backlinks and missing by title in byte order and uses the current title for snippets", () => {
    const links = pageLinks(
      [
        page("wiki/hub.md", "---\ntitle: Hub Page\n---\n[[zz]] [[Zz]] [[éa]]"),
        page("wiki/z.md", "# zeta\nlinks [[hub]]"),
        page("wiki/y.md", "# Älpha\nlinks [[hub]]"),
        page("wiki/x.md", "# Beta\n" + "pad ".repeat(40) + "Hub Page here [[hub.md]]"),
      ],
      "wiki/hub.md",
    )
    expect(links.backlinks.map((e) => e.title)).toEqual(["Beta", "zeta", "Älpha"])
    expect(links.backlinks[0].snippet).toMatch(/^\.\.\..*Hub Page here \[\[hub\.md\]\]$/)
    expect(links.missing.map((e) => e.title)).toEqual(["Zz", "zz", "éa"])
  })

  it("follows frontmatter related links", () => {
    const links = pageLinks(
      [page("wiki/a.md", "---\nrelated:\n  - b\n  - \"[[c]]\"\n---\n# A"), page("wiki/b.md", "# B"), page("wiki/c.md", "# C")],
      "wiki/a.md",
    )
    expect(links.outgoing.map((e) => e.title)).toEqual(["B", "C"])
  })

  it("reports a page beyond the 10,000-page index as unavailable (search.rs:184, 214-216)", () => {
    const pages: WikiFile[] = []
    for (let i = 0; i < 10_000; i++) pages.push(page(`wiki/a${String(i).padStart(5, "0")}.md`, ""))
    pages.push(page("wiki/z-last.md", "# Last"))
    expect(() => pageLinks(pages, "wiki/z-last.md")).toThrow("Page is not available in the current wiki index")
    expect(pageLinks(pages, "wiki/a00000.md").outgoing).toEqual([])
  })
})
