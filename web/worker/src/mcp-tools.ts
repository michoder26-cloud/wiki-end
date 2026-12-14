// MCP tool logic. Runs inside the Durable Object next to the data, so one tool
// call is one RPC. Results are JSON text, like the desktop app's MCP server.
import { COMMANDS, type CommandContext } from "./commands"
import { recordFileVersion } from "./history"
import { byteCompare, normalizeVirtualPath } from "./paths"
import { VERSION } from "./version"
import type { Vfs } from "./vfs"

export interface ToolResult {
  text: string
  isError: boolean
}

export type ToolExtension = (ctx: ToolContext, project: Project, args: Record<string, unknown>) => unknown

export interface ToolContext extends CommandContext {
  scopes: string[]
}

export interface Project {
  name: string
  path: string
}

const PROJECTS_ROOT = "/projects"
const DEFAULT_PROJECT = "/projects/wiki"
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const READABLE = [/^wiki\//, /^raw\/sources\//, /^purpose\.md$/, /^schema\.md$/]

export class ToolError extends Error {}

const ok = (value: unknown): ToolResult => ({ text: JSON.stringify(value, null, 2), isError: false })

function isProject(vfs: Vfs, path: string): boolean {
  return Boolean(vfs.stat(path)?.isDir && vfs.exists(`${path}/schema.md`) && vfs.stat(`${path}/wiki`)?.isDir)
}

export function listProjects(vfs: Vfs): Project[] {
  if (!vfs.stat(PROJECTS_ROOT)?.isDir) return []
  return vfs
    .children(PROJECTS_ROOT)
    .filter((e) => e.isDir && !e.name.startsWith(".") && isProject(vfs, e.path))
    .sort((a, b) => byteCompare(a.name, b.name))
    .map((e) => ({ name: e.name, path: e.path }))
}

function currentProject(vfs: Vfs): Project | null {
  const all = listProjects(vfs)
  return all.find((p) => p.path === DEFAULT_PROJECT) ?? all[0] ?? null
}

export function resolveProject(vfs: Vfs, id: unknown): Project {
  if (id === undefined || id === null || id === "" || id === "current") {
    const p = currentProject(vfs)
    if (!p) throw new ToolError("This wiki has no projects yet. Open the wiki in a browser once to create one.")
    return p
  }
  if (typeof id !== "string") throw new ToolError("project_id must be a string")
  let path: string
  try {
    path = id.startsWith("/") ? normalizeVirtualPath(id) : normalizeVirtualPath(`${PROJECTS_ROOT}/${id}`)
  } catch {
    throw new ToolError(`Unknown project '${id}'`)
  }
  const match = listProjects(vfs).find((p) => p.path === path)
  if (!match) throw new ToolError(`Unknown project '${id}'. Use llm_wiki_projects to see the names.`)
  return match
}

/** A project-relative path that stays inside the project and avoids hidden folders. */
export function projectRelative(project: Project, rel: unknown, what = "path"): { rel: string; abs: string } {
  if (typeof rel !== "string" || rel.trim() === "") throw new ToolError(`${what} is required`)
  let cleaned = rel.replace(/\\/g, "/").trim()
  if (cleaned.startsWith(project.path + "/")) cleaned = cleaned.slice(project.path.length + 1)
  cleaned = cleaned.replace(/^\.\//, "")
  if (cleaned.startsWith("/")) throw new ToolError(`${what} must be relative to the project, for example wiki/index.md`)
  const segments = cleaned.split("/").filter(Boolean)
  if (segments.some((s) => s === "." || s === "..")) throw new ToolError(`${what} must not contain '.' or '..'`)
  if (segments.some((s) => s.startsWith("."))) throw new ToolError(`${what} must not point into a hidden folder`)
  const relClean = segments.join("/")
  let abs: string
  try {
    abs = normalizeVirtualPath(`${project.path}/${relClean}`)
  } catch (e) {
    throw new ToolError((e as Error).message)
  }
  return { rel: relClean, abs }
}

function commandResult<T>(ctx: ToolContext, cmd: string, args: Record<string, unknown>): T {
  try {
    return COMMANDS[cmd](ctx, args) as T
  } catch (e) {
    throw new ToolError(typeof e === "string" ? e : (e as Error).message)
  }
}

function status(ctx: ToolContext): unknown {
  const projects = listProjects(ctx.vfs)
  return {
    server: "wiki-end",
    version: VERSION,
    reachable: true,
    projects: projects.map((p) => p.name),
    currentProject: currentProject(ctx.vfs)?.name ?? null,
    access: ctx.scopes.includes("wiki:write") ? "read and write" : "read only",
  }
}

function files(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const root = args.root ?? "wiki"
  if (root !== "wiki" && root !== "sources" && root !== "all") throw new ToolError("root must be wiki, sources or all")
  const base = root === "wiki" ? `${project.path}/wiki` : root === "sources" ? `${project.path}/raw/sources` : project.path
  const recursive = args.recursive !== false
  const max = typeof args.max_files === "number" ? Math.min(Math.max(Math.trunc(args.max_files), 1), 10000) : 2000
  if (!ctx.vfs.stat(base)?.isDir) return { project: project.name, root, files: [], truncated: false }
  const entries = (recursive ? ctx.vfs.descendants(base) : ctx.vfs.children(base))
    .filter((e) => !e.isDir)
    .map((e) => ({ rel: e.path.slice(project.path.length + 1), size: e.size }))
    .filter((e) => !e.rel.split("/").some((s) => s.startsWith(".")))
    .sort((a, b) => byteCompare(a.rel, b.rel))
  return {
    project: project.name,
    root,
    files: entries.slice(0, max).map((e) => ({ path: e.rel, size: e.size })),
    truncated: entries.length > max,
    total: entries.length,
  }
}

function readFile(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const { rel, abs } = projectRelative(project, args.path)
  if (!READABLE.some((r) => r.test(rel))) {
    throw new ToolError("Only files under wiki/ or raw/sources/, purpose.md and schema.md can be read")
  }
  const meta = ctx.vfs.stat(abs)
  if (!meta || meta.isDir) throw new ToolError(`File does not exist: ${rel}`)
  const text = commandResult<string>(ctx, "read_file", { path: abs })
  if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) throw new ToolError(`${rel} is larger than 2 MB of text`)
  return { project: project.name, path: rel, content: text }
}

function writePage(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  if (!ctx.scopes.includes("wiki:write")) {
    throw new ToolError("This connection has read-only access. Connect again and allow 'Create and change wiki pages' to write.")
  }
  const { rel, abs } = projectRelative(project, args.path)
  if (!rel.startsWith("wiki/") || !rel.toLowerCase().endsWith(".md") || rel.length > 512) {
    throw new ToolError("path must be a .md file under wiki/, for example wiki/concepts/example.md")
  }
  if (typeof args.content !== "string") throw new ToolError("content must be a string")
  const bytes = new TextEncoder().encode(args.content)
  if (bytes.byteLength > MAX_TEXT_BYTES) throw new ToolError("content is larger than 2 MB")
  const existing = ctx.vfs.stat(abs)
  if (existing?.isDir) throw new ToolError(`${rel} is a folder`)
  if (existing && args.allow_overwrite !== true) {
    throw new ToolError(`${rel} already exists. Pass allow_overwrite: true to replace it.`)
  }
  try {
    ctx.vfs.ensureParent(abs)
  } catch {
    throw new ToolError(`Cannot create the folders for ${rel}`)
  }
  recordFileVersion(ctx.vfs, abs, "baseline", "before.mcp.write_page", ctx.now())
  ctx.vfs.writeBytes(abs, bytes)
  const stored = ctx.vfs.readBytes(abs)
  if (stored.byteLength !== bytes.byteLength || stored.some((b, i) => b !== bytes[i])) {
    throw new ToolError(`${rel} could not be verified after writing`)
  }
  recordFileVersion(ctx.vfs, abs, "agent", "mcp.write_page", ctx.now())
  ctx.changes.record(project.path, rel, existing ? "modified" : "created", ctx.now())
  return { project: project.name, path: rel, bytes: bytes.byteLength, created: !existing, verified: true }
}

const PROJECT_TOOLS: Record<string, ToolExtension> = {
  files,
  read_file: readFile,
  write_page: writePage,
}

/** Tools added by other modules (search, graph) register here. */
export function registerProjectTool(name: string, fn: ToolExtension): void {
  PROJECT_TOOLS[name] = fn
}

export function runTool(ctx: ToolContext, tool: string, args: Record<string, unknown>): ToolResult {
  try {
    if (tool === "status") return ok(status(ctx))
    if (tool === "projects") {
      return ok({ projects: listProjects(ctx.vfs), currentProject: currentProject(ctx.vfs)?.name ?? null })
    }
    const fn = Object.prototype.hasOwnProperty.call(PROJECT_TOOLS, tool) ? PROJECT_TOOLS[tool] : undefined
    if (!fn) return { text: `Unknown tool '${tool}'`, isError: true }
    if (!ctx.scopes.includes("wiki:read")) return { text: "This connection has no read access.", isError: true }
    return ok(fn(ctx, resolveProject(ctx.vfs, args.project_id), args))
  } catch (e) {
    if (e instanceof ToolError) return { text: e.message, isError: true }
    console.error(`mcp tool ${tool} failed`, e)
    return { text: `Internal error in ${tool}`, isError: true }
  }
}
