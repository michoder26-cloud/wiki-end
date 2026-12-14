/**
 * Port of the pure parts of src-tauri/src/agent/runtime.rs: request
 * defaults, budgets, retrieval signatures, the loop prompts (text copied
 * verbatim), the action parser, the user.ask sanitiser, observation
 * rendering, permissions, image checks and the final-answer fallbacks.
 * Errors are thrown as bare strings, like Tauri command errors.
 */
import { canonicalJson, collapseWhitespace, eqIgnoreAsciiCase, takeChars, trimChars } from "./text"
import type {
  AgentChatRequest,
  AgentImage,
  AgentLlmConfigLike,
  AgentLoopAction,
  AgentMode,
  AgentObservation,
  AgentReference,
  AgentRetrievalMode,
  AgentSkill,
  AgentSkillMode,
  AgentUserInputField,
  AgentUserInputOption,
  AgentUserInputRequest,
} from "./types"

export const DEFAULT_CHAT_SEARCH_RESULTS = 5
export const MAX_CHAT_SEARCH_RESULTS = 10
export const MAX_IMAGES_PER_TURN = 5
export const MAX_IMAGE_BASE64_BYTES = 7 * 1024 * 1024
export const MAX_AGENT_TOOL_ITERATIONS = 8
export const AGENT_STRUCTURED_MAX_TOKENS = 8192
export const AGENT_SKILL_STRUCTURED_MAX_TOKENS = 16384
const MAX_USER_INPUT_FIELDS = 12
const MAX_USER_INPUT_OPTIONS = 8
const MAX_USER_INPUT_TEXT_CHARS = 400

// ---------------------------------------------------------------------------
// Request (types.rs serde defaults)

type Json = Record<string, unknown>

const MODES: AgentMode[] = ["fast", "standard", "deep", "local_first"]
const RETRIEVAL_MODES: AgentRetrievalMode[] = ["standard", "smart", "faithful"]
const SKILL_MODES: AgentSkillMode[] = ["auto", "explicit"]

function isObject(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function enumField<T extends string>(raw: Json, key: string, allowed: T[], fallback: T): T {
  const value = raw[key]
  if (value === undefined || value === null) return fallback
  if (typeof value === "string" && (allowed as string[]).includes(value)) return value as T
  throw `invalid args \`request\`: unknown ${key} ${JSON.stringify(value)}, expected one of ${allowed.join(", ")}`
}

function boolField(raw: Json, key: string, fallback: boolean): boolean {
  const value = raw[key]
  return typeof value === "boolean" ? value : fallback
}

function optBool(raw: Json, key: string): boolean | null {
  const value = raw[key]
  return typeof value === "boolean" ? value : null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function optString(raw: Json, key: string): string | null {
  const value = raw[key]
  return typeof value === "string" ? value : null
}

/** Applies the serde defaults of `AgentChatRequest`. Throws a string for an invalid request. */
export function normalizeChatRequest(input: unknown): AgentChatRequest {
  if (!isObject(input)) throw "invalid args `request`: expected an object"
  if (typeof input.message !== "string") throw "invalid args `request`: missing field `message`"
  const tools = isObject(input.tools) ? input.tools : {}
  const topK = input.topK
  return {
    message: input.message,
    sessionId: optString(input, "sessionId"),
    runId: optString(input, "runId"),
    mode: enumField(input, "mode", MODES, "standard"),
    retrievalMode: enumField(input, "retrievalMode", RETRIEVAL_MODES, "standard"),
    tools: {
      wiki: boolField(tools, "wiki", true),
      web: boolField(tools, "web", false),
      anytxt: boolField(tools, "anytxt", false),
    },
    topK: typeof topK === "number" && Number.isInteger(topK) && topK >= 0 ? topK : null,
    includeContent: optBool(input, "includeContent"),
    history: Array.isArray(input.history)
      ? input.history
        .filter((m): m is Json => isObject(m) && typeof m.role === "string" && typeof m.content === "string")
        .map((m) => ({ role: m.role as string, content: m.content as string }))
      : [],
    historyExplicit: boolField(input, "historyExplicit", false),
    skills: stringList(input.skills),
    contextFiles: stringList(input.contextFiles),
    skillMode: enumField(input, "skillMode", SKILL_MODES, "explicit"),
    approvedShellCommands: stringList(input.approvedShellCommands),
    shellCommand: optString(input, "shellCommand"),
    images: Array.isArray(input.images)
      ? input.images
        .filter((m): m is Json => isObject(m))
        .map((m) => ({ mediaType: String(m.mediaType ?? ""), dataBase64: String(m.dataBase64 ?? "") }))
      : [],
    stream: optBool(input, "stream"),
    allowEmptyRetrieval: boolField(input, "allowEmptyRetrieval", false),
    persistSession: boolField(input, "persistSession", true),
  }
}

/** provider.rs `is_usable_for_backend_http`. */
export function isUsableForBackendHttp(config: AgentLlmConfigLike | null | undefined): boolean {
  if (!config || typeof config !== "object") return false
  const has = (value: unknown) => typeof value === "string" && value.trim().length > 0
  const hasModel = has(config.model)
  switch (config.provider) {
    case "openai":
    case "anthropic":
    case "google":
    case "azure":
    case "minimax":
      return hasModel && has(config.apiKey)
    case "ollama":
      return hasModel && has(config.ollamaUrl)
    case "custom":
      return hasModel && has(config.customEndpoint)
    default:
      // claude-code / codex-cli run local programs; unknown providers are not usable.
      return false
  }
}

export function agentStructuredMaxTokens(hasSkills: boolean): number {
  return hasSkills ? AGENT_SKILL_STRUCTURED_MAX_TOKENS : AGENT_STRUCTURED_MAX_TOKENS
}

/** runtime.rs `validate_images`. */
export function validateImages(images: AgentImage[]): void {
  if (images.length > MAX_IMAGES_PER_TURN) {
    throw `At most ${MAX_IMAGES_PER_TURN} images can be attached to one Agent turn`
  }
  for (const image of images) {
    const mediaType = image.mediaType.trim()
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mediaType)) {
      throw `Unsupported image media type: ${mediaType}`
    }
    if (image.dataBase64.length > MAX_IMAGE_BASE64_BYTES) throw "Attached image is too large"
    if (!image.dataBase64.trim()) throw "Attached image is empty"
  }
}

