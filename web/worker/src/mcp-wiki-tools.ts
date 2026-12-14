// MCP search and graph tools, built on the search.rs port.
import { loadWikiPages } from "./commands/wiki"
import { registerProjectTool, ToolError, type Project, type ToolContext } from "./mcp-tools"
import { byteCompare } from "./paths"
import { extractTitle, frontmatterValue, parseLinks, searchPages } from "./wiki"

function search(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const query = typeof args.query === "string" ? args.query : ""
  const topK = typeof args.top_k === "number" ? Math.min(Math.max(Math.trunc(args.top_k), 1), 50) : 10
  let response
  try {
    response = searchPages(loadWikiPages(ctx.vfs, project.path), query, { topK, includeContent: args.include_content === true })
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e))
  }
  return { project: project.name, ...response }
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1)

/** Same rule as the reader's links panel (search.rs resolve_reader_wikilink). */
function resolve(byName: Map<string, string>, set: Set<string>, link: string): string | undefined {
  const l = link.trim().replaceAll("\\", "/")
  if (l.includes("/")) return set.has(l) ? l : undefined
  return byName.get(l.endsWith(".md") ? l : `${l}.md`)
}

function graph(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const pages = loadWikiPages(ctx.vfs, project.path)
    .filter((p) => p.rel.startsWith("wiki/") && p.rel.toLowerCase().endsWith(".md") && !p.rel.split("/").some((s) => s.startsWith(".")))
    .sort((a, b) => byteCompare(a.rel, b.rel))
  const keys = pages.map((p) => p.rel)
  const set = new Set(keys)
  // File name -> first page with that name in byte order (what keys.find gave), built once.
  const byName = new Map<string, string>()
  for (const k of keys) if (!byName.has(baseName(k))) byName.set(baseName(k), k)
  const q = typeof args.q === "string" ? args.q.trim().toLowerCase() : ""
  const type = typeof args.node_type === "string" ? args.node_type.trim().toLowerCase() : ""
  const limit = typeof args.limit === "number" ? Math.min(Math.max(Math.trunc(args.limit), 1), 1000) : 200
  const offset = typeof args.offset === "number" ? Math.max(Math.trunc(args.offset), 0) : 0
  const scope = args.edge_scope === "filtered" ? "filtered" : "page"

  const all = pages.map((p) => ({
    id: p.rel,
    title: extractTitle(p.content, baseName(p.rel)),
    type: (frontmatterValue(p.content, "type") ?? "other").toLowerCase(),
    content: p.content,
  }))
  const matching = all.filter(
    (n) => (!type || n.type === type) && (!q || n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)),
  )
  const nodes = matching.slice(offset, offset + limit)
  const shown = new Set(nodes.map((n) => n.id))
  const edges: Array<{ source: string; target: string }> = []
  const seen = new Set<string>()
  for (const n of nodes) {
    for (const link of parseLinks(n.content)) {
      const target = resolve(byName, set, link)
      if (!target || target === n.id) continue
      if (scope === "page" && !shown.has(target)) continue
      const key = `${n.id}\u0000${target}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ source: n.id, target })
    }
  }
  return {
    project: project.name,
    total: matching.length,
    offset,
    nodes: nodes.map(({ id, title, type }) => ({ id, title, type })),
    edges,
    edgeScope: scope,
  }
}

let registered = false
export function registerWikiTools(): void {
  if (registered) return
  registered = true
  registerProjectTool("search", search)
  registerProjectTool("graph", graph)
}
