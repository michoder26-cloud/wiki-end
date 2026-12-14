// Builds the Rust oracle from the upstream sources and regenerates
// ../fixtures/rust-oracle.json.
//
//   node web/worker/test/unit/rust-oracle/generate.mjs [buildDir]
//
// Needs only cargo; the oracle has no dependencies
// and builds with --offline. The upstream functions are copied verbatim:
// each item runs from its `fn`/`struct` line (plus the attribute and doc
// lines above it) to the next line that is exactly "}", which is how rustfmt
// closes a top-level item. `pub ` is prepended so the harness can call it,
// and on structs the serde derive/attribute lines become
// `#[derive(Debug, Clone)]` (see main.rs for why).

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { generateCases } from "./cases.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "../../../../..")
const build = resolve(process.argv[2] ?? join(tmpdir(), "wiki-rust-oracle"))
const commands = join(repo, "src-tauri/src/commands")

function extract(file, names, { consts = false } = {}) {
  const lines = readFileSync(join(commands, file), "utf8").replace(/\r\n/g, "\n").split("\n")
  const out = [`// Extracted verbatim from src-tauri/src/commands/${file}`]
  if (consts) {
    for (const line of lines) if (/^const [A-Z_]+: /.test(line)) out.push(line)
  }
  for (const name of names) {
    const re = new RegExp(`^(pub(\\(crate\\))? )?(async )?(fn|struct) ${name}\\b`)
    const start = lines.findIndex((l) => re.test(l))
    if (start === -1) throw new Error(`${file}: ${name} not found`)
    let first = start
    while (first > 0 && /^(#\[|\/\/\/)/.test(lines[first - 1])) first--
    let end = start
    while (lines[end] !== "}") end++
    const item = lines.slice(first, end + 1)
    item[start - first] = "pub " + item[start - first].replace(/^pub(\(crate\))? /, "")
    const isStruct = /struct /.test(item[start - first])
    const body = isStruct
      ? item
          .filter((l) => !/^\s*#\[serde\(/.test(l))
          .map((l) => (/^#\[derive\(/.test(l) ? "#[derive(Debug, Clone)]" : l))
      : item
    out.push(`// ${file}:${start + 1}-${end + 1}`, ...body, "")
  }
  return out.join("\n")
}

mkdirSync(join(build, "src"), { recursive: true })
writeFileSync(
  join(build, "Cargo.toml"),
  `[package]\nname = "wiki-rust-oracle"\nversion = "0.0.0"\nedition = "2021"\n`,
)
copyFileSync(join(here, "main.rs"), join(build, "src/main.rs"))
writeFileSync(
  join(build, "src/search_extracted.rs"),
  extract(
    "search.rs",
    [
      "SearchImageRef", "ProjectSearchResult", "ProjectSearchResponse", "GraphPage", "PageLinkEntry",
      "PageLinksResponse", "PageVectorResult", "get_page_links_inner", "resolve_reader_wikilink",
      "search_project_inner", "apply_rrf_scores", "graph_result_quota", "blend_graph_results",
      "normalize_graph_alias", "extract_graph_links", "extract_related_frontmatter", "normalize_related_value",
      "search_mode", "materialize_vector_only_results", "build_vector_snippet", "score_file", "tokenize_query",
      "is_query_separator", "is_stop_word", "trim_query_punctuation", "token_match_score", "count_occurrences",
      "extract_title", "extract_image_refs", "build_snippet", "normalize_path", "relative_to_project",
      "file_stem", "vector_page_id",
    ],
    { consts: true },
  ),
)
writeFileSync(
  join(build, "src/fs_extracted.rs"),
  extract("fs.rs", [
    "org_to_markdown", "parse_org_keyword", "parse_org_heading", "title_case_ascii", "convert_org_links",
    "safe_missing_page_stem", "collect_related_pages",
  ]),
)
writeFileSync(
  join(build, "src/maint_extracted.rs"),
  extract("project_maintenance.rs", ["RebuildIndexResult", "frontmatter_value", "rebuild_wiki_index_inner"]),
)

const cases = generateCases()
const casesPath = join(build, "cases.json")
const outPath = join(build, "outputs.json")
writeFileSync(casesPath, JSON.stringify(cases))
// Retry: on this Windows box rustc sometimes cannot delete its own temp
// archive dirs ("being used by another process").
for (let attempt = 1; ; attempt++) {
  try {
    execFileSync("cargo", ["build", "--offline", "--release", "--quiet"], { cwd: build, stdio: "inherit" })
    break
  } catch (err) {
    if (attempt >= 8) throw err
  }
}
const exe = join(build, "target/release", process.platform === "win32" ? "wiki-rust-oracle.exe" : "wiki-rust-oracle")
execFileSync(exe, [casesPath, outPath], { stdio: "inherit" })
const outputs = JSON.parse(readFileSync(outPath, "utf8"))
const rustc = execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim()

const fixtureDir = resolve(here, "../fixtures")
mkdirSync(fixtureDir, { recursive: true })
writeFileSync(
  join(fixtureDir, "rust-oracle.json"),
  JSON.stringify({ generatedBy: `rust-oracle/generate.mjs (${rustc}, ${process.platform})`, cases, outputs }),
)
console.log(`wrote ${cases.length} cases to ${join(fixtureDir, "rust-oracle.json")}`)
