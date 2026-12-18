// wiki-end (web build) only: copy a whole skills folder from the owner's computer
// (for example ~/.claude/skills) into <projectPath>/.llm-wiki/skills in one go.
// The page picks the folder with <input webkitdirectory>; this file decides which
// picked files to send and where they go. The upload itself is in web-skill-adder.tsx.
import { WEB_SKILLS_DIR } from "@/lib/wiki-end-skills"

/** The server refuses files bigger than this (web/worker/src/vfs.ts MAX_FILE_BYTES). */
export const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024

/** Folders that hold installed tools or caches, not the skill itself. */
const SKIP_FOLDERS = new Set(["node_modules", "__pycache__", "venv", "ms-playwright"])

/** Program, archive, media and font files: big, and no use to the AI. */
const SKIP_EXTENSIONS = new Set([
  "dll", "exe", "pak", "dat", "bin", "so", "dylib", "zip",
  "mp4", "mov", "wav", "mp3", "ttf", "otf", "woff", "woff2", "pyc",
])

export interface PickedFile {
  /** webkitRelativePath, e.g. "skills/seo/SKILL.md" (first part = picked folder). */
  relativePath: string
  size: number
}

export interface UploadPlanItem {
  /** Position in the picked list, so the caller sends the right File. */
  index: number
  /** Absolute target path inside the wiki. */
  path: string
  /** Skill folder name, or "" for a loose file at the top. */
  skill: string
}

export interface UploadPlan {
  items: UploadPlanItem[]
  skipped: number
  skills: number
}

function partsOf(relativePath: string): string[] {
  return relativePath.replace(/\\/g, "/").split("/").filter((p) => p !== "")
}

function skipPart(part: string): boolean {
  return part.startsWith(".") || SKIP_FOLDERS.has(part.toLowerCase())
}

function skipName(name: string): boolean {
  const dot = name.lastIndexOf(".")
  return dot > 0 && SKIP_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

/** Which picked files to copy, and where each one goes. Overwrites are fine (sync). */
export function planSkillFolderUpload(projectPath: string, files: PickedFile[]): UploadPlan {
  const split = files.map((file) => partsOf(file.relativePath))
  // The picked folder is one skill when it has SKILL.md right at its top.
  const singleSkill = split.some((parts) => parts.length === 2 && parts[1].toLowerCase() === "skill.md")
  const base = `${projectPath}/${WEB_SKILLS_DIR}`
  const items: UploadPlanItem[] = []
  const skills = new Set<string>()
  let skipped = 0

  split.forEach((parts, index) => {
    const rel = singleSkill ? parts : parts.slice(1)
    const ok =
      parts.length >= 2 &&
      rel.length > 0 &&
      !rel.some(skipPart) &&
      !skipName(rel[rel.length - 1]) &&
      files[index].size <= MAX_UPLOAD_FILE_BYTES
    if (!ok) {
      skipped++
      return
    }
    const skill = rel.length > 1 ? rel[0] : ""
    if (skill) skills.add(skill)
    items.push({ index, path: `${base}/${rel.join("/")}`, skill })
  })

  return { items, skipped, skills: skills.size }
}

export interface LimitResult<T> {
  ok: number
  errors: { item: T; error: string }[]
}

/** Run `worker` over every item, at most `limit` at a time; failures do not stop the rest. */
export async function runWithLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  onProgress?: (done: number) => void,
): Promise<LimitResult<T>> {
  const failed: { at: number; item: T; error: string }[] = []
  let next = 0
  let done = 0
  let ok = 0
  const lane = async () => {
    while (next < items.length) {
      const at = next++
      try {
        await worker(items[at])
        ok++
      } catch (err) {
        failed.push({ at, item: items[at], error: err instanceof Error ? err.message : String(err) })
      }
      onProgress?.(++done)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  failed.sort((a, b) => a.at - b.at)
  return { ok, errors: failed.map(({ item, error }) => ({ item, error })) }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}
