// skill.read_file: port of read_active_skill_file and its path resolution
// (src-tauri/src/agent/runtime.rs:2498-2768). Skill folders are virtual paths
// (`/projects/<name>/.llm-wiki/skills/...`); "absolute" means starting with "/".
// `canonicalize` becomes: normalise the virtual path and require that it exists.
import { isWithin, normalizeVirtualPath } from "../paths"
import type { Vfs } from "../vfs"
import { asciiLower, baseNameOf, rustTrim } from "../wiki/rust"
import type { LoadedAgentSkill } from "./skills"
import { isSafeRelativeSkillPath, skillNameLike, type Input } from "./text"

const MAX_SKILL_REFERENCE_BYTES = 256 * 1024
const NOT_FOUND = "No such file or directory (os error 2)"

const isAbsolute = (p: string) => p.startsWith("/") || p.startsWith("\\")

/** fs::canonicalize for a virtual path: normalised, and it must exist. */
function canonical(vfs: Vfs, path: string): string | null {
  try {
    // Path::components drops `.` segments; `..` stays and is refused below.
    const withoutCurDir = path
      .replaceAll("\\", "/")
      .split("/")
      .filter((s) => s !== ".")
      .join("/")
    const p = normalizeVirtualPath(withoutCurDir)
    return vfs.exists(p) ? p : null
  } catch {
    return null
  }
}

function canonicalOr(vfs: Vfs, path: string, what: "skill file" | "skill directory"): string {
  const c = canonical(vfs, path)
  if (c === null) throw `Failed to resolve ${what}: ${NOT_FOUND}`
  return c
}

/** Path::join: an absolute `rel` replaces the base. */
const join = (base: string, rel: string) => (isAbsolute(rel) ? rel : `${base}/${rel}`)
const exists = (vfs: Vfs, path: string) => canonical(vfs, path) !== null

/** Path::strip_prefix after starts_with (component-wise). */
function stripBase(target: string, base: string): string {
  return target === base ? "" : target.slice(base.length + 1)
}

/** runtime.rs:2728 skill_matches_requested_name */
function skillMatchesRequestedName(skill: LoadedAgentSkill, requested: string): boolean {
  const requestedLower = asciiLower(requested)
  if (asciiLower(skill.name) === requestedLower) return true
  const folderMatches = (path: string) => {
    const name = asciiLower(baseNameOf(path))
    return name === requestedLower || name.endsWith(`-${requestedLower}`)
  }
  return folderMatches(skill.root) || folderMatches(skill.location.slice(0, skill.location.lastIndexOf("/")))
}

/** runtime.rs:2711 select_active_skill_for_read */
function selectActiveSkillForRead(skills: LoadedAgentSkill[], requested: string | undefined): LoadedAgentSkill {
  const r = requested === undefined ? "" : rustTrim(requested)
  if (!r) {
    if (skills.length === 1) return skills[0]
    throw "skill.read_file requires skill when multiple skills are active"
  }
  const hit = skills.find((s) => skillMatchesRequestedName(s, r))
  if (!hit) throw `Active skill not found: ${r}`
  return hit
}

const splitOnce = (s: string, sep: string): [string, string] | null => {
  const i = s.indexOf(sep)
  return i < 0 ? null : [s.slice(0, i), s.slice(i + sep.length)]
}
const trimStartSlashes = (s: string) => s.replace(/^\/+/, "")

/** runtime.rs:2576 normalize_requested_path_for_skill */
function normalizeRequestedPathForSkill(vfs: Vfs, skill: LoadedAgentSkill, requestedPath: string): string {
  if (isAbsolute(requestedPath)) {
    const target = canonicalOr(vfs, requestedPath, "skill file")
    const base = canonicalOr(vfs, skill.root, "skill directory")
    if (!isWithin(target, base)) throw "skill.read_file absolute path does not belong to requested skill"
    return stripBase(target, base)
  }
  const normalized = rustTrim(requestedPath).replaceAll("\\", "/")
  const slash = splitOnce(normalized, "/")
  if (slash) {
    if (skillMatchesRequestedName(skill, slash[0])) return slash[1]
    if (skillNameLike(slash[0])) throw "skill.read_file path prefix does not match requested skill"
  }
  const colon = splitOnce(normalized, ":")
  if (colon) {
    if (skillMatchesRequestedName(skill, colon[0])) return trimStartSlashes(colon[1])
    if (skillNameLike(colon[0])) throw "skill.read_file path prefix does not match requested skill"
  }
  return requestedPath
}