// ---------------------------------------------------------------------------
// Budgets and signatures

export function agentLoopIterationBudget(mode: AgentMode, hasSkills: boolean): number {
  if (!hasSkills) {
    return mode === "fast" ? 4 : mode === "deep" ? 12 : MAX_AGENT_TOOL_ITERATIONS
  }
  return mode === "fast" ? 8 : mode === "deep" ? 20 : 16
}

export function agentLoopRetrievalBudget(
  mode: AgentMode,
  retrievalMode: AgentRetrievalMode,
  hasExplicitSkills: boolean,
): number {
  if (retrievalMode === "faithful") return mode === "fast" ? 2 : mode === "deep" ? 5 : 3
  if (retrievalMode === "smart") return mode === "fast" ? 3 : mode === "deep" ? 6 : 4
  const base = mode === "fast" ? 2 : mode === "deep" ? 8 : 4
  return hasExplicitSkills ? base + 4 : base
}

const RETRIEVAL_TOOLS = ["wiki.search", "wiki.read_page", "source.search", "graph.search", "web.search", "anytxt.search"]

export function isAgentRetrievalTool(tool: string): boolean {
  return RETRIEVAL_TOOLS.includes(tool)
}

export function retrievalSignature(tool: string, input: Json, mode: AgentRetrievalMode): string {
  if (mode === "standard") return `${tool}:${canonicalJson(input)}`
  const normalized: Json = { ...input }
  if (typeof normalized.query === "string") {
    normalized.query = normalized.query
      .toLowerCase()
      // char::is_whitespace or char::is_ascii_punctuation
      .split(/[\s!-/:-@[-`{-~]/)
      .filter((part) => part.length > 0)
      .join(" ")
  }
  return `${tool}:${canonicalJson(normalized)}`
}

export function smartEvidenceCount(references: AgentReference[]): number {
  return new Set(references.map((reference) => `${reference.kind}:${reference.path}`)).size
}

export function retrievalAddedEvidence(tool: string, summary: string, before: number, after: number): boolean {
  if (after > before) return true
  if (tool === "wiki.read_page") {
    const newline = summary.indexOf("\n")
    return newline >= 0 && summary.slice(newline + 1).trim().length > 0
  }
  return false
}

// ---------------------------------------------------------------------------
// Prompts (copied verbatim from runtime.rs)

export function buildAgentLoopSystem(baseSystem: string, retrievalMode: AgentRetrievalMode): string {
  const smartRetrieval = retrievalMode === "smart"
    ? "\nSmart retrieval is enabled. Treat retrieval as a bounded evidence loop: after every observation, identify only the unresolved evidence gap, then either issue one concise revised retrieval action or answer. Prefer reading/following already discovered pages before broadening the query. Do not repeat equivalent queries. Stop as soon as the available evidence supports a cited answer; optional background is not a reason to continue."
    : ""
  const faithfulRetrieval = retrievalMode === "faithful"
    ? "\nFaithful-source mode is enabled by explicit user choice. Answer only from raw source excerpts returned by source.search or explicitly attached source files. Preserve quoted wording exactly and cite the source path beside every quotation or factual claim. Clearly distinguish verbatim quotations from explanation. Generated wiki pages, graph context, web results, AnyTXT results, and unsupported background knowledge are not evidence in this mode. If the available excerpts are insufficient, state that limitation instead of reconstructing or guessing."
    : ""
  const retrievalExample = retrievalMode === "faithful"
    ? "1. {\"action\":\"tool\",\"tool\":\"source.search\",\"query\":\"...\"}"
    : "1. {\"action\":\"tool\",\"tool\":\"wiki.search\",\"query\":\"...\"}"
  return `${baseSystem}\n\nAgent loop protocol:\n`
    + "Return only compact JSON. Do not wrap it in markdown.\n"
    + "Choose exactly one action per turn:\n"
    + `${retrievalExample}\n`
    + "2. {\"action\":\"tool\",\"tool\":\"user.ask\",\"title\":\"...\",\"description\":\"...\",\"fields\":[{\"id\":\"choice\",\"type\":\"single\",\"label\":\"...\",\"options\":[{\"label\":\"...\",\"value\":\"...\",\"recommended\":true}]}]}\n"
    + "3. {\"action\":\"tool\",\"tool\":\"workspace.write_file\",\"path\":\"cover-image/cover.svg\",\"content\":\"...\"}\n"
    + "3b. {\"action\":\"tool\",\"tool\":\"workspace.append_file\",\"path\":\"deck/index.html\",\"content\":\"...\"}\n"
    + "4. {\"action\":\"final\",\"answer\":\"...\"}\n"
    + "Use tools when they are useful, then wait for the observation in the next turn before deciding the next step.\n"
    + "Do not return natural-language plans such as \"I need to read...\" or \"Let me search...\". If you intend to read/search/write/run something, return the matching tool JSON action in this turn.\n"
    + "Do not merely announce that you will use a skill or tool. If a skill references a file under its own directory, call skill.read_file with a relative path. If a skill requires an actual command-line generation step, call shell.exec.\n"
    + "Use skill.read_file for skill Markdown/reference files. Do not use shell.exec, test, cat, or ls merely to inspect skill files or optional preference files.\n"
    + "Use user.ask when a skill or task needs structured user choices, text input, confirmations, or multiple fields before it can continue. Do not simulate this by writing plain-text questions when a structured form is appropriate.\n"
    + "Use workspace.write_file for generated artifacts such as SVG, HTML, Markdown drafts, JSON, or scripts. For large HTML/PPT files, first call workspace.write_file with an empty or small opening chunk, then call workspace.append_file with subsequent chunks, and finish only after the file contains closing tags such as </html>. Do not inline large heredocs or generated file bodies inside shell.exec JSON.\n"
    + "Do not claim that a generated file exists until a workspace.write_file or shell.exec observation confirms it. In the final answer, mention only observed generated file paths.\n"
    + "Converge quickly. Do not keep reading optional references, running optional validation, or polishing after the requested deliverable has been written. Prefer final as soon as the core user request is satisfied.\n"
    + "Only use shell.exec when active skill instructions or the user's explicit request require command-line work after files have been written with workspace.write_file. Generated files must be written under the Agent workspace described above. Commands whose explicit file paths stay inside the Agent workspace can run without an approval prompt; commands that mention external paths, home directories, downloads, temp folders, or network URLs require approval.\n"
    + `Use wiki.write_page only when the user explicitly asks to create or update a wiki page. Existing pages are create-only unless allowOverwrite is explicitly justified by the user's request.${smartRetrieval}${faithfulRetrieval}`
}

export function buildAgentFinalSystem(baseSystem: string, retrievalMode: AgentRetrievalMode): string {
  const faithfulRetrieval = retrievalMode === "faithful"
    ? " Faithful-source mode remains in force: use only raw source excerpts or explicitly attached source files as evidence, cite their paths, preserve quotations exactly, and disclose insufficient evidence rather than guessing."
    : ""
  return `${baseSystem}\n\nThe retrieval phase is complete. No tools are available now. Answer the user's latest request directly using the permitted context and tool observations already provided.${faithfulRetrieval} Return only compact JSON in the form {"action":"final","answer":"..."}. Do not request, announce, or simulate another search or file read.`
}

export function buildAgentFinalUser(baseUser: string, observations: AgentObservation[]): string {
  let out = baseUser
  if (observations.length > 0) {
    out += "\n\nCompleted tool observations:\n"
    out += renderObservations(observations)
  }
  out += "\n\nProvide the final answer now. No further tool action is permitted."
  return out
}

export function buildAgentLoopUser(
  baseUser: string,
  request: AgentChatRequest,
  skills: AgentSkill[],
  observations: AgentObservation[],
  iteration: number,
  maxIterations: number,
  hasGeneratedWorkspaceFile: boolean,
): string {
  let out = baseUser
  out += "\n\nAvailable Agent tools for this turn:\n"
  if (request.tools.wiki) {
    if (request.retrievalMode === "faithful") {
      out += "- source.search: search raw source excerpts. This is the only retrieval tool permitted in faithful-source mode.\n"
    } else {
      out += "- wiki.search: retrieve wiki pages for factual or topical questions.\n"
      out += "- wiki.read_page: read a specific wiki markdown page by path.\n"
      out += "- source.search: search raw source snippets.\n"
      out += "- graph.search: retrieve relationships, neighbors, backlinks, dependencies, and connections between entities. Prefer it for relational questions and query with concise entity or concept names.\n"
      out += "- wiki.write_page: create a wiki markdown page when explicitly requested.\n"
    }
  }
  if (request.tools.web && request.retrievalMode !== "faithful") {
    out += "- web.search: search external web sources.\n"
  }
  if (request.tools.anytxt && request.retrievalMode !== "faithful") {
    out += "- anytxt.search: search files indexed by AnyTXT.\n"
  }
  if (skills.length > 0) {
    out += "- skill.read_file: read a Markdown/reference file from an active skill directory by relative path. Prefer this over shell.exec for skill references.\n"
    out += "- user.ask: pause and show the user a structured form with single-choice, multi-choice, text, textarea, or confirmation fields when an active skill needs user input.\n"
    out += "- workspace.write_file: write generated artifacts under agent-workspace by relative path. For large HTML/PPT, initialize the file and then append chunks.\n"
    out += "- workspace.append_file: append content to a generated artifact under agent-workspace. Prefer this for large HTML/PPT after workspace.write_file.\n"
    out += "- shell.exec: run a command from the Agent workspace when a selected/available skill requires command-line work. Workspace-local commands can run directly; external paths or network access require approval.\n"
  }
  if (observations.length === 0) {
    out += "\nTool observations so far: none.\n"
  } else {
    out += "\nTool observations so far:\n"
    out += renderObservations(observations)
    out += "\n"
  }
  const stepNumber = iteration + 1
  const remainingAfterThis = Math.max(0, maxIterations - stepNumber)
  out += `\nIteration budget: step ${stepNumber} of ${maxIterations}. You have ${remainingAfterThis} step(s) after this response.\n`
  if (hasGeneratedWorkspaceFile) {
    out += "A generated workspace file has already been observed. If it satisfies the core request, return final now with the file path. Do not spend remaining steps on optional validation or extra reference reads unless the user explicitly required them.\n"
  }
  if (remainingAfterThis <= 2) {
    out += "Budget is nearly exhausted. Return final now if any useful answer or generated file exists. Use at most one more tool only when it is strictly required to complete or close an already-started file; skip optional checks, optional reads, and style polishing.\n"
  }
  out += "\nReturn the next JSON action now. Prefer {\"action\":\"final\",\"answer\":\"...\"} whenever the core request is already satisfied."
  return out
}

export function renderObservations(observations: AgentObservation[]): string {
  return observations
    .map((observation, idx) => `${idx + 1}. ${observation.tool}:\n${trimChars(observation.summary, 8_000)}`)
    .join("\n\n")
}

// ---------------------------------------------------------------------------
// Action parser

const INVALID_TRUNCATED =
  "Invalid or truncated Agent tool JSON. Return one complete compact JSON object. For large generated files, initialize with workspace.write_file and continue with workspace.append_file chunks instead of putting the whole file or heredocs in one JSON object."
const INVALID_PLAIN =
  "Agent loop responses must be compact JSON. Return either a tool action like {\"action\":\"tool\",\"tool\":\"wiki.read_page\",\"path\":\"...\"} or a final action like {\"action\":\"final\",\"answer\":\"...\"}. Do not return plain text."

const STRING_FIELDS = ["tool", "answer", "title", "description", "query", "skill", "command", "path", "content"] as const
const BOOL_FIELDS = ["allowOverwrite", "includeContent"] as const
const UINT_FIELDS = ["timeoutSeconds", "topK"] as const

/**
 * serde's view of `AgentLoopAction`: unknown keys are ignored, a known key
 * with the wrong type fails the whole parse, `null` means "absent" for the
 * Option fields, and `action` (a plain String) must be a string if present.
 */
function deserializeAction(text: string): AgentLoopAction | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(value)) return null
  const action: AgentLoopAction = { action: "" }
  if ("action" in value) {
    if (typeof value.action !== "string") return null
    action.action = value.action
  }
  for (const key of STRING_FIELDS) {
    const v = value[key]
    if (v === undefined || v === null) continue
    if (typeof v !== "string") return null
    action[key] = v
  }
  for (const key of BOOL_FIELDS) {
    const v = value[key]
    if (v === undefined || v === null) continue
    if (typeof v !== "boolean") return null
    action[key] = v
  }
  for (const key of UINT_FIELDS) {
    const v = value[key]
    if (v === undefined || v === null) continue
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return null
    action[key] = v
  }
  for (const key of ["fields", "questions"] as const) {
    const v = value[key]
    if (v !== undefined && v !== null) action[key] = v
  }
  return action
}

/** runtime.rs `extract_json_object`: first "{" to last "}". */
export function extractJsonObject(raw: string): string | null {
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start < 0 || end < 0 || end <= start) return null
  return raw.slice(start, end + 1)
}

export function looksLikeAgentToolJson(value: string): boolean {
  const trimmed = value.trimStart()
  return trimmed.startsWith("{")
    && (trimmed.includes("\"action\"") || trimmed.includes("\"tool\"") || trimmed.includes("\"command\""))
}

const LOOP_TOOL_NAMES = [
  "wiki.search", "wiki.read_page", "wiki.write_page", "source.search", "graph.search", "web.search",
  "anytxt.search", "skill.read_file", "workspace.write_file", "workspace.append_file", "shell.exec",
  "deep_research.run",
]

export function isUserAskTool(tool: string): boolean {
  return ["user.ask", "user_input.ask", "askUserQuestion", "AskUserQuestion", "ask_user_question"].includes(tool.trim())
}

function isAgentLoopToolName(value: string): boolean {
  return LOOP_TOOL_NAMES.includes(value) || isUserAskTool(value)
}

function normalizeAgentLoopAction(action: AgentLoopAction): AgentLoopAction {
  const trimmedAction = action.action.trim()
  if ((action.tool === undefined || action.tool === null) && isAgentLoopToolName(trimmedAction)) {
    action.tool = trimmedAction
    action.action = "tool"
  }
  if (typeof action.tool === "string" && isAgentLoopToolName(action.tool)) {
    action.action = "tool"
  }
  if (!action.action.trim()) {
    action.action = typeof action.tool === "string" ? "tool" : "final"
  }
  if (typeof action.tool === "string" && isUserAskTool(action.tool)) {
    action.tool = "user.ask"
  }
  return action
}

/** runtime.rs `parse_agent_loop_action`. */
export function parseAgentLoopAction(raw: string): AgentLoopAction {
  const trimmed = raw.trim()
  const direct = deserializeAction(trimmed)
  if (direct) return normalizeAgentLoopAction(direct)
  const json = extractJsonObject(trimmed)
  if (json !== null) {
    const extracted = deserializeAction(json)
    if (extracted) return normalizeAgentLoopAction(extracted)
  }
  return {
    action: "invalid_tool_json",
    answer: looksLikeAgentToolJson(trimmed) ? INVALID_TRUNCATED : INVALID_PLAIN,
  }
}

// ---------------------------------------------------------------------------
// user.ask sanitiser

/** Rust `char::is_control` (Unicode general category Cc). */
function isControl(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
}

function cleanUserInputText(value: string): string | null {
  let kept = ""
  let n = 0
  for (const ch of value) {
    if (ch === "<" || ch === ">" || isControl(ch)) continue
    if (n >= MAX_USER_INPUT_TEXT_CHARS) break
    kept += ch
    n++
  }
  const cleaned = kept.trim()
  return cleaned ? cleaned : null
}

function cleanUserInputId(value: string): string | null {
  const cleaned = takeChars(value.replace(/[^A-Za-z0-9_-]/g, ""), 64)
  return cleaned ? cleaned : null
}

/** serde_json `obj.get(a).or_else(|| obj.get(b))`: the first key that exists, even if its value is null. */
function firstPresent(obj: Json, keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key]
  }
  return undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function uniqueUserInputKey(used: Set<string>, base: string, idx: number): string {
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  for (let suffix = 2; suffix <= MAX_USER_INPUT_FIELDS + MAX_USER_INPUT_OPTIONS + 2; suffix++) {
    const candidate = `${base}_${suffix}`
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
  }
  const fallback = `field_${idx + 1}`
  if (!used.has(fallback)) {
    used.add(fallback)
    return fallback
  }
  const last = `field_${idx + 1}_${used.size + 1}`
  used.add(last)
  return last
}

