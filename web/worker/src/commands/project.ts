// Ports of src-tauri/src/commands/project.rs.
import { baseName, joinPath, normalizeVirtualPath, PathError } from "../paths"
import { osMessage, type Vfs } from "../vfs"
import { str, type Args } from "./args"
import { TEMPLATE_DIRS, templateFiles } from "./project-template"

export interface WikiProject {
  name: string
  path: string
}

interface Ctx {
  vfs: Vfs
  now: () => number
}

function normalize(raw: string, op: string): string {
  try {
    return normalizeVirtualPath(raw, op)
  } catch (e) {
    throw e instanceof PathError ? e.message : String(e)
  }
}

/** Rust's Local::now() date. A Worker has no local zone, so this is the UTC date. */
function today(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** project.rs:16-242 */
export function createProject(ctx: Ctx, args: Args): WikiProject {
  const name = str(args, "name", "create_project")
  const parent = str(args, "path", "create_project")
  // Path::join with a name holding a separator would create nested folders;
  // the UI never sends one, so refuse it instead of guessing.
  if (name.includes("..")) throw `create_project: '..' is not allowed in a project name`
  if (name.trim() === "" || /[\\/]/.test(name)) throw "create_project: the project name must be a single folder name"
  const root = normalize(joinPath(parent, name), "create_project")
  if (ctx.vfs.exists(root)) throw `Directory already exists: '${root}'`

  for (const dir of TEMPLATE_DIRS) {
    try {
      ctx.vfs.mkdirp(`${root}/${dir}`)
    } catch (e) {
      throw `Failed to create directory '${dir}': ${osMessage(e)}`
    }
  }
  try {
    ctx.vfs.mkdirp(`${root}/.obsidian`)
  } catch (e) {
    throw `Failed to create .obsidian: ${osMessage(e)}`
  }
  for (const [rel, content] of templateFiles(today(ctx.now()))) {
    const file = `${root}/${rel}`
    try {
      ctx.vfs.ensureParent(file)
    } catch (e) {
      throw `Failed to create parent dirs for '${file}': ${osMessage(e)}`
    }
    try {
      ctx.vfs.writeText(file, content)
    } catch (e) {
      throw `Failed to write file '${file}': ${osMessage(e)}`
    }
  }
  return { name, path: root }
}

/** validate_wiki_project_root (project.rs:342-364), messages use the path as given. */
function validateRoot(vfs: Vfs, raw: string): string {
  let root: string
  try {
    root = normalizeVirtualPath(raw)
  } catch {
    throw `Path does not exist: '${raw}'`
  }
  const meta = vfs.stat(root)
  if (!meta) throw `Path does not exist: '${raw}'`
  if (!meta.isDir) throw `Path is not a directory: '${raw}'`
  if (!vfs.exists(`${root}/schema.md`)) throw `Not a valid wiki project (missing schema.md): '${raw}'`
  if (!vfs.stat(`${root}/wiki`)?.isDir) throw `Not a valid wiki project (missing wiki/ directory): '${raw}'`
  return root
}

export function openProject(ctx: Ctx, args: Args): WikiProject {
  const raw = str(args, "path", "open_project")
  const root = validateRoot(ctx.vfs, raw)
  return { name: baseName(root) || "Unknown", path: root }
}

/** The desktop opens a file manager; a browser has none, so only the checks run. */
export function openProjectFolder(ctx: Ctx, args: Args): null {
  validateRoot(ctx.vfs, str(args, "path", "open_project_folder"))
  return null
}

export function openPathInProject(ctx: Ctx, args: Args): null {
  validateRoot(ctx.vfs, str(args, "projectPath", "open_path_in_project"))
  return null
}
