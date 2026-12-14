// Ports of the collect_related_pages tests in src-tauri/src/commands/fs.rs
// (fs.rs:2612-2761) plus web edge cases. Rust's fixtures put files directly
// under a wiki dir; here every rel carries the "wiki/" prefix.
import { describe, expect, it } from "vitest"
import { findRelatedPages, type WikiFile } from "../../src/wiki"

const page = (rel: string, content: string): WikiFile => ({ rel, content })

describe("findRelatedPages (fs.rs:1813-1935)", () => {
  // fs.rs:2613
  it("strategy 1: inline double-quoted sources", () => {
    const got = findRelatedPages(
      [
        page("wiki/concepts/rope.md", '---\ntitle: RoPE\nsources: ["test.md"]\n---\nbody\n'),
        page("wiki/concepts/unrelated.md", '---\ntitle: Unrelated\nsources: ["other.md"]\n---\nbody\n'),
      ],
      "test.md",
    )
    expect(got).toEqual(["wiki/concepts/rope.md"])
  })

  // fs.rs:2631
  it("strategy 1: single-quoted sources", () => {
    expect(
      findRelatedPages([page("wiki/concepts/rope.md", "---\ntitle: RoPE\nsources: ['test.md']\n---\nbody\n")], "test.md"),
    ).toEqual(["wiki/concepts/rope.md"])
  })

  // fs.rs:2642
  it("strategy 2: source summary page", () => {
    expect(
      findRelatedPages(
        [
          page("wiki/sources/test.md", "---\ntitle: Test Summary\n---\nbody\n"),
          page("wiki/concepts/unrelated.md", '---\ntitle: Unrelated\nsources: ["other.md"]\n---\nbody\n'),
        ],
        "test.md",
      ),
    ).toEqual(["wiki/sources/test.md"])
  })

  // fs.rs:2659
  it("strategy 3: multi-line YAML list", () => {
    expect(
      findRelatedPages(
        [page("wiki/concepts/rope.md", '---\ntitle: RoPE\nsources:\n  - test.md\n  - "other.md"\ntags: []\n---\nbody\n')],
        "test.md",
      ),
    ).toEqual(["wiki/concepts/rope.md"])
  })

  // fs.rs:2673
  it("strategy 3: no false positive on a title substring", () => {
    expect(
      findRelatedPages(
        [
          page(
            "wiki/concepts/rope.md",
            '---\ntitle: Analysis of test.md\ndescription: Discusses test.md in depth\nsources: ["other.md"]\n---\nbody\n',
          ),
          page("wiki/concepts/real-match.md", '---\ntitle: Real\nsources: ["test.md"]\n---\nbody\n'),
        ],
        "test.md",
      ),
    ).toEqual(["wiki/concepts/real-match.md"])
  })

  // fs.rs:2698
  it("strategy 3: stops at the next top-level field", () => {
    expect(
      findRelatedPages(
        [page("wiki/concepts/rope.md", "---\ntitle: RoPE\nsources:\n  - other.md\nnotes: See test.md for context\n---\nbody\n")],
        "test.md",
      ),
    ).toEqual([])
  })

  // fs.rs:2714
  it("returns empty when nothing matches", () => {
    expect(
      findRelatedPages([page("wiki/concepts/unrelated.md", '---\ntitle: X\nsources: ["other.md"]\n---\nbody\n')], "nonexistent.md"),
    ).toEqual([])
  })

  // fs.rs:2725
  it("skips index, log and overview", () => {
    expect(
      findRelatedPages(
        [
          page("wiki/index.md", '---\ntitle: Index\n---\n- [[Test]]\nsources: ["test.md"]\n'),
          page("wiki/log.md", "---\ntitle: Log\n---\nIngested test.md on 2026-01-01\n"),
          page("wiki/overview.md", "---\ntitle: Overview\n---\nCovers test.md and other.md\n"),
          page("wiki/concepts/real.md", '---\ntitle: Real\nsources: ["test.md"]\n---\nbody\n'),
        ],
        "test.md",
      ),
    ).toEqual(["wiki/concepts/real.md"])
  })

  // fs.rs:2753
  it("matches the filename case-insensitively", () => {
    expect(
      findRelatedPages([page("wiki/concepts/rope.md", '---\ntitle: RoPE\nsources: ["Test.md"]\n---\nbody\n')], "test.md"),
    ).toEqual(["wiki/concepts/rope.md"])
  })

  it("uses only the basename of a source path, and its stem for summaries (fs.rs:1821-1841)", () => {
    const pages = [
      page("wiki/sources/paper-2024-summary.md", "body"),
      page("wiki/concepts/c.md", "cites \"paper-2024.pdf\""),
      page("wiki/concepts/d.md", "cites raw/sources/paper-2024.pdf without quotes"),
    ]
    expect(findRelatedPages(pages, "raw/sources/Paper-2024.PDF")).toEqual([
      "wiki/concepts/c.md",
      "wiki/sources/paper-2024-summary.md",
    ])
  })

  it("uses the whole lowercased name as the stem when there is no dot", () => {
    expect(findRelatedPages([page("wiki/sources/readme-notes.md", "x")], "README")).toEqual([
      "wiki/sources/readme-notes.md",
    ])
    expect(findRelatedPages([page("wiki/sources/.bashrc-notes.md", "x")], ".bashrc")).toEqual([
      "wiki/sources/.bashrc-notes.md",
    ])
  })

  it("only considers case-sensitive .md files, includes hidden and nested dirs", () => {
    const pages = [
      page("wiki/concepts/a.MD", '"test.md"'),
      page("wiki/concepts/b.txt", '"test.md"'),
      page("wiki/.hidden/c.md", '"test.md"'),
      page("wiki/sources/deep/test-notes.md", "x"),
      page("wiki/deep/index.md", '"test.md"'),
    ]
    expect(findRelatedPages(pages, "test.md")).toEqual(["wiki/.hidden/c.md", "wiki/sources/deep/test-notes.md"])
  })

  it("does not read a CRLF frontmatter for strategy 3 (starts_with(\"---\\n\"))", () => {
    expect(findRelatedPages([page("wiki/x.md", "---\r\nsources:\r\n  - test.md\r\n---\r\n")], "test.md")).toEqual([])
    // Indented continuation, tab-indented and blank lines stay in the block.
    expect(findRelatedPages([page("wiki/y.md", "---\nsources:\n\n\t- test.md\n---\n")], "test.md")).toEqual([
      "wiki/y.md",
    ])
  })

  it("returns rels in walk order (files and dirs interleaved by name)", () => {
    const pages = ["wiki/b.md", "wiki/a-c.md", "wiki/a/x.md", "wiki/A.md"].map((rel) => page(rel, '"s.md"'))
    expect(findRelatedPages(pages, "s.md")).toEqual(["wiki/A.md", "wiki/a/x.md", "wiki/a-c.md", "wiki/b.md"])
  })

  it("checks the project path components for a sources dir when given (fs.rs:1864)", () => {
    const pages = [page("wiki/concepts/test-guide.md", "x")]
    expect(findRelatedPages(pages, "test.md")).toEqual([])
    expect(findRelatedPages(pages, "test.md", "/projects/sources")).toEqual(["wiki/concepts/test-guide.md"])
  })
})