function normalizeUserInputFieldType(value: string): string | null {
  switch (value.trim()) {
    case "single": case "singleChoice": case "radio": case "select": return "single"
    case "multi": case "multiChoice": case "checkbox": case "checkboxes": return "multi"
    case "text": case "input": return "text"
    case "textarea": case "longText": return "textarea"
    case "confirm": case "boolean": case "switch": return "confirm"
    default: return null
  }
}

function sanitizeUserInputOption(value: unknown): AgentUserInputOption | null {
  if (!isObject(value)) return null
  const labelRaw = asString(firstPresent(value, ["label", "title"]))
  const label = labelRaw === undefined ? null : cleanUserInputText(labelRaw)
  if (!label) return null
  const valueRaw = asString(value.value)
  const optionValue = (valueRaw === undefined ? null : cleanUserInputText(valueRaw)) ?? label
  const option: AgentUserInputOption = { label, value: optionValue }
  const descriptionRaw = asString(value.description)
  const description = descriptionRaw === undefined ? null : cleanUserInputText(descriptionRaw)
  if (description) option.description = description
  if (typeof value.recommended === "boolean") option.recommended = value.recommended
  return option
}

function validateUserInputDefault(fieldType: string, value: unknown, options: AgentUserInputOption[]): boolean {
  switch (fieldType) {
    case "single":
      return typeof value === "string" && options.some((option) => option.value === value)
    case "multi":
      return Array.isArray(value)
        && value.every((item) => typeof item === "string" && options.some((option) => option.value === item))
    case "text":
    case "textarea":
      return typeof value === "string"
    case "confirm":
      return typeof value === "boolean"
    default:
      return false
  }
}

