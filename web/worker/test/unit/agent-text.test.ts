// Pure helpers of the chat agent's server tools (src-tauri/src/agent/tools.rs,
// skills.rs, runtime.rs). Each block names the Rust function it mirrors.
import { describe, expect, it } from "vitest"
import {
  collapseMarkdownPreview,
  extractFrontmatterList,
  extractMarkdownTitle,
  extractWikilinks,
  graphQueryTerms,
  isPublicReadRel,
  isSafeRelativeSkillPath,
  normalizeRelPath,
  normalizeSkillName,
  normalizeWikiLink,
  normalizeWikiWritePath,
  normalizeWorkspaceWritePath,
  skillNameLike,
  snippetAroundByte,
  sourceQueryTerms,
  splitFrontmatter,
  toolQuery,
  toolTopK,
  trimText,
  yamlStringField,
} from "../../src/agent/text"
import { buildKnowledgeGraphSnapshot } from "../../src/agent/knowledge"

const err = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    return String(e)
  }
  throw new Error("expected a rejection")
}

describe("tool_query / tool_top_k (tools.rs:642-659)", () => {
  it("trims the query and rejects empty", () => {
    expect(toolQuery({ query: "  a b \n" }, "wiki.search")).toBe("a b")
    expect(err(() => toolQuery({ query: "   " }, "graph.search"))).toBe("graph.search requires query")
    expect(err(() => toolQuery({}, "source.search"))).toBe("source.search requires query")
    expect(err(() => toolQuery({ query: 5 }, "wiki.search"))).toBe("wiki.search requires query")
  })
  it("topK defaults to 5, accepts top_k, clamps to 1..10", () => {
    expect(toolTopK({})).toBe(5)
    expect(toolTopK({ topK: 0 })).toBe(1)
    expect(toolTopK({ topK: 99 })).toBe(10)
    expect(toolTopK({ top_k: 3 })).toBe(3)
    expect(toolTopK({ topK: -2 })).toBe(5)
    expect(toolTopK({ topK: "7" })).toBe(5)
    expect(toolTopK({ topK: 2.5 })).toBe(5)
  })
})

describe("normalize_rel_path / is_public_read_rel (tools.rs:2699-2721)", () => {
  it("trims, turns backslashes into slashes, drops leading slashes", () => {
    expect(normalizeRelPath("  //wiki\\a.md ")).toBe("wiki/a.md")
  })
  it("public reads exclude hidden segments", () => {
    expect(isPublicReadRel("wiki/a.md")).toBe(true)
    expect(isPublicReadRel("raw/sources/x.txt")).toBe(true)
    expect(isPublicReadRel("schema.md")).toBe(true)
    expect(isPublicReadRel("wiki/../x.md")).toBe(false)
    expect(isPublicReadRel("wiki/.cache/a.md")).toBe(false)
    expect(isPublicReadRel(".llm-wiki/a.md")).toBe(false)
  })
})

describe("normalize_wiki_write_path (tools.rs:2723)", () => {
  it("accepts a Markdown file under wiki/", () => {
    expect(normalizeWikiWritePath(" wiki\\queries\\new-page.md ")).toBe("wiki/queries/new-page.md")
    // Desktop on Windows/macOS (case-insensitive disks) lands these in wiki/;
    // the web file store is case-sensitive, so the folder is spelled wiki.
    expect(normalizeWikiWritePath("WIKI/A.MD")).toBe("wiki/A.MD")
    expect(normalizeWikiWritePath("Wiki/topics/x.md")).toBe("wiki/topics/x.md")
  })
  it("rejects every unsafe shape with the Rust message", () => {
    const inside = "wiki.write_page path must stay inside the project"
    expect(err(() => normalizeWikiWritePath("/wiki/absolute.md"))).toBe(inside)
    expect(err(() => normalizeWikiWritePath("\\wiki\\a.md"))).toBe(inside)
    const md = "wiki.write_page path must be a Markdown file under wiki/"
    expect(err(() => normalizeWikiWritePath("raw/sources/a.md"))).toBe(md)
    expect(err(() => normalizeWikiWritePath("wiki/a.txt"))).toBe(md)
    expect(err(() => normalizeWikiWritePath("../secret.md"))).toBe(md)
    expect(err(() => normalizeWikiWritePath("wiki/../secret.md"))).toBe("wiki.write_page cannot write hidden paths")
    expect(err(() => normalizeWikiWritePath("wiki/.hidden/a.md"))).toBe("wiki.write_page cannot write hidden paths")
    expect(err(() => normalizeWikiWritePath("wiki//a.md"))).toBe("wiki.write_page path contains an empty segment")
    expect(err(() => normalizeWikiWritePath("wiki/topic./a.md"))).toBe(
      "wiki.write_page path contains a segment ending with a space or dot, which is not portable to Windows",
    )
    expect(err(() => normalizeWikiWritePath("wiki/topic /a.md"))).toBe(
      "wiki.write_page path contains a segment ending with a space or dot, which is not portable to Windows",
    )
    for (const bad of ["wiki/a:b.md", "wiki/a?b.md", "wiki/a*b.md", "wiki/a|b.md", "wiki/a\u0001b.md"]) {
      expect(err(() => normalizeWikiWritePath(bad))).toBe("wiki.write_page path contains characters that are invalid on Windows")
    }
    for (const bad of ["wiki/aux.md", "wiki/con.md", "wiki/COM1.md", "wiki/lpt9.x.md"]) {
      expect(err(() => normalizeWikiWritePath(bad))).toBe("wiki.write_page path uses a Windows reserved device name")
    }
  })
})

