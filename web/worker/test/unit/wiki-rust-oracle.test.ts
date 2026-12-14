// Differential test: the TS ports against outputs produced by the upstream
// Rust code itself (copied verbatim and run by rust-oracle/, see
// rust-oracle/generate.mjs). 2,455 deterministic random cases cover the
// pure helpers and the file-walking commands on 60 random mini wikis.
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  buildSnippet,
  extractGraphLinks,
  extractImageRefs,
  extractTitle,
  findRelatedPages,
  frontmatterValue,
  graphResultQuota,
  orgToMarkdown,
  pageLinks,
  rebuildWikiIndex,
  safeMissingPageStem,
  searchPages,
  tokenizeQuery,
  type WikiFile,
} from "../../src/wiki"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Case = Record<string, any>
interface Fixture {
  generatedBy: string
  cases: Case[]
  outputs: unknown[]
}

const here = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(join(here, "fixtures/rust-oracle.json"), "utf8")) as Fixture

function wrap(fn: () => unknown): unknown {
  try {
    return { ok: fn() }
  } catch (err) {
    return { err: (err as Error).message }
  }
}

/** Rust reports a missing page via canonicalize; we cannot see that file. */
function expectedPageLinks(rust: unknown): unknown {
  const r = rust as { err?: string }
  if (r.err?.startsWith("Failed to resolve page path")) {
    return { err: "Page links target must be an existing Markdown file under wiki/" }
  }
  return rust
}

function runTs(c: Case): unknown {
  const files = c.files as WikiFile[]
  switch (c.op) {
    case "tokenize":
      return tokenizeQuery(c.query)
    case "title":
      return extractTitle(c.content, c.fileName)
    case "images":
      return extractImageRefs(c.content)
    case "snippet":
      return buildSnippet(c.content, c.query)
    case "links":
      return extractGraphLinks(c.content)
    case "quota":
      return graphResultQuota(c.limit, c.vectorHits)
    case "stem":
      return safeMissingPageStem(c.title)
    case "org":
      return orgToMarkdown(c.content)
    case "fm":
      return frontmatterValue(c.content, c.key) ?? null
    case "search":
      return wrap(() => searchPages(files, c.query, { topK: c.topK, includeContent: c.includeContent }))
    case "pageLinks":
      return wrap(() => pageLinks(files, c.current))
    case "related":
      return wrap(() => findRelatedPages(files, c.source))
    case "rebuild":
      return wrap(() => rebuildWikiIndex(files))
    default:
      throw new Error(`unknown op ${c.op}`)
  }
}

describe(`TS ports match the Rust oracle (${fixture.generatedBy})`, () => {
  const ops = Array.from(new Set(fixture.cases.map((c) => c.op)))
  for (const op of ops) {
    it(`op ${op}`, () => {
      let checked = 0
      fixture.cases.forEach((c, i) => {
        if (c.op !== op) return
        const rust = op === "pageLinks" ? expectedPageLinks(fixture.outputs[i]) : fixture.outputs[i]
        // JSON round trip drops undefined fields; comparing the strings also
        // checks key order, which serde fixes.
        const ts = JSON.stringify(runTs(c))
        if (ts !== JSON.stringify(rust)) {
          expect({ case: i, input: c, ts: JSON.parse(ts) }).toEqual({ case: i, input: c, ts: rust })
        }
        checked++
      })
      expect(checked).toBeGreaterThan(0)
    })
  }

  it("covers every op with real work", () => {
    const count = (op: string) => fixture.cases.filter((c) => c.op === op).length
    expect(count("search")).toBe(180)
    const ok = fixture.cases.filter(
      (c, i) => c.op === "search" && (fixture.outputs[i] as { ok?: { results: unknown[] } }).ok?.results.length,
    ).length
    expect(ok).toBeGreaterThan(60)
  })
})