function sanitizeUserInputField(value: unknown, idx: number): AgentUserInputField | null {
  if (!isObject(value)) return null
  const fieldType = normalizeUserInputFieldType(asString(firstPresent(value, ["type", "kind"])) ?? "single")
  if (!fieldType) return null
  const idRaw = asString(firstPresent(value, ["id", "name"]))
  const id = (idRaw === undefined ? null : cleanUserInputId(idRaw)) ?? `field_${idx + 1}`
  const labelRaw = asString(firstPresent(value, ["label", "question", "header"]))
  const label = (labelRaw === undefined ? null : cleanUserInputText(labelRaw)) ?? `Question ${idx + 1}`
  const descriptionRaw = asString(value.description)
  const description = descriptionRaw === undefined ? null : cleanUserInputText(descriptionRaw)
  const placeholderRaw = asString(value.placeholder)
  const placeholder = placeholderRaw === undefined ? null : cleanUserInputText(placeholderRaw)
  const usedOptionValues = new Set<string>()
  const options: AgentUserInputOption[] = []
  if (Array.isArray(value.options)) {
    value.options.slice(0, MAX_USER_INPUT_OPTIONS).forEach((item, optionIdx) => {
      const option = sanitizeUserInputOption(item)
      if (!option) return
      option.value = uniqueUserInputKey(usedOptionValues, option.value, optionIdx)
      options.push(option)
    })
  }
  if ((fieldType === "single" || fieldType === "multi") && options.length === 0) return null
  const field: AgentUserInputField = { id, type: fieldType, label }
  if (description) field.description = description
  if (placeholder) field.placeholder = placeholder
  if (options.length > 0) field.options = options
  const defaultValue = firstPresent(value, ["defaultValue", "default"])
  if (defaultValue !== undefined && validateUserInputDefault(fieldType, defaultValue, options)) {
    field.defaultValue = defaultValue
  }
  return field
}

