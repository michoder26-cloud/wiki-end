// Ports of the create_missing_wiki_page tests in src-tauri/src/commands/fs.rs
// (fs.rs:3043-3100) split over the pure helpers, plus edge cases.
import { describe, expect, it } from "vitest"
import {
  missingPageBody,
  missingPageDefaultBody,
  nextFreeStem,
  safeMissingPageStem,
  validateMissingPageContent,
  validateMissingPageTitle,
} from "../../src/wiki"

const TITLE_ERROR = "Missing-link page title must contain 1 to 200 characters"

/** The full Rust flow for one title, against a set of existing rels. */
function allocate(title: string, existing: Set<string>): string {
  const clean = validateMissingPageTitle(title)
  const stem = nextFreeStem(safeMissingPageStem(clean), (rel) => existing.has(rel))
  const rel = `wiki/concepts/${stem}.md`
  existing.add(rel)
  return rel
}

describe("missing-link page allocation", () => {
  // fs.rs:3044 missing_link_page_uses_safe_unique_cross_platform_names
  it("uses safe, unique, cross-platform names", () => {
    const existing = new Set<string>()
    expect(allocate("AUX: Safety / Notes?", existing)).toBe("wiki/concepts/AUX- Safety - Notes.md")
    expect(allocate("AUX: Safety / Notes?", existing)).toBe("wiki/concepts/AUX- Safety - Notes-2.md")
    expect(missingPageBody("AUX: Safety / Notes?", "# Draft", "2026-12-14")).toBe("# Draft")
  })

  // fs.rs:3066 missing_link_page_handles_reserved_cjk_and_traversal_titles_without_overwrite
  it("handles reserved, CJK and traversal titles without overwrite", () => {
    const existing = new Set(["wiki/concepts/Existing Page.md"])
    expect(allocate("AUX", existing)).toBe("wiki/concepts/page-AUX.md")
    expect(allocate("知识 图谱", existing)).toBe("wiki/concepts/知识 图谱.md")
    expect(allocate("../../escape", existing)).toBe("wiki/concepts/escape.md")
    expect(allocate("Existing Page", existing)).toBe("wiki/concepts/Existing Page-2.md")
  })

  // fs.rs:3092 missing_link_page_rejects_content_over_two_megabytes
  it("rejects content over two megabytes", () => {
    expect(() => validateMissingPageContent("x".repeat(2 * 1024 * 1024 + 1))).toThrow("2 MB")
    expect(() => validateMissingPageContent("x".repeat(2 * 1024 * 1024))).not.toThrow()
  })

  it("counts the 2 MB limit in UTF-8 bytes (value.len())", () => {
    // 1,048,577 chars but 2,097,154 bytes.
    expect(() => validateMissingPageContent("é".repeat(1024 * 1024 + 1))).toThrow(
      "Missing-link page content exceeds the 2 MB limit",
    )
    expect(() => validateMissingPageContent(undefined)).not.toThrow()
  })
})

describe("validateMissingPageTitle (fs.rs:1421-1435)", () => {
  it("trims, then requires 1 to 200 chars counted as code points", () => {
    expect(() => validateMissingPageTitle("")).toThrow(TITLE_ERROR)
    expect(() => validateMissingPageTitle(" 　\t")).toThrow(TITLE_ERROR)
    expect(() => validateMissingPageTitle("a".repeat(201))).toThrow(TITLE_ERROR)
    expect(validateMissingPageTitle("😀".repeat(200))).toBe("😀".repeat(200))
    expect(validateMissingPageTitle("  Hello  ")).toBe("Hello")
  })

  it("turns control chars into spaces and trims again", () => {
    expect(validateMissingPageTitle("a\u0001b\u007f")).toBe("a b")
    // A lone control char passes the first check and becomes empty.
    expect(validateMissingPageTitle("\u0001")).toBe("")
  })
})

describe("safeMissingPageStem (fs.rs:1496-1535)", () => {
  it("replaces reserved and control chars with '-', whitespace with ' '", () => {
    expect(safeMissingPageStem('a<b>c:d"e/f\\g|h?i*j')).toBe("a-b-c-d-e-f-g-h-i-j")
    expect(safeMissingPageStem("a\tb　c d")).toBe("a-b c d")
  })

  it("collapses runs of '-' and trims spaces, dots and dashes", () => {
    expect(safeMissingPageStem("a---b")).toBe("a-b")
    expect(safeMissingPageStem(" .-a. -")).toBe("a")
    expect(safeMissingPageStem("..")).toBe("untitled")
    expect(safeMissingPageStem("")).toBe("untitled")
  })

  it("prefixes Windows device names, ASCII case-insensitively", () => {
    expect(safeMissingPageStem("nul")).toBe("page-nul")
    expect(safeMissingPageStem("Con.txt")).toBe("page-Con.txt")
    expect(safeMissingPageStem("COM1")).toBe("page-COM1")
    expect(safeMissingPageStem("lpt9.md")).toBe("page-lpt9.md")
    expect(safeMissingPageStem("COM0")).toBe("COM0")
    expect(safeMissingPageStem("COM10")).toBe("COM10")
    expect(safeMissingPageStem("COM²")).toBe("COM²")
    expect(safeMissingPageStem("AUX-1")).toBe("AUX-1")
  })

  it("caps the stem at 120 code points after the prefix", () => {
    expect(safeMissingPageStem("😀".repeat(130))).toBe("😀".repeat(120))
    expect(safeMissingPageStem("CON." + "x".repeat(200))).toBe(("page-CON." + "x".repeat(200)).slice(0, 120))
  })
})

describe("nextFreeStem (fs.rs:1453-1463)", () => {
  it("returns the stem itself when free", () => {
    expect(nextFreeStem("a", () => false)).toBe("a")
  })

  it("tries -2 through -9999 and then fails", () => {
    const calls: string[] = []
    expect(() =>
      nextFreeStem("a", (rel) => {
        calls.push(rel)
        return true
      }),
    ).toThrow("Could not allocate a unique wiki page filename")
    expect(calls[0]).toBe("wiki/concepts/a.md")
    expect(calls[1]).toBe("wiki/concepts/a-2.md")
    expect(calls.at(-1)).toBe("wiki/concepts/a-9999.md")
    // 9998 checks in the loop (a.md .. a-9998.md) plus the final check of a-9999.
    expect(calls).toHaveLength(9_999)
  })

  it("accepts the last slot", () => {
    expect(nextFreeStem("a", (rel) => rel !== "wiki/concepts/a-9999.md")).toBe("a-9999")
  })
})

describe("missingPageDefaultBody (fs.rs:1464-1471)", () => {
  it("writes the concept template with the injected UTC date", () => {
    expect(missingPageDefaultBody('Say "hi" \\ there', "2026-12-14")).toBe(
      '---\ntype: concept\ntitle: "Say \\"hi\\" \\ there"\ncreated: 2026-12-14\nupdated: 2026-12-14\ntags: []\nrelated: []\n---\n\n# Say "hi" \\ there\n',
    )
  })

  it("accepts a Date and formats it in UTC", () => {
    expect(missingPageDefaultBody("T", new Date("2026-12-14T23:30:00-05:00"))).toContain("created: 2026-12-15\n")
  })

  it("uses the default body when content is missing or Rust-blank", () => {
    const def = missingPageDefaultBody("T", "2026-01-02")
    expect(missingPageBody("T", undefined, "2026-01-02")).toBe(def)
    expect(missingPageBody("T", " \n　", "2026-01-02")).toBe(def)
    expect(missingPageBody("T", "﻿", "2026-01-02")).toBe("﻿")
  })
})
