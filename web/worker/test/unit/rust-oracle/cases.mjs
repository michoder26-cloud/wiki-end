// Deterministic random cases for the Rust differential test. The pieces are
// chosen to hit the tricky paths: frontmatter fences, CRLF, wikilinks,
// related lists, image refs, CJK, emoji, chars whose lowercase changes UTF-8
// length (İ), Rust-only whitespace (U+0085, U+3000), BOM, quotes, and the
// Windows-reserved characters in titles.
//
// File names in the mini wikis are lowercase ASCII (plus CJK/emoji) so that
// NTFS directory order (where the oracle runs) equals our byte walk order.

function mulberry32(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PIECES = [
  "---\n", "---\r\n", "\n---\n", "title: ", "title: \"Quoted\"\n", "type: concept\n", "type: entity\n",
  "related: [alpha, \"[[beta]]\"]\n", "related:\n  - gamma-ray\n  - wiki/sub/delta.md\n", "sources: [\"paper.pdf\"]\n",
  "sources:\n  - paper.pdf\n", "# ", "# Heading\n", "#+TITLE: Org\n", "#+BEGIN_SRC py\n", "#+END_SRC\n", "* Star\n",
  "| a | b |\n", "|---+---|\n", "[[alpha]]", "[[beta|label]]", "[[知识]]", "[[wiki/sub/delta.md]]", "[[Gamma Ray]]",
  "[[missing page]]", "[[", "]]", "|", "#", "![img](wiki/media/a.png)", "![x](b c.png)", "![", "](", ")",
  "alpha", "Alpha", "beta", "gamma", "vector database", "attention", "the", "is", "知识", "默会知识", "的", "图谱",
  "😀", "İ", "Σ", "ς", "ß", "﻿", "\u0085", "　", " ", "\t", " ", "  ", "\n", "\r\n", "\r", "\"", "'",
  ",", ".", "-", "--", "..", "/", "\\", ":", "?", "*", "<", ">", "AUX", "con", "COM1", "lpt0", "\u0001", "x".repeat(90),
]

export function generateCases(seed = 20261214) {
  const rnd = mulberry32(seed)
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  const text = (max) => {
    const n = Math.floor(rnd() * max)
    let s = ""
    for (let i = 0; i < n; i++) s += pick(PIECES)
    return s
  }
  const cases = []

  for (let i = 0; i < 250; i++) {
    const content = text(30)
    cases.push({ op: "title", content, fileName: pick(["a-b.md", "x.md.md", "A.MD", "plain", "知识-图.md"]) })
    cases.push({ op: "images", content })
    cases.push({ op: "links", content })
    cases.push({ op: "org", content })
    cases.push({ op: "fm", content, key: pick(["title", "type", "related"]) })
    cases.push({ op: "snippet", content: text(60), query: text(3) })
    cases.push({ op: "tokenize", query: text(6) })
    cases.push({ op: "stem", title: text(8) })
  }
  for (const limit of [1, 2, 3, 7, 10, 20, 50]) {
    for (const vectorHits of [0, 1, 5, 20, 100]) cases.push({ op: "quota", limit, vectorHits })
  }

  const NAMES = [
    "wiki/alpha.md", "wiki/beta.md", "wiki/gamma-ray.md", "wiki/知识.md", "wiki/😀emoji.md", "wiki/notes.txt",
    "wiki/sub/delta.md", "wiki/sub/alpha.md", "wiki/sources/paper-summary.md", "wiki/.hidden/eps.md",
    "wiki/x.y.md", "wiki/upper.MD", "wiki/index.md", "wiki/log.md", "wiki/sub/overview.md", "wiki/concepts/beta.md",
  ]
  const QUERIES = ["alpha", "beta", "Gamma Ray", "vector database", "知识", "默会知识", "the alpha", "😀", "İ", "x", "paper", "delta"]
  for (let w = 0; w < 60; w++) {
    const files = NAMES.filter(() => rnd() < 0.6).map((rel) => ({ rel, content: text(25) }))
    if (files.length === 0) files.push({ rel: "wiki/alpha.md", content: "# Alpha\n[[beta]]" })
    for (let q = 0; q < 3; q++) {
      cases.push({
        op: "search",
        files,
        query: rnd() < 0.8 ? pick(QUERIES) : text(4) || "alpha",
        topK: pick([1, 2, 3, 5, 20]),
        includeContent: rnd() < 0.3,
      })
    }
    const md = files.filter((f) => f.rel.endsWith(".md"))
    for (const current of [pick(files).rel, md.length ? pick(md).rel : "wiki/alpha.md"]) {
      cases.push({ op: "pageLinks", files, current })
    }
    cases.push({ op: "related", files, source: pick(["paper.pdf", "raw/sources/Paper.PDF", "alpha.md", "知识", "x.y"]) })
    cases.push({ op: "rebuild", files })
  }
  return cases
}