/** runtime.rs `sanitize_user_input_request`. */
export function sanitizeUserInputRequest(action: AgentLoopAction, newId: () => string): AgentUserInputRequest {
  const rawFields = action.fields !== undefined && action.fields !== null ? action.fields : action.questions
  if (rawFields === undefined || rawFields === null) throw "user.ask requires fields or questions"
  if (!Array.isArray(rawFields)) throw "user.ask fields must be an array"
  const fields: AgentUserInputField[] = []
  const usedFieldIds = new Set<string>()
  rawFields.slice(0, MAX_USER_INPUT_FIELDS).forEach((value, idx) => {
    const field = sanitizeUserInputField(value, idx)
    if (!field) return
    field.id = uniqueUserInputKey(usedFieldIds, field.id, idx)
    fields.push(field)
  })
  if (fields.length === 0) throw "user.ask requires at least one valid field"
  const requestId = newId()
  const title = cleanUserInputText(action.title ?? "Input required") ?? "Input required"
  const description = cleanUserInputText(
    action.description ?? "Please provide the requested information so the Agent can continue.",
  )
  // Key order of the Rust struct: requestId, title, description, fields.
  return description ? { requestId, title, description, fields } : { requestId, title, fields }
}

// ---------------------------------------------------------------------------
// Tool inputs, summaries, permissions

function nonEmptyTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

/** runtime.rs `agent_loop_tool_input`. */
export function agentLoopToolInput(request: AgentChatRequest, tool: string, action: AgentLoopAction): Json {
  const topK = Math.min(
    MAX_CHAT_SEARCH_RESULTS,
    Math.max(1, action.topK ?? request.topK ?? DEFAULT_CHAT_SEARCH_RESULTS),
  )
  switch (tool) {
    case "wiki.search":
    case "source.search":
    case "graph.search":
    case "web.search":
    case "anytxt.search": {
      const query = nonEmptyTrimmed(action.query)
      if (!query) throw `${tool} requires query`
      return { query, topK, includeContent: action.includeContent ?? request.includeContent ?? false }
    }
    case "wiki.read_page": {
      const path = nonEmptyTrimmed(action.path)
      if (!path) throw "wiki.read_page requires path"
      return { path }
    }
    case "skill.read_file": {
      const path = nonEmptyTrimmed(action.path)
      if (!path) throw "skill.read_file requires path"
      return { skill: nonEmptyTrimmed(action.skill), path }
    }
    case "wiki.write_page": {
      const path = nonEmptyTrimmed(action.path)
      if (!path) throw "wiki.write_page requires path"
      const content = nonEmptyTrimmed(action.content)
      if (!content) throw "wiki.write_page requires content"
      return { path, content, allowOverwrite: action.allowOverwrite ?? false }
    }
    case "workspace.write_file":
    case "workspace.append_file": {
      const toolName = action.tool ?? "workspace.write_file"
      const path = nonEmptyTrimmed(action.path)
      if (!path) throw `${toolName} requires path`
      if (typeof action.content !== "string") throw `${toolName} requires content`
      return { path, content: action.content }
    }
    case "shell.exec": {
      const command = nonEmptyTrimmed(action.command ?? action.query)
      if (!command) throw "shell.exec requires command"
      return { command, timeoutSeconds: action.timeoutSeconds ?? null }
    }
    default:
      throw `Unknown Agent tool: ${tool}`
  }
}

