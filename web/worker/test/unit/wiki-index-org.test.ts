// Ports of rebuild_wiki_index (src-tauri/src/commands/project_maintenance.rs)
// and org_to_markdown (src-tauri/src/commands/fs.rs) tests plus edge cases.
import { describe, expect, it } from "vitest"
import { frontmatterValue, orgToMarkdown, rebuildWikiIndex, type WikiFile } from "../../src/wiki"

const page = (rel: string, content: string): WikiFile => ({ rel, content })

describe("rebuildWikiIndex (project_maintenance.rs:294-355)", () => {
  // project_maintenance.rs:29 rebuilds_index_from_page_frontmatter
  it("rebuilds the index from page frontmatter", () => {
    const result = rebuildWikiIndex([
      page("wiki/entities/a.md", "---\ntype: entity\ntitle: Alpha\n---\nBody"),
      page("wiki/concepts/a.md", "---\ntype: concept\ntitle: Also Alpha\n---\nBody"),
    ])
    expect(result.pages).toBe(2)
    expect(result.content).toContain("## entity")
    expect(result.content).toContain("[[entities/a|Alpha]]")
    expect(result.content).toContain("[[concepts/a|Also Alpha]]")
    expect(result).toEqual({
      content: "# Wiki Index\n\n## concept\n\n- [[concepts/a|Also Alpha]]\n\n## entity\n\n- [[entities/a|Alpha]]\n\n",
      pages: 2,
      groups: 2,
    })
  })

  it("writes only the header for an empty wiki", () => {
    expect(rebuildWikiIndex([])).toEqual({ content: "# Wiki Index\n\n", pages: 0, groups: 0 })
  })

  it("falls back to 'other' and the file stem, and skips index/overview/log anywhere", () => {
    const result = rebuildWikiIndex([
      page("wiki/index.md", "---\ntype: x\n---"),
      page("wiki/sub/Overview.md", "---\ntype: x\n---"),
      page("wiki/sub/LOG.md", "---\ntype: x\n---"),
      page("wiki/notes/plain.md", "no frontmatter"),
      page("wiki/notes/x.y.md", "---\r\ntitle: Dotted\r\n---\r\n"),
      page("wiki/upper.MD", "---\ntype: x\n---"),
      page("wiki/.md", "---\ntype: x\n---"),
      page("wiki/readme.txt", "---\ntype: x\n---"),
      page("raw/sources/s.md", "---\ntype: x\n---"),
    ])
    expect(result.content).toBe("# Wiki Index\n\n## other\n\n- [[notes/x.y|Dotted]]\n- [[notes/plain|plain]]\n\n")
    expect(result.pages).toBe(2)
    expect(result.groups).toBe(1)
  })

  it("sorts groups by bytes and pages by lowercased title, keeping walk order on ties", () => {
    const result = rebuildWikiIndex([
      page("wiki/z/same.md", "---\ntype: concept\ntitle: same\n---"),
      page("wiki/a/same.md", "---\ntype: concept\ntitle: Same\n---"),
      page("wiki/b.md", "---\ntype: Concept\ntitle: b\n---"),
      page("wiki/c.md", "---\ntype: concept\ntitle: Ápple\n---"),
      page("wiki/d.md", "---\ntype: concept\ntitle: apple\n---"),
    ])
    expect(result.content).toBe(
      "# Wiki Index\n\n## Concept\n\n- [[b|b]]\n\n## concept\n\n- [[d|apple]]\n- [[a/same|Same]]\n- [[z/same|same]]\n- [[c|Ápple]]\n\n",
    )
    expect(result.groups).toBe(2)
  })
})

describe("frontmatterValue (project_maintenance.rs:276-285)", () => {
  it("returns the first line whose trimmed key matches, trimmed of quotes", () => {
    expect(frontmatterValue("---\ntitle: \"'Q'\"\n---", "title")).toBe("Q")
    expect(frontmatterValue("---\n  title : a: b \n---", "title")).toBe("a: b")
    expect(frontmatterValue("---\ntitle:\ntitle: later\n---", "title")).toBeUndefined()
    expect(frontmatterValue("---\ntitle: x\n", "title")).toBeUndefined()
    expect(frontmatterValue("\n---\ntitle: x\n---", "title")).toBeUndefined()
    expect(frontmatterValue("---\nTitle: x\n---", "title")).toBeUndefined()
  })
})

describe("orgToMarkdown (fs.rs:246-364)", () => {
  // fs.rs:2325 org_to_markdown_preserves_common_elements_without_executing_source_blocks
  it("preserves common elements without executing source blocks", () => {
    const input =
      "#+TITLE: Research Notes\r\n#+AUTHOR: Ada\r\n* TODO Topic :rust:notes:\r\nParagraph with [[https://example.com][reference]] and [[file:local.pdf]].\r\n- [ ] Verify\r\n| Name | Value |\r\n|------+-------|\r\n| A    | 1     |\r\n#+BEGIN_SRC sh\r\necho never-run\r\n#+END_SRC\r\n"
    const output = orgToMarkdown(input)
    expect(output).toContain("# Research Notes")
    expect(output).toContain("**Author:** Ada")
    expect(output).toContain("# TODO Topic :rust:notes:")
    expect(output).toContain("[reference](https://example.com)")
    expect(output).toContain("<file:local.pdf>")
    expect(output).toContain("|------|-------|")
    expect(output).toContain("```sh\necho never-run\n```")
  })

  // fs.rs:2338 org_to_markdown_closes_unterminated_source_block_and_keeps_unknown_lines
  it("closes an unterminated source block and keeps unknown lines", () => {
    const output = orgToMarkdown("#+OPTIONS: toc:nil\n#+CUSTOM: kept\n* Heading\n#+BEGIN_SRC python\nprint('text only')")
    expect(output).not.toContain("OPTIONS")
    expect(output).toContain("**Custom:** kept")
    expect(output.endsWith("```")).toBe(true)
  })

  it("produces the exact Rust output for a mixed document", () => {
    const input = [
      "#+title: Lower Key",
      "#+PROPERTY: x 1",
      "#+my_key:",
      "******* Deep",
      "*bold* not a heading",
      "  #+begin_example",
      "  * kept verbatim [[x]]",
      "  #+end_example",
      "#+BEGIN_QUOTE",
      "q",
      "#+END_QUOTE",
      "#+BEGIN_SRC",
      "x",
      "#+END_SRC",
      "| a | b |",
      "|---+---|",
      "a [[t][d]] b [[open",
      "",
    ].join("\r")
    expect(orgToMarkdown(input)).toBe(
      [
        "# Lower Key",
        "**My key:** ",
        "###### Deep",
        "*bold* not a heading",
        "```text",
        "  * kept verbatim [[x]]",
        "```",
        "```text",
        "q",
        "```",
        "```",
        "x",
        "```",
        "| a | b |",
        "|---|---|",
        "a [d](t) b [[open",
      ].join("\n"),
    )
  })

  it("returns an empty string for empty input", () => {
    expect(orgToMarkdown("")).toBe("")
    expect(orgToMarkdown("\n")).toBe("")
  })
})