describe("normalize_workspace_write_path (tools.rs:2750)", () => {
  it("accepts relative files, stripping a leading slash like Rust", () => {
    expect(normalizeWorkspaceWritePath("cover-image/cover.svg")).toBe("cover-image/cover.svg")
    expect(normalizeWorkspaceWritePath("/out.txt")).toBe("out.txt")
  })
  it("refuses wiki/, raw/, hidden, traversal and non-portable names", () => {
    const rel = "workspace.write_file path must be a relative file under agent-workspace"
    expect(err(() => normalizeWorkspaceWritePath(""))).toBe(rel)
    expect(err(() => normalizeWorkspaceWritePath("wiki/page.md"))).toBe(rel)
    expect(err(() => normalizeWorkspaceWritePath("Raw/x.txt"))).toBe(rel)
    expect(err(() => normalizeWorkspaceWritePath(".hidden/file.txt"))).toBe(rel)
    expect(err(() => normalizeWorkspaceWritePath("../escape.txt"))).toBe(rel)
    expect(err(() => normalizeWorkspaceWritePath("a/../../escape.txt"))).toBe(rel)
    expect(err(() => normalizeWorkspaceWritePath("cover./file.txt"))).toBe(
      "workspace.write_file path contains a segment ending with a space or dot, which is not portable to Windows",
    )
    expect(err(() => normalizeWorkspaceWritePath("cover /file.txt"))).toBe(
      "workspace.write_file path contains a segment ending with a space or dot, which is not portable to Windows",
    )
    expect(err(() => normalizeWorkspaceWritePath("nul.txt"))).toBe("workspace.write_file path uses a Windows reserved device name")
  })
})

describe("markdown preview helpers (tools.rs:2835-2898)", () => {
  it("title comes from title: or the first # heading in the first 80 lines", () => {
    expect(extractMarkdownTitle("---\ntitle: \"New Page\"\n---\n# Other")).toBe("New Page")
    expect(extractMarkdownTitle("intro\n#  Heading \n")).toBe("Heading")
    expect(extractMarkdownTitle("no heading")).toBeNull()
    expect(extractMarkdownTitle("x\n".repeat(80) + "# Late")).toBeNull()
  })
  it("preview joins the first 12 meaningful lines", () => {
    expect(collapseMarkdownPreview("---\ntitle: A\n---\n\n# A\nBody\n")).toBe("# A Body")
    const many = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n")
    expect(collapseMarkdownPreview(many).split(" ").length).toBe(12)
  })
  it("trim_text counts chars and appends ...", () => {
    expect(trimText("abc", 3)).toBe("abc")
    expect(trimText("煤矿安全", 2)).toBe("煤矿...")
  })
  it("snippet_around_byte centres on the hit and collapses whitespace", () => {
    const content = "a".repeat(300) + " needle\n\n here " + "b".repeat(300)
    const idx = new TextEncoder().encode(content.slice(0, content.indexOf("needle"))).length
    const s = snippetAroundByte(content, idx, 500)
    expect(s.startsWith("...")).toBe(true)
    expect(s.endsWith("...")).toBe(true)
    expect(s).toContain("needle here")
    expect(snippetAroundByte("short text", 0, 500)).toBe("short text")
  })
})

describe("query terms (tools.rs:2361, 2629)", () => {
  it("source terms drop 1-char words and stop words", () => {
    expect(sourceQueryTerms("原始资料 煤矿安全")).toEqual(["煤矿安全"])
    expect(sourceQueryTerms("raw files, a policy；wording")).toEqual(["policy", "wording"])
  })
  it("graph terms split on whitespace and separators", () => {
    expect(graphQueryTerms("agent / tool|registry，x")).toEqual(["agent", "tool", "registry", "x"])
  })
})

describe("wikilinks and frontmatter lists (tools.rs:2349-2426)", () => {
  it("normalize_wiki_link drops the anchor, .md, case and spaces", () => {
    expect(normalizeWikiLink(" Tool Registry.md#part ")).toBe("tool-registry")
    expect(normalizeWikiLink("entities\\Alpha")).toBe("entities/alpha")
  })
  it("extract_wikilinks keeps the target before |", () => {
    expect(extractWikilinks("[[A|alias]] text [[ B ]] [[]] [[C")).toEqual(["A", "B"])
  })
  it("extract_frontmatter_list reads inline and block lists", () => {
    expect(extractFrontmatterList("---\r\ntitle: A\r\ntags: [core, 'test']\r\n---\r\n", "tags")).toEqual(["core", "test"])
    expect(extractFrontmatterList("---\ntags:\n  - linked\n  - \"two\"\nother: x\n---\n", "tags")).toEqual(["linked", "two"])
    expect(extractFrontmatterList("no frontmatter", "tags")).toEqual([])
    expect(extractFrontmatterList("---\ntitle: A\n---\n", "tags")).toEqual([])
  })
})