/** runtime.rs `summarize_tool_input`: the `input` of a toolStart event. */
export function summarizeToolInput(tool: string, input: Json): string | null {
  const pick = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : null)
  switch (tool) {
    case "wiki.search":
    case "source.search":
    case "graph.search":
    case "web.search":
    case "anytxt.search":
      return pick("query")
    case "wiki.read_page":
    case "wiki.write_page":
    case "workspace.write_file":
    case "workspace.append_file":
    case "skill.read_file":
      return pick("path")
    case "shell.exec":
      return pick("command")
    default:
      return null
  }
}

/**
 * runtime.rs `require_tool_permission`. The desktop's PermissionPolicy
 * (`api_default`) allows every capability, so only the per-turn switches,
 * faithful mode and unknown tools can refuse.
 */
export function requireToolPermission(tool: string, request: AgentChatRequest): void {
  if (
    request.retrievalMode === "faithful"
    && ["wiki.search", "wiki.read_page", "graph.search", "web.search", "anytxt.search"].includes(tool)
  ) {
    throw `${tool} is unavailable in faithful-source mode; use source.search`
  }
  switch (tool) {
    case "wiki.search":
    case "wiki.read_page":
    case "graph.search":
    case "source.search":
    case "wiki.write_page":
      if (!request.tools.wiki) throw `${tool} is disabled for this turn`
      return
    case "workspace.write_file":
    case "workspace.append_file":
    case "skill.read_file":
    case "shell.exec":
      return
    case "web.search":
      if (!request.tools.web) throw "web.search is disabled for this turn"
      return
    case "anytxt.search":
      if (!request.tools.anytxt) throw "anytxt.search is disabled for this turn"
      return
    case "deep_research.run":
      throw "deep_research.run is not available in the loop executor; use web.search, anytxt.search, source.search, and wiki.search directly"
    default:
      throw `Unknown Agent tool: ${tool}`
  }
}

