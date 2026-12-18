// Port of src-tauri/src/agent/skills.rs over the VFS. Only the project root
// `<project>/.llm-wiki/skills` exists on the web (no home folder), so every
// skill has source "project". The VFS has no symlinks, so the Rust symlink
// checks have nothing to refuse.
import { byteCompare } from "../paths"
import type { Entry, Vfs } from "../vfs"
import { asciiLower, baseNameOf, nameExtension, nameStem, rustTrim } from "../wiki/rust"
import { normalizeSkillName, splitFrontmatter, yamlStringField } from "./text"

const MAX_SKILL_FILE_BYTES = 64_000
const MAX_SKILL_SCAN_DEPTH = 8

export interface AvailableAgentSkill {
  id: string
  name: string
  description: string
  source: "project"
}

/** AGENT-CONTRACT.md: Rust's AgentSkill with `root` = base_dir and `body` = instructions. */
export interface LoadedAgentSkill extends AvailableAgentSkill {
  location: string
  root: string
  body: string
}

interface Parsed {
  name: string
  description: string
  body: string
  root: string
  location: string
}

export const skillsRoot = (project: string) => `${project}/.llm-wiki/skills`
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/"))
const isSkillMain = (name: string) => asciiLower(name) === "skill.md"

/** skills.rs:238 load_skill_file */
function loadSkillFile(vfs: Vfs, path: string, fallbackName: string): Parsed | null {
  const meta = vfs.stat(path)
  if (!meta || meta.isDir || meta.size > MAX_SKILL_FILE_BYTES) return null
  let raw: string
  try {
    raw = vfs.readText(path)
  } catch {
    return null
  }
  const [frontmatter, instructions] = splitFrontmatter(raw)
  const name = (frontmatter !== null && yamlStringField(frontmatter, "name")) || fallbackName
  const description = (frontmatter !== null && yamlStringField(frontmatter, "description")) || ""
  if (!rustTrim(description)) return null
  const body = rustTrim(instructions)
  if (!body) return null
  return { name, description, body, root: parentOf(path), location: path }
}

/** skills.rs:288 find_skill_main_file: the first SKILL.md, any case (byte order). */
function findSkillMainFile(vfs: Vfs, dir: string): string | null {
  const hit = vfs
    .children(dir)
    .filter((e) => isSkillMain(e.name))
    .sort((a, b) => byteCompare(a.name, b.name))[0]
  return hit ? hit.path : null
}

/** skills.rs:274 load_skill_directory */
function loadSkillDirectory(vfs: Vfs, dir: string, fallbackName: string): Parsed | null {
  if (!vfs.stat(dir)?.isDir) return null
  return loadSkillFile(vfs, findSkillMainFile(vfs, dir) ?? `${dir}/SKILL.md`, fallbackName)
}

/** skills.rs:228 load_skill_path: only an exact "SKILL.md" name goes through the folder loader. */
function loadSkillPath(vfs: Vfs, path: string, fallbackName: string): Parsed | null {
  if (baseNameOf(path) === "SKILL.md") return loadSkillDirectory(vfs, parentOf(path), fallbackName)
  return loadSkillFile(vfs, path, fallbackName)
}

interface Candidate {
  id: string
  path: string
}

function isHiddenOrUnsafeSkillDir(name: string): boolean {
  return name.startsWith(".") || name === "node_modules" || normalizeSkillName(name) === null
}

/** skills.rs:151-218: depth first, siblings in byte order, ≤ 8 folders below the root. */
function discoverSkillCandidates(vfs: Vfs, root: string): Candidate[] {
  const out: Candidate[] = []
  // wiki-end: a loose .md inside a skill folder (a folder with SKILL.md, or
  // below one) is that skill's reference page, not a skill of its own. The
  // desktop app listed those too, which filled the list with reference pages.
  const walk = (dir: string, depth: number, insideSkill: boolean) => {
    if (depth > MAX_SKILL_SCAN_DEPTH) return
    if (!vfs.stat(dir)?.isDir) return
    const entries: Entry[] = vfs.children(dir).sort((a, b) => byteCompare(a.name, b.name))
    const inSkill = insideSkill || entries.some((e) => !e.isDir && isSkillMain(e.name))
    for (const e of entries) {
      if (!e.isDir) {
        if (isSkillMain(e.name)) {
          const id = normalizeSkillName(baseNameOf(dir))
          if (id !== null) out.push({ id, path: e.path })
          continue
        }
        const ext = nameExtension(e.name)
        if (!inSkill && ext !== undefined && asciiLower(ext) === "md") {
          const id = normalizeSkillName(nameStem(e.name))
          if (id !== null) out.push({ id, path: e.path })
        }
        continue
      }
      if (isHiddenOrUnsafeSkillDir(e.name)) continue
      walk(e.path, depth + 1, inSkill)
    }
  }
  walk(root, 0, false)
  return out
}

/** skills.rs:48 list_available_skills: sorted by id, the first loadable candidate wins. */
export function listAvailableSkills(vfs: Vfs, project: string): AvailableAgentSkill[] {
  const skills = new Map<string, AvailableAgentSkill>()
  for (const c of discoverSkillCandidates(vfs, skillsRoot(project))) {
    if (skills.has(c.id)) continue
    const parsed = loadSkillPath(vfs, c.path, c.id)
    if (!parsed) continue
    skills.set(c.id, { id: c.id, name: parsed.name, description: parsed.description, source: "project" })
  }
  return Array.from(skills.values()).sort((a, b) => byteCompare(a.id, b.id))
}

/** skills.rs:128 load_one_skill */
function loadOneSkill(vfs: Vfs, root: string, name: string): Parsed | null {
  return (
    loadSkillFile(vfs, `${root}/${name}.md`, name) ??
    loadSkillDirectory(vfs, `${root}/${name}`, name) ??
    (() => {
      const hit = discoverSkillCandidates(vfs, root).find((c) => c.id === name)
      return hit ? loadSkillPath(vfs, hit.path, name) : null
    })()
  )
}

/**
 * skills.rs:34 load_project_skills: ids normalised, unsafe ones dropped, then
 * de-duplicated and sorted (a BTreeSet), unknown ids skipped.
 */
export function loadProjectSkills(vfs: Vfs, project: string, requested: readonly string[]): LoadedAgentSkill[] {
  if (requested.length === 0) return []
  const root = skillsRoot(project)
  const ids = Array.from(new Set(requested.map(normalizeSkillName).filter((x): x is string => x !== null))).sort(byteCompare)
  const out: LoadedAgentSkill[] = []
  for (const id of ids) {
    const parsed = loadOneSkill(vfs, root, id)
    if (!parsed) continue
    out.push({ id, name: parsed.name, description: parsed.description, source: "project", location: parsed.location, root: parsed.root, body: parsed.body })
  }
  return out
}
