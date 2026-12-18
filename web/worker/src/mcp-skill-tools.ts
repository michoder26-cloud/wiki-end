// wiki-end only: the wiki as a skill library for any AI app over MCP.
// Skills live in <project>/.llm-wiki/skills (the same folder the Skills page and
// the in-wiki agent read). An optional bundles.json there maps kinds of work to
// the skills that must be loaded for them, so every AI app gets the same set.
import { listAvailableSkills, loadProjectSkills, skillsRoot, type AvailableAgentSkill } from "./agent/skills"
import { normalizeSkillName } from "./agent/text"
import { registerProjectTool, ToolError, type Project, type ToolContext } from "./mcp-tools"
import { byteCompare, isWithin, normalizeVirtualPath } from "./paths"
import type { Vfs } from "./vfs"

const MAX_RETURN_BYTES = 2 * 1024 * 1024
const MAX_LIST = 1000

interface Bundle {
  id: string
  label: string
  keywords: string[]
  skills: string[]
}

const brief = (s: AvailableAgentSkill) => ({ id: s.id, name: s.name, description: s.description })

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,.;:!?()[\]{}"'`/\\|]+/)
    .filter((w) => w.length > 1)
}

/** Keyword relevance over id (3), name (2) and description (1); empty query lists everything. */
function rank(skills: AvailableAgentSkill[], query: string): AvailableAgentSkill[] {
  const terms = words(query)
  if (terms.length === 0) return skills
  return skills
    .map((s) => {
      const id = s.id.toLowerCase()
      const name = s.name.toLowerCase()
      const desc = s.description.toLowerCase()
      let score = 0
      for (const t of terms) score += (id.includes(t) ? 3 : 0) + (name.includes(t) ? 2 : 0) + (desc.includes(t) ? 1 : 0)
      return { s, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || byteCompare(a.s.id, b.s.id))
    .map((x) => x.s)
}

function search(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const query = typeof args.query === "string" ? args.query : ""
  const fallback = query.trim() ? 20 : MAX_LIST
  const topK = typeof args.top_k === "number" ? Math.min(Math.max(Math.trunc(args.top_k), 1), MAX_LIST) : fallback
  const all = listAvailableSkills(ctx.vfs, project.path)
  const hits = rank(all, query)
  return { project: project.name, total: all.length, matched: hits.length, skills: hits.slice(0, topK).map(brief) }
}

function skillId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new ToolError("id is required, for example seo-audit")
  // Skills from plugins are stored as "<plugin>--<skill>"; accept the Co-Skills
  // and Claude Code spelling "<plugin>:<skill>" too.
  const id = normalizeSkillName(value.trim().replace(/^([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)$/, "$1--$2"))
  if (id === null) throw new ToolError(`'${value}' is not a valid skill id`)
  return id
}

function loadSkill(vfs: Vfs, project: Project, idArg: unknown) {
  const id = skillId(idArg)
  const skill = loadProjectSkills(vfs, project.path, [id])[0]
  if (!skill) throw new ToolError(`No skill '${id}'. Use llm_wiki_skills_search to see the skill ids.`)
  return skill
}

/** A skill that is a folder (<id>/SKILL.md) has its own files; a single <id>.md has none. */
const isFolderSkill = (location: string) => location.slice(location.lastIndexOf("/") + 1).toLowerCase() === "skill.md"

function get(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const skill = loadSkill(ctx.vfs, project, args.id)
  const content = ctx.vfs.readText(skill.location)
  const files = isFolderSkill(skill.location)
    ? ctx.vfs
        .descendants(skill.root)
        .filter((e) => !e.isDir && e.path !== skill.location)
        .map((e) => ({ path: e.path.slice(skill.root.length + 1), size: e.size }))
        .filter((f) => !f.path.split("/").some((seg) => seg.startsWith(".")))
        .sort((a, b) => byteCompare(a.path, b.path))
    : []
  return {
    project: project.name,
    id: skill.id,
    name: skill.name,
    description: skill.description,
    content,
    files,
    note: files.length ? "Read any of these files with llm_wiki_skill_file when SKILL.md points to it." : undefined,
  }
}

function file(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const skill = loadSkill(ctx.vfs, project, args.id)
  if (!isFolderSkill(skill.location)) throw new ToolError(`Skill '${skill.id}' is a single file and has no other files`)
  const rel = typeof args.path === "string" ? args.path.replace(/\\/g, "/").trim() : ""
  if (!rel) throw new ToolError("path is required, for example references/checklist.md")
  const segments = rel.split("/").filter(Boolean)
  if (rel.startsWith("/") || segments.some((s) => s === ".." || s === "." || s.startsWith("."))) {
    throw new ToolError("path must be relative to the skill folder, without '..' or hidden folders")
  }
  let abs: string
  try {
    abs = normalizeVirtualPath(`${skill.root}/${segments.join("/")}`)
  } catch (e) {
    throw new ToolError((e as Error).message)
  }
  if (!isWithin(abs, skill.root) || abs === skill.root) throw new ToolError("path must stay inside the skill folder")
  const meta = ctx.vfs.stat(abs)
  if (!meta || meta.isDir) throw new ToolError(`File does not exist in skill '${skill.id}': ${segments.join("/")}`)
  if (meta.size > MAX_RETURN_BYTES) throw new ToolError(`${segments.join("/")} is larger than 2 MB`)
  const bytes = ctx.vfs.readBytes(abs)
  const path = segments.join("/")
  return { project: project.name, id: skill.id, path, ...encodeFile(bytes) }
}

/** Text as utf-8, anything else as base64. */
function encodeFile(bytes: Uint8Array): { encoding: "utf-8" | "base64"; content: string } {
  try {
    return { encoding: "utf-8", content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes) }
  } catch {
    let bin = ""
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { encoding: "base64", content: btoa(bin) }
  }
}

/** Bytes of file content one skill_folder answer may carry; more comes with next_offset. */
const FOLDER_PAGE_BYTES = 1536 * 1024

/**
 * Every file of a skill in one go (paged), so an AI can copy a skill that ships
 * scripts to its own computer: write each file to <folder>/<path>, decoding base64.
 */
function folder(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const skill = loadSkill(ctx.vfs, project, args.id)
  const offset = args.offset === undefined ? 0 : args.offset
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) throw new ToolError("offset must be a whole number, 0 or more")
  const all = isFolderSkill(skill.location)
    ? ctx.vfs
        .descendants(skill.root)
        .filter((e) => !e.isDir)
        .map((e) => ({ abs: e.path, path: e.path.slice(skill.root.length + 1), size: e.size }))
        .filter((f) => !f.path.split("/").some((seg) => seg.startsWith(".")))
        .sort((a, b) => (a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : byteCompare(a.path, b.path)))
    : [{ abs: skill.location, path: skill.location.slice(skill.location.lastIndexOf("/") + 1), size: ctx.vfs.stat(skill.location)?.size ?? 0 }]
  const files: { path: string; size: number; encoding?: string; content?: string; skipped?: string }[] = []
  let used = 0
  let i = offset
  for (; i < all.length; i++) {
    const f = all[i]
    if (f.size > MAX_RETURN_BYTES) {
      files.push({ path: f.path, size: f.size, skipped: "larger than 2 MB" })
      continue
    }
    if (files.length && used + f.size > FOLDER_PAGE_BYTES) break
    files.push({ path: f.path, size: f.size, ...encodeFile(ctx.vfs.readBytes(f.abs)) })
    used += f.size
  }
  return {
    project: project.name,
    id: skill.id,
    name: skill.name,
    total_files: all.length,
    total_bytes: all.reduce((n, f) => n + f.size, 0),
    files,
    next_offset: i < all.length ? i : null,
    note: "Save each file as <skill folder>/<path> (decode base64 ones). When next_offset is a number, call again with that offset for the rest.",
  }
}

