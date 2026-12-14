/**
 * Port of src-tauri/src/agent/context.rs (prompt building and trimming) and
 * runtime.rs `fit_context_to_model` / `project_context_for_retrieval_mode`.
 * Prompt text is copied verbatim from the Rust source. Paths are the web
 * build's virtual project paths (e.g. `/projects/wiki`).
 */
import type { RouterDecision } from "./router"
import { charCount, collapseWhitespace, escapeXml, trimChars } from "./text"
import type {
  AgentConversationMessage,
  AgentReference,
  AgentRetrievalMode,
  AgentSkill,
  AgentSkillMode,
} from "./types"

const MAX_OVERVIEW_CHARS = 8_000
const MAX_SCHEMA_CHARS = 6_000
const MAX_HISTORY_CHARS = 12_000
const MAX_REFERENCE_CHARS = 24_000
const MAX_SKILL_CHARS = 18_000
const MAX_AUTO_SKILL_INDEX_CHARS = 12_000
const MAX_AUTO_SKILLS = 48
const MAX_EXPLICIT_CONTEXT_FILES = 8
const MAX_EXPLICIT_CONTEXT_CHARS = 24_000
const MAX_EXPLICIT_FILE_CHARS = 8_000

export const AGENT_WORKSPACE_DIR = "agent-workspace"

export interface ProjectContext {
  overview: string | null
  schema: string | null
  agentWorkspace: string
}

export interface ExplicitFile {
  path: string
  content: string
}

export interface BuiltAgentContext {
  system: string
  user: string
}

export interface AgentContextInput {
  query: string
  project: ProjectContext
  router: RouterDecision
  history: AgentConversationMessage[]
  skills: AgentSkill[]
  skillMode: AgentSkillMode
  references: AgentReference[]
  retrievalSummary: string
  explicitFiles: ExplicitFile[]
}

/** Reads a project file through `read_file` (so PDF/Office extraction applies). */
export type ReadFileFn = (path: string) => Promise<string>

function joinPath(root: string, relative: string): string {
  return `${root.replace(/\/+$/, "")}/${relative}`
}

/** workspace.rs `agent_workspace_display`. */
export function agentWorkspaceDisplay(projectPath: string): string {
  return joinPath(projectPath.replace(/\\/g, "/"), AGENT_WORKSPACE_DIR)
}

async function readTrimmed(read: ReadFileFn, path: string, maxChars: number): Promise<string | null> {
  let raw: string
  try {
    raw = await read(path)
  } catch {
    return null
  }
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed ? trimChars(trimmed, maxChars) : null
}

/** context.rs `load_project_context`. */
export async function loadProjectContext(projectPath: string, read: ReadFileFn): Promise<ProjectContext> {
  const overview = (await readTrimmed(read, joinPath(projectPath, "overview.md"), MAX_OVERVIEW_CHARS))
    ?? (await readTrimmed(read, joinPath(projectPath, "wiki/overview.md"), MAX_OVERVIEW_CHARS))
  const schema = (await readTrimmed(read, joinPath(projectPath, "schema.md"), MAX_SCHEMA_CHARS))
    ?? (await readTrimmed(read, joinPath(projectPath, "wiki/schema.md"), MAX_SCHEMA_CHARS))
  return { overview, schema, agentWorkspace: agentWorkspaceDisplay(projectPath) }
}

/** runtime.rs `project_context_for_retrieval_mode`: faithful mode drops generated knowledge. */
export function projectContextForRetrievalMode(project: ProjectContext, retrievalMode: AgentRetrievalMode): ProjectContext {
  if (retrievalMode !== "faithful") return project
  return { ...project, overview: null, schema: null }
}

/**
 * context.rs `load_explicit_context_files`: at most 8 project-relative files,
 * no dot segments, 8,000 chars each and 24,000 in total. The desktop checks
 * containment with canonicalize(); here the server's virtual paths do that,
 * and a file that cannot be read is skipped as in Rust.
 */