/** runtime.rs:2617 resolve_absolute_skill_path */
function resolveAbsoluteSkillPath(vfs: Vfs, skills: LoadedAgentSkill[], requestedPath: string): [LoadedAgentSkill, string] | null {
  if (!isAbsolute(requestedPath)) return null
  const target = canonicalOr(vfs, requestedPath, "skill file")
  for (const skill of skills) {
    const base = canonicalOr(vfs, skill.root, "skill directory")
    if (isWithin(target, base)) {
      const rel = stripBase(target, base)
      if (rel) return [skill, rel]
    }
  }
  return null
}

/** runtime.rs:2679 resolve_unique_existing_skill_path */
function resolveUniqueExistingSkillPath(vfs: Vfs, skills: LoadedAgentSkill[], requestedPath: string): LoadedAgentSkill | null {
  if (!isSafeRelativeSkillPath(requestedPath)) return null
  const matches: LoadedAgentSkill[] = []
  for (const skill of skills) {
    const candidate = canonical(vfs, join(skill.root, requestedPath))
    if (candidate === null) continue
    const base = canonicalOr(vfs, skill.root, "skill directory")
    if (isWithin(candidate, base)) matches.push(skill)
  }
  if (matches.length > 1) throw `skill.read_file path is ambiguous: ${requestedPath}`
  return matches[0] ?? null
}

/** runtime.rs:2669 split_skill_path_prefix */
function splitSkillPathPrefix(path: string): [string, string] | null {
  const colon = splitOnce(path, ":")
  if (colon && skillNameLike(colon[0])) return [colon[0], trimStartSlashes(colon[1])]
  return splitOnce(path, "/")
}

/** runtime.rs:2646 resolve_prefixed_skill_path */
function resolvePrefixedSkillPath(vfs: Vfs, skills: LoadedAgentSkill[], requestedPath: string): [LoadedAgentSkill, string] | null {
  const split = splitSkillPathPrefix(rustTrim(requestedPath).replaceAll("\\", "/"))
  if (!split) return null
  const [prefix, rest] = split
  if (!rustTrim(rest)) return null
  const matched = skills.filter((s) => skillMatchesRequestedName(s, prefix) && exists(vfs, join(s.root, rest)))
  if (matched.length > 1) throw `skill.read_file prefix is ambiguous: ${prefix}`
  return matched.length === 1 ? [matched[0], rest] : null
}

/** runtime.rs:2550 resolve_skill_read_target */
function resolveSkillReadTarget(vfs: Vfs, skills: LoadedAgentSkill[], requestedSkill: string | undefined, requestedPath: string): [LoadedAgentSkill, string] {
  if (requestedSkill !== undefined && rustTrim(requestedSkill)) {
    const skill = selectActiveSkillForRead(skills, requestedSkill)
    return [skill, normalizeRequestedPathForSkill(vfs, skill, requestedPath)]
  }
  const absolute = resolveAbsoluteSkillPath(vfs, skills, requestedPath)
  if (absolute) return absolute
  const unique = resolveUniqueExistingSkillPath(vfs, skills, requestedPath)
  if (unique) return [unique, requestedPath]
  const prefixed = resolvePrefixedSkillPath(vfs, skills, requestedPath)
  if (prefixed) return prefixed
  return [selectActiveSkillForRead(skills, requestedSkill), requestedPath]
}

/** runtime.rs:2498 read_active_skill_file → {skill, path, content}. */
export function readActiveSkillFile(vfs: Vfs, skills: LoadedAgentSkill[], input: Input): { skill: string; path: string; content: string } {
  if (skills.length === 0) throw "skill.read_file requires an active skill"
  const rawPath = typeof input.path === "string" ? rustTrim(input.path) : ""
  if (!rawPath) throw "skill.read_file requires path"
  const requestedSkill = typeof input.skill === "string" ? input.skill : undefined
  const [skill, relativePath] = resolveSkillReadTarget(vfs, skills, requestedSkill, rawPath)
  if (!isSafeRelativeSkillPath(relativePath)) {
    throw "skill.read_file path must be a safe relative path inside the skill directory"
  }
  const base = canonicalOr(vfs, skill.root, "skill directory")
  const target = canonicalOr(vfs, join(base, relativePath), "skill file")
  // Second wall: the safe-path check already keeps `..` out.
  if (!isWithin(target, base)) throw "skill.read_file cannot read outside the active skill directory"
  const meta = vfs.stat(target)
  if (!meta || meta.isDir) throw "skill.read_file target is not a regular file"
  if (meta.size > MAX_SKILL_REFERENCE_BYTES) {
    throw `skill.read_file target is too large (max ${MAX_SKILL_REFERENCE_BYTES} bytes)`
  }
  let content: string
  try {
    content = vfs.readText(target)
  } catch {
    throw "Failed to read skill file as UTF-8 text: stream did not contain valid UTF-8"
  }
  return { skill: skill.name, path: relativePath, content }
}