function readBundles(vfs: Vfs, project: Project): Bundle[] {
  const path = `${skillsRoot(project.path)}/bundles.json`
  if (!vfs.stat(path) || vfs.stat(path)?.isDir) return []
  try {
    const raw = JSON.parse(vfs.readText(path)) as { bundles?: unknown }
    if (!Array.isArray(raw.bundles)) return []
    return raw.bundles
      .filter((b): b is Record<string, unknown> => typeof b === "object" && b !== null)
      .map((b) => ({
        id: String(b.id ?? ""),
        label: String(b.label ?? b.id ?? ""),
        keywords: Array.isArray(b.keywords) ? b.keywords.filter((k): k is string => typeof k === "string" && k.trim() !== "") : [],
        skills: Array.isArray(b.skills) ? b.skills.filter((k): k is string => typeof k === "string") : [],
      }))
  } catch {
    return []
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** ASCII keywords match whole words (so "ui" is not in "build"); Thai has no spaces, so it matches anywhere. */
function keywordMatches(text: string, keyword: string): boolean {
  const k = keyword.toLowerCase().trim()
  if (/^[\x00-\x7f]+$/.test(k)) return new RegExp(`(^|[^a-z0-9])${escapeRe(k)}($|[^a-z0-9])`).test(text)
  return text.includes(k)
}

function forTask(ctx: ToolContext, project: Project, args: Record<string, unknown>): unknown {
  const task = typeof args.task === "string" ? args.task.trim() : ""
  if (!task) throw new ToolError("task is required: describe the work in a sentence")
  const text = task.toLowerCase()
  const available = listAvailableSkills(ctx.vfs, project.path)
  const byId = new Map(available.map((s) => [s.id, s]))
  const bundles = readBundles(ctx.vfs, project).filter((b) => b.keywords.some((k) => keywordMatches(text, k)))
  const picked: AvailableAgentSkill[] = []
  const missing: string[] = []
  const seen = new Set<string>()
  for (const b of bundles) {
    for (const id of b.skills) {
      if (seen.has(id)) continue
      seen.add(id)
      const s = byId.get(id)
      if (s) picked.push(s)
      else missing.push(id)
    }
  }
  const fromSearch = bundles.length === 0
  const skills = fromSearch ? rank(available, task).slice(0, 8) : picked
  return {
    project: project.name,
    bundles: bundles.map((b) => ({ id: b.id, label: b.label })),
    skills: skills.map(brief),
    missing,
    instructions: fromSearch
      ? "No bundle matched. These are the closest skills by search; read the ones that fit with llm_wiki_skill_get before working."
      : "Read every one of these skills with llm_wiki_skill_get before doing the work, not just one. Skip one only if it clearly does not fit, and say why.",
  }
}

let registered = false
export function registerSkillTools(): void {
  if (registered) return
  registered = true
  registerProjectTool("skills_search", search)
  registerProjectTool("skill_get", get)
  registerProjectTool("skill_file", file)
  registerProjectTool("skill_folder", folder)
  registerProjectTool("skills_for_task", forTask)
}