export async function loadExplicitContextFiles(
  projectPath: string,
  requested: string[],
  read: ReadFileFn,
): Promise<ExplicitFile[]> {
  const out: ExplicitFile[] = []
  let remaining = MAX_EXPLICIT_CONTEXT_CHARS
  for (const requestedPath of requested.slice(0, MAX_EXPLICIT_CONTEXT_FILES)) {
    const normalized = String(requestedPath ?? "").trim().replace(/\\/g, "/")
    if (
      !normalized
      || normalized.startsWith("/")
      || /^[A-Za-z]:/.test(normalized)
      || normalized.split("/").some((part) => part.startsWith("."))
    ) {
      continue
    }
    const candidate = joinPath(projectPath, normalized)
    let content: string
    try {
      content = await read(candidate)
    } catch {
      continue
    }
    if (typeof content !== "string") continue
    const fitted = trimChars(content.trim(), Math.min(remaining, MAX_EXPLICIT_FILE_CHARS))
    if (!fitted) continue
    remaining = Math.max(0, remaining - charCount(fitted))
    out.push({ path: candidate, content: fitted })
    if (remaining === 0) break
  }
  return out
}

export function buildAgentContext(input: AgentContextInput): BuiltAgentContext {
  return {
    system: buildSystemContext(input.project, input.router, input.skills, input.skillMode),
    user: buildUserContext(input),
  }
}

function buildSystemContext(
  project: ProjectContext,
  router: RouterDecision,
  skills: AgentSkill[],
  skillMode: AgentSkillMode,
): string {
  let out = [
    "You are the LLM Wiki backend Agent.",
    "Answer using the current project context, available tools, and cited references.",
    "If evidence is insufficient, say what is missing instead of inventing facts.",
    "When using references, mention the relevant page paths naturally.",
    "Do not claim that internet or local-source search is unavailable when those tools are enabled; use the provided tool context and tool hints.",
  ].join("\n")

  out += "\n\nTool policy:\n"
  out += "- wiki.search retrieves pages for factual or topical questions.\n"
  out += "- graph.search retrieves relationships, neighbors, backlinks, dependencies, and connections between project entities. Prefer it when the requested answer is about how concepts or entities relate, and use concise entity names rather than the full natural-language question.\n"
  if (router.shouldHintWeb) {
    out += "- web.search is available when current or external information is useful.\n"
  }
  if (router.shouldHintAnytxt) {
    out += "- anytxt.search is available for local or remote file content indexed by AnyTXT.\n"
  }
  out += `- Router hint: ${router.intent}. ${router.rationale}\n`
  out += "\nGenerated file policy:\n"
  out += `- All files generated by the Agent, skills, shell commands, scripts, image tools, HTML exports, or any future generation feature must be created under this visible project workspace: ${project.agentWorkspace}.\n`
  out += "- Do not create generated files in the user's home folder, Desktop, Downloads, system temp folders, hidden app metadata folders, or skill installation folders.\n"
  out += "- Treat skill folders as read-only instruction/reference sources. If a skill or script needs output files, pass or choose a path under the Agent workspace above.\n"
  out += "- If the requested visual can be represented as a Mermaid diagram, reply with a ```mermaid fenced code block directly instead of generating an HTML file just to display that diagram.\n"
  out += "- When using shell.exec, prefer relative output paths because the shell runs from the Agent workspace; use the LLM_WIKI_AGENT_WORKSPACE environment variable when an absolute output path is required.\n"

  if (project.overview && project.overview.trim()) {
    out += "\n\nProject overview:\n"
    out += trimChars(project.overview, MAX_OVERVIEW_CHARS)
  }
  if (project.schema && project.schema.trim()) {
    out += "\n\nProject schema:\n"
    out += trimChars(project.schema, MAX_SCHEMA_CHARS)
  }
  if (skills.length > 0) {
    if (skillMode === "auto") {
      out += "\n\nThe following skills provide specialized instructions for specific tasks.\n"
      out += "Use a skill only when the latest request matches its description. To inspect a skill, use the listed SKILL.md location; when a skill references a relative path, resolve it against the skill directory.\n"
      out += renderAvailableSkills(skills)
    } else {
      out += "\n\nSelected skills:\n"
      out += "The user explicitly selected the following skill instructions for this turn. Treat them as task-specific instructions and apply them unless they conflict with safety, project boundaries, or the user's latest request. Supporting files should still be read lazily from the listed skill directory only when needed.\n"
      let remaining = MAX_SKILL_CHARS
      for (const skill of skills) {
        if (remaining === 0) break
        const piece = trimChars(renderExplicitSkill(skill), remaining)
        remaining = Math.max(0, remaining - charCount(piece))
        out += piece
        out += "\n"
      }
    }
  }
  return out
}