// ---------------------------------------------------------------------------
// Final answers

/** runtime.rs `forced_final_answer`. */
export function forcedFinalAnswer(raw: string, action: AgentLoopAction, references: AgentReference[]): string {
  if (eqIgnoreAsciiCase(action.action, "final")) {
    const answer = nonEmptyTrimmed(action.answer)
    if (answer) return answer
  }
  const trimmed = raw.trim()
  if (trimmed && !looksLikeAgentToolJson(trimmed)) return trimmed
  if (references.length === 0) {
    return "I could not find enough project context to answer this request reliably."
  }
  let answer = "I found the following relevant project context:\n"
  for (const reference of references.slice(0, 8)) {
    answer += `- ${reference.title} (${reference.path})`
    if (typeof reference.snippet === "string") {
      answer += `: ${trimChars(collapseWhitespace(reference.snippet), 320)}`
    }
    answer += "\n"
  }
  return answer
}

/** runtime.rs `agent_iteration_limit_answer`. */
export function agentIterationLimitAnswer(
  maxIterations: number,
  observationCount: number,
  references: AgentReference[],
): string {
  const seen = new Set<string>()
  const workspacePaths: string[] = []
  for (const reference of references) {
    if (reference.kind !== "workspace" || !reference.path.trim() || seen.has(reference.path)) continue
    seen.add(reference.path)
    workspacePaths.push(reference.path)
  }
  if (workspacePaths.length === 0) {
    return `The Agent reached the tool-iteration limit after ${maxIterations} step(s). It gathered ${observationCount} tool observation(s), but did not produce a final answer. Please narrow the request or ask it to continue from the latest result.`
  }
  let answer = `The Agent reached the tool-iteration budget after ${maxIterations} step(s), but it did generate file(s).\n\nGenerated files:\n`
  for (const path of workspacePaths) answer += `- ${path}\n`
  answer += "\nOpen the generated file reference(s) to preview them. Some optional validation or follow-up steps may not have completed."
  return answer
}