describe("build_knowledge_graph_snapshot (tools.rs:2206)", () => {
  // tools.rs knowledge_context_indexes_tags_links_backlinks_and_latest_version
  it("indexes tags, links and backlinks", () => {
    const pages = [
      { rel: "wiki/entities/alpha.md", content: "---\r\ntitle: Alpha\r\ntags: [core, test]\r\n---\r\n# Alpha\r\n\r\n[[Beta]]" },
      { rel: "wiki/entities/beta.md", content: "---\ntitle: Beta\ntags:\n  - linked\n---\n# Beta\n\n[[entities/alpha]]" },
      { rel: "wiki/.hidden/secret.md", content: "[[Alpha]]" },
      { rel: "wiki/upper.MD", content: "[[Alpha]]" },
    ]
    const { contexts } = buildKnowledgeGraphSnapshot(pages)
    expect(contexts.get("wiki/entities/alpha.md")).toEqual({
      relatedTo: [],
      tags: ["core", "test"],
      outgoingLinks: ["Beta"],
      backlinks: ["wiki/entities/beta.md"],
      linkCount: 2,
    })
    expect(contexts.get("wiki/entities/beta.md")?.backlinks).toEqual(["wiki/entities/alpha.md"])
    expect(contexts.get("wiki/entities/beta.md")?.tags).toEqual(["linked"])
    expect(contexts.has("wiki/.hidden/secret.md")).toBe(false)
    expect(contexts.has("wiki/upper.MD")).toBe(false)
  })
})

describe("skill file helpers (skills.rs:301-394)", () => {
  it("split_frontmatter handles BOM and CRLF", () => {
    expect(splitFrontmatter("﻿---\r\nname: a\r\n---\r\nBody")).toEqual(["name: a", "Body"])
    expect(splitFrontmatter("Body only")).toEqual([null, "Body only"])
    expect(splitFrontmatter("---\nname: a\nno end")).toEqual([null, "---\nname: a\nno end"])
  })
  it("yaml_string_field strips matching quotes and skips empty values", () => {
    expect(yamlStringField("name: \"Article Illustrator\"\ndescription: x", "name")).toBe("Article Illustrator")
    expect(yamlStringField("description:\ndescription: 'later'", "description")).toBe("later")
    expect(yamlStringField("names: x", "name")).toBeNull()
  })
  it("yaml_string_field reads YAML block values (> >- | |-) and wrapped plain values", () => {
    // Folded (>, >-): lines joined with spaces, a blank line becomes a line break.
    expect(yamlStringField("name: a\ndescription: >-\n  First line\n  second line.\n\n  New para.\nlicense: MIT", "description"))
      .toBe("First line second line.\nNew para.")
    expect(yamlStringField("description: >\n  Folded text\n  here\nname: x", "description")).toBe("Folded text here")
    // Literal (|, |-): line breaks kept.
    expect(yamlStringField("description: |\n  Line one\n  Line two\nname: x", "description")).toBe("Line one\nLine two")
    expect(yamlStringField("description: |-\n    deep\n    lines", "description")).toBe("deep\nlines")
    // A plain value that wraps onto indented lines.
    expect(yamlStringField("description: Starts here\n  and goes on.\nname: x", "description")).toBe("Starts here and goes on.")
    // An empty block falls through to a later key, like an empty value does.
    expect(yamlStringField("description: >\nname: x\ndescription: later", "description")).toBe("later")
    // Windows line endings.
    expect(yamlStringField("description: >-\r\n  one\r\n  two\r\nname: x", "description")).toBe("one two")
  })
  it("normalize_skill_name rejects traversal and Windows-reserved names", () => {
    expect(normalizeSkillName(" reviewer ")).toBe("reviewer")
    for (const bad of ["../secret", "a/b", "a\\b", "con", "a:b", "topic.", "", "   "]) expect(normalizeSkillName(bad)).toBeNull()
  })
  it("skill_name_like needs a dash and only [A-Za-z0-9_-]", () => {
    expect(skillNameLike("baoyu-cover-image")).toBe(true)
    expect(skillNameLike("references")).toBe(false)
    expect(skillNameLike("a b-c")).toBe(false)
  })
  it("is_safe_relative_skill_path allows only normal and . segments", () => {
    expect(isSafeRelativeSkillPath("references/types.md")).toBe(true)
    expect(isSafeRelativeSkillPath("./references/types.md")).toBe(true)
    expect(isSafeRelativeSkillPath("")).toBe(false)
    expect(isSafeRelativeSkillPath("/etc/passwd")).toBe(false)
    expect(isSafeRelativeSkillPath("../x")).toBe(false)
    expect(isSafeRelativeSkillPath("a\\..\\x")).toBe(false)
  })
})