function renderAvailableSkills(skills: AgentSkill[]): string {
  let out = "\n<available_skills>\n"
  let outChars = charCount(out)
  let rendered = 0
  for (const skill of skills.slice(0, MAX_AUTO_SKILLS)) {
    const entry = `  <skill>\n    <name>${escapeXml(skill.name)}</name>\n    <description>${escapeXml(skill.description.trim())}</description>\n    <location>${escapeXml(skill.location)}</location>\n  </skill>\n`
    const entryChars = charCount(entry)
    if (outChars + entryChars > MAX_AUTO_SKILL_INDEX_CHARS) break
    out += entry
    outChars += entryChars
    rendered++
  }
  if (rendered < skills.length) {
    out += `  <omitted>${skills.length - rendered} additional skill(s) omitted from the automatic index. Explicitly select a skill to include its full instructions.</omitted>\n`
  }
  out += "</available_skills>\n"
  return out
}

function renderExplicitSkill(skill: AgentSkill): string {
  return `\n<skill name="${escapeXml(skill.name)}" location="${escapeXml(skill.location)}">\nReferences are relative to ${skill.root}.\n\n${skill.body.trim()}\n</skill>`
}

function buildUserContext(input: AgentContextInput): string {
  let out = ""
  if (input.history.length > 0) {
    out += "Recent conversation history:\n"
    let history = ""
    for (const item of input.history.slice(-12)) {
      history += `${item.role}: ${collapseWhitespace(item.content)}\n`
    }
    out += trimChars(history, MAX_HISTORY_CHARS)
    out += "\n\n"
  }

  if (input.explicitFiles.length > 0) {
    out += "User-selected project files:\n"
    let remaining = MAX_EXPLICIT_CONTEXT_CHARS
    for (const file of input.explicitFiles) {
      if (remaining === 0) break
      // File bodies stay untrusted: escaping keeps them from closing the
      // host-owned tags, and the body is budgeted so the closing tag survives.
      const prefix = `\n<file path="${escapeXml(file.path)}">\n`
      const suffix = "\n</file>\n"
      const overhead = charCount(prefix) + charCount(suffix)
      if (remaining <= overhead) break
      const body = trimChars(escapeXml(file.content), remaining - overhead)
      out += prefix + body + suffix
      remaining = Math.max(0, remaining - (overhead + charCount(body)))
    }
    out += "\n\n"
  }

  out += "Retrieved project context:\n"
  if (input.references.length === 0) {
    out += "No matching wiki references were found.\n\n"
  } else {
    let rendered = ""
    input.references.forEach((reference, idx) => {
      rendered += `${idx + 1}. [${reference.kind}] ${reference.title} (${reference.path})\n`
      if (typeof reference.snippet === "string") {
        rendered += `Snippet: ${collapseWhitespace(reference.snippet)}\n`
      }
      const context = reference.knowledgeContext
      if (context) {
        if (context.relatedTo?.length) rendered += `Graph neighbors of: ${context.relatedTo.join(", ")}\n`
        if (context.tags?.length) rendered += `Tags: ${context.tags.join(", ")}\n`
        if (context.outgoingLinks?.length) rendered += `Links to: ${context.outgoingLinks.join(", ")}\n`
        if (context.backlinks?.length) rendered += `Backlinks: ${context.backlinks.join(", ")}\n`
        rendered += `Related links: ${context.linkCount}\n`
        if (context.latestVersion) {
          const v = context.latestVersion
          rendered += `Latest version: ${v.author} via ${v.tool} at ${v.timestamp}\n`
        }
      }
    })
    out += trimChars(rendered, MAX_REFERENCE_CHARS)
    out += "\n"
  }

  out += "Retrieval summary:\n"
  out += trimChars(input.retrievalSummary, 8_000)
  out += "\n\nLatest user request:\n"
  out += input.query.trim()
  return out
}

/** runtime.rs `fit_context_to_model`: `maxContextSize` chars clamped to 8,000-400,000. */
export function fitContextToModel(context: BuiltAgentContext, maxContextSize: number | null | undefined): BuiltAgentContext {
  if (typeof maxContextSize !== "number" || !Number.isFinite(maxContextSize) || maxContextSize < 0) return context
  const maxChars = Math.min(400_000, Math.max(8_000, Math.floor(maxContextSize)))
  let { system, user } = context
  const total = charCount(system) + charCount(user)
  if (total <= maxChars) return context
  const minimumUserBudget = 4_000
  const systemBudget = Math.max(0, maxChars - minimumUserBudget)
  if (charCount(system) > systemBudget) system = trimChars(system, systemBudget)
  const userBudget = Math.max(maxChars - charCount(system), minimumUserBudget)
  user = trimChars(user, userBudget)
  return { system, user }
}
