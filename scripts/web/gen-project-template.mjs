// Regenerates web/worker/src/commands/project-template.ts from the Rust source,
// so the web build creates byte-identical project templates.
// Run: node scripts/web/gen-project-template.mjs
import { readFileSync, writeFileSync } from "node:fs"

const src = readFileSync("src-tauri/src/commands/project.rs", "utf8").replace(/\r\n/g, "\n")
const body = src.slice(src.indexOf("fn create_project_impl"), src.indexOf("pub fn open_project"))

const dirs = [...body.matchAll(/^\s*"([a-z/]+)",$/gm)].map((m) => m[1])
const blocks = [...body.matchAll(/r#"([\s\S]*?)"#/g)].map((m) => m[1])
const names = [
  "schema.md",
  "purpose.md",
  "wiki/index.md",
  "wiki/log.md",
  "wiki/overview.md",
  ".obsidian/app.json",
  ".obsidian/appearance.json",
  ".obsidian/core-plugins.json",
]
// Files built with format!() — the only placeholder they use is {today}.
const formatted = new Set(["schema.md", "wiki/log.md"])

if (blocks.length !== names.length) throw new Error(`expected ${names.length} templates, found ${blocks.length}`)
if (dirs.length !== 8) throw new Error(`expected 8 template dirs, found ${dirs.length}`)

let out = "// GENERATED from src-tauri/src/commands/project.rs (create_project_impl). Do not edit by hand;\n"
out += "// regenerate with: node scripts/web/gen-project-template.mjs\n"
out += `export const TEMPLATE_DIRS = ${JSON.stringify(dirs)} as const\n\n`
out += "export function templateFiles(today: string): Array<[string, string]> {\n  return [\n"
names.forEach((name, i) => {
  let lit = JSON.stringify(blocks[i])
  if (formatted.has(name)) {
    if (/[{}]/.test(blocks[i].replaceAll("{today}", ""))) throw new Error(`unexpected braces in ${name}`)
    lit = lit.replaceAll("{today}", '" + today + "')
  }
  out += `    [${JSON.stringify(name)}, ${lit}],\n`
})
out += "  ]\n}\n"

writeFileSync("web/worker/src/commands/project-template.ts", out)
console.log(`wrote ${names.length} templates, ${dirs.length} dirs`)
