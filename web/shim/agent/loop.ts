/**
 * Port of src-tauri/src/agent/runtime.rs `run_once_with_cancel_and_events`,
 * `run_agent_loop`, `execute_agent_loop_tool` and `record_loop_tool_success`
 * for the browser. Tools that scan project files run on the server through
 * `invoke("agent_tool", …)` (web/design/AGENT-CONTRACT.md); web search uses
 * the browser's search settings; shell.exec and anytxt.search are refused.
 */
import type { LlmConfig } from "@/stores/wiki-store"
import type { ChatMessage, ContentBlock, RequestOverrides, StreamCallbacks } from "@/lib/llm-client"
import { checkCancel, raceCancel } from "./cancel"
import {
  buildAgentContext,
  fitContextToModel,
  loadExplicitContextFiles,
  loadProjectContext,
  projectContextForRetrievalMode,
} from "./context"
import {
  agentIterationLimitAnswer,
  agentLoopIterationBudget,
  agentLoopRetrievalBudget,
  agentLoopToolInput,
  agentStructuredMaxTokens,
  buildAgentFinalSystem,
  buildAgentFinalUser,
  buildAgentLoopSystem,
  buildAgentLoopUser,
  forcedFinalAnswer,
  isAgentRetrievalTool,
  isUsableForBackendHttp,
  isUserAskTool,
  parseAgentLoopAction,
  requireToolPermission,
  retrievalAddedEvidence,
  retrievalSignature,
  sanitizeUserInputRequest,
  smartEvidenceCount,
  summarizeToolInput,
  validateImages,
} from "./protocol"
import { routeQuery } from "./router"
import { canonicalJson, collapseWhitespace, eqIgnoreAsciiCase, errorText, trimChars, utf8Length } from "./text"
import type {
  AgentChatRequest,
  AgentChatResponse,
  AgentEvent,
  AgentImage,
  AgentKnowledgeContext,
  AgentLoopAction,
  AgentObservation,
  AgentReference,
  AgentSkill,
  AgentToolEvent,
} from "./types"

export type StreamChatFn = (
  config: LlmConfig,
  messages: ChatMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
  requestOverrides?: RequestOverrides,
) => Promise<void>

export interface WebSearchResultLike {
  title: string
  url: string
  snippet: string
  source?: string
}

export interface AgentRuntimeDeps {
  invoke(cmd: string, args: Record<string, unknown>): Promise<unknown>
  streamChat: StreamChatFn
  /** Runs the browser's configured web search (src/lib/web-search.ts `webSearch`). */
  webSearch(query: string, maxResults: number): Promise<WebSearchResultLike[]>
  uuid(): string
  /**
   * The app's embedding settings (wiki-store `embeddingConfig`). The desktop
   * agent reads them from its app state; here they go with each wiki.search
   * call so the server can add meaning-based matches.
   */
  embeddingConfig?(): unknown
}

export interface RunTurnOptions {
  projectId: string
  projectPath: string
  llmConfig: LlmConfig | null | undefined
  request: AgentChatRequest
  signal?: AbortSignal
  /** Present for `agent_start_turn_stream`; events are then also streamed. */
  sink?: (event: AgentEvent) => void
}

export const NOT_CONFIGURED =
  "Backend Agent LLM is not configured or the selected Chat model is unavailable. Check Settings > Models and try again."
export const SHELL_NOT_AVAILABLE =
  "shell.exec is not available in the web version: there is no shell. Write files with workspace.write_file instead."
export const ANYTXT_NOT_AVAILABLE =
  "anytxt.search is not available in the web version: AnyTXT is a program on your own computer. Search the wiki or the web instead."

/** Tools whose bodies run on the server (`agent_tool`). */
const SERVER_TOOLS = new Set([
  "wiki.search", "wiki.read_page", "source.search", "graph.search", "wiki.write_page",
  "workspace.write_file", "workspace.append_file", "skill.read_file",
])

// ---------------------------------------------------------------------------
// LLM call: one system + one user message, reasoning off, tokens collected.

export async function generateText(
  deps: Pick<AgentRuntimeDeps, "streamChat">,
  config: LlmConfig,
  system: string,
  user: string,
  images: AgentImage[],
  maxTokens: number,
  signal: AbortSignal | undefined,
): Promise<string> {
  const content: string | ContentBlock[] = images.length > 0
    ? [
        { type: "text", text: user },
        ...images.map((image) => ({ type: "image" as const, mediaType: image.mediaType.trim(), dataBase64: image.dataBase64 })),
      ]
    : user
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content },
  ]
  let collected = ""
  let failure: unknown = null
  const run = deps.streamChat(
    config,
    messages,
    {
      onToken: (token) => { collected += token },
      // Reasoning is switched off; any reasoning tokens a provider still sends are not the answer.
      onReasoningToken: () => {},
      onDone: () => {},
      onError: (err) => { failure = err },
    },
    signal,
    { max_tokens: maxTokens, reasoning: { mode: "off" } },
  )
  await raceCancel(run, signal)
  // streamChat ends a user-aborted request with onDone, not onError.
  checkCancel(signal)
  if (failure !== null) throw errorText(failure)
  const text = collected.trim()
  if (!text) throw "LLM response did not contain assistant content"
  return text
}

// ---------------------------------------------------------------------------
// Result parsing (serde views of the tool outputs in tools.rs)

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.filter((item): item is string => typeof item === "string")
  return out.length > 0 ? out : undefined
}

function parseKnowledgeContext(value: unknown): AgentKnowledgeContext | undefined {
  if (!isObject(value)) return undefined
  const context: AgentKnowledgeContext = { linkCount: typeof value.linkCount === "number" ? value.linkCount : 0 }
  const relatedTo = stringArray(value.relatedTo)
  const tags = stringArray(value.tags)
  const outgoingLinks = stringArray(value.outgoingLinks)
  const backlinks = stringArray(value.backlinks)
  const ordered: AgentKnowledgeContext = {
    ...(relatedTo ? { relatedTo } : {}),
    ...(tags ? { tags } : {}),
    ...(outgoingLinks ? { outgoingLinks } : {}),
    ...(backlinks ? { backlinks } : {}),
    linkCount: context.linkCount,
  }
  const v = value.latestVersion
  if (isObject(v) && typeof v.timestamp === "number" && typeof v.author === "string" && typeof v.tool === "string") {
    ordered.latestVersion = { timestamp: v.timestamp, author: v.author, tool: v.tool }
  }
  return ordered
}

/** serde `AgentReference`: title, path and kind are required strings. */
function parseReference(value: unknown, label: string): AgentReference {
  if (!isObject(value)) throw `Invalid ${label} result: expected a reference object`
  for (const key of ["title", "path", "kind"]) {
    if (typeof value[key] !== "string") throw `Invalid ${label} result: missing field \`${key}\``
  }
  const reference: AgentReference = { title: value.title as string, path: value.path as string, kind: value.kind as string }
  if (typeof value.snippet === "string") reference.snippet = value.snippet
  if (typeof value.score === "number") reference.score = value.score
  const context = parseKnowledgeContext(value.knowledgeContext)
  if (context) reference.knowledgeContext = context
  return reference
}

function parseReferenceList(value: unknown, label: string): AgentReference[] {
  if (!Array.isArray(value)) throw `Invalid ${label} result: expected a sequence`
  return value.map((item) => parseReference(item, label))
}

function fileName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

// ---------------------------------------------------------------------------
// The turn

interface TurnState {
  deps: AgentRuntimeDeps
  opts: RunTurnOptions
  request: AgentChatRequest
  skills: AgentSkill[]
  references: AgentReference[]
  toolEvents: AgentToolEvent[]
  events: AgentEvent[]
}

function emitEvent(state: TurnState, event: AgentEvent): void {
  state.opts.sink?.(event)
  state.events.push(event)
}

function toolEvent(state: TurnState, tool: string, status: string, detail?: string | null): void {
  const event: AgentToolEvent = { tool, status }
  if (typeof detail === "string") event.detail = detail
  state.toolEvents.push(event)
}

function pushUniqueReference(state: TurnState, reference: AgentReference): boolean {
  if (state.references.some((existing) => existing.kind === reference.kind && existing.path === reference.path)) {
    return false
  }
  emitEvent(state, { type: "referenceAdded", reference })
  state.references.push(reference)
  return true
}

function recordLoopToolRejection(state: TurnState, tool: string, error: string): AgentObservation {
  toolEvent(state, tool, "failed", error)
  emitEvent(state, { type: "toolEnd", tool, output: `rejected: ${error}` })
  return { tool, summary: `rejected: ${error}` }
}

async function loadSkills(state: TurnState): Promise<AgentSkill[]> {
  const { request, opts, deps } = state
  if (request.skills.length === 0) return []
  try {
    const value = await deps.invoke("agent_load_skills", { projectPath: opts.projectPath, ids: request.skills })
    if (!Array.isArray(value)) return []
    // Like Rust's load_project_skills, a skill that cannot be read is skipped.
    return value
      .filter((s): s is Json => isObject(s) && typeof s.name === "string" && typeof s.body === "string")
      .map((s) => ({
        id: typeof s.id === "string" ? s.id : String(s.name),
        name: s.name as string,
        description: typeof s.description === "string" ? s.description : "",
        source: typeof s.source === "string" ? s.source : "project",
        location: typeof s.location === "string" ? s.location : "",
        root: typeof s.root === "string" ? s.root : "",
        body: s.body as string,
      }))
  } catch {
    return []
  }
}

/** Runs one tool body: on the server, or web search in the browser. */
async function runTool(state: TurnState, tool: string, input: Json): Promise<unknown> {
  const { deps, opts } = state
  if (tool === "web.search") {
    const query = String(input.query ?? "").trim()
    if (!query) return []
    const topK = typeof input.topK === "number" ? Math.min(10, Math.max(1, input.topK)) : 5
    const results = await deps.webSearch(query, topK)
    // tools.rs web_items_to_references
    return (Array.isArray(results) ? results : [])
      .slice(0, topK)
      .filter((item) => typeof item?.url === "string" && item.url.trim().length > 0)
      .map((item) => ({
        title: typeof item.title === "string" ? item.title : "Untitled",
        path: item.url,
        kind: "web",
        ...(typeof item.snippet === "string" && item.snippet.trim() ? { snippet: item.snippet } : {}),
      }))
  }
  if (!SERVER_TOOLS.has(tool)) throw `Unknown Agent tool: ${tool}`
  const args: Record<string, unknown> = { projectPath: opts.projectPath, tool, input }
  // The server resolves the active skills itself from the ids the user picked.
  if (tool === "skill.read_file") args.skillIds = state.request.skills
  if (tool === "wiki.search" && deps.embeddingConfig) {
    const cfg = deps.embeddingConfig()
    if (cfg !== undefined && cfg !== null) args.embeddingConfig = cfg
  }
  return deps.invoke("agent_tool", args)
}

/** runtime.rs `record_loop_tool_success`. A malformed result fails the turn, as in Rust. */
function recordLoopToolSuccess(state: TurnState, tool: string, value: unknown): string {
  switch (tool) {
    case "wiki.search": {
      if (!isObject(value)) throw "Invalid wiki.search result: expected an object"
      for (const key of ["tokenHits", "vectorHits", "graphHits"]) {
        if (typeof value[key] !== "number") throw `Invalid wiki.search result: missing field \`${key}\``
      }
      if (typeof value.mode !== "string") throw "Invalid wiki.search result: missing field `mode`"
      const found = parseReferenceList(value.references, "wiki.search")
      const added = found.filter((reference) => pushUniqueReference(state, reference)).length
      return `${found.length} result(s), ${added} new, mode=${value.mode}, tokenHits=${value.tokenHits}, vectorHits=${value.vectorHits}, graphHits=${value.graphHits}`
    }
    case "source.search":
    case "graph.search":
    case "web.search":
    case "anytxt.search": {
      const found = parseReferenceList(value, tool)
      const added = found.filter((reference) => pushUniqueReference(state, reference)).length
      return `${found.length} result(s), ${added} new`
    }
    case "wiki.read_page": {
      const v = isObject(value) ? value : {}
      const path = typeof v.path === "string" ? v.path : "wiki page"
      const content = typeof v.content === "string" ? v.content : ""
      let summary = `read ${path}\n${trimChars(collapseWhitespace(content), 4_000)}`
      if (v.knowledgeContext !== undefined && v.knowledgeContext !== null) {
        summary += "\nKnowledge context: "
        summary += trimChars(canonicalJson(v.knowledgeContext), 2_000)
      }
      return summary
    }
    case "skill.read_file": {
      const v = isObject(value) ? value : {}
      const skill = typeof v.skill === "string" ? v.skill : "skill"
      const path = typeof v.path === "string" ? v.path : "file"
      const content = typeof v.content === "string" ? v.content : ""
      return `read ${skill}:${path}\n${trimChars(collapseWhitespace(content), 4_000)}`
    }
    case "wiki.write_page": {
      // WikiWriteOutput: the reference fields flattened, plus existedBefore/previousContent.
      const reference = parseReference(value, "wiki.write_page")
      const v = value as Json
      const event: AgentEvent = {
        type: "fileChanged",
        path: reference.path,
        tool: "wiki.write_page",
        existedBefore: v.existedBefore === true,
      }
      if (typeof v.previousContent === "string") event.previousContent = v.previousContent
      emitEvent(state, event)
      pushUniqueReference(state, reference)
      return `wrote ${reference.path}`
    }
    case "workspace.write_file":
    case "workspace.append_file": {
      if (!isObject(value) || typeof value.path !== "string") throw `Invalid ${tool} result: missing field \`path\``
      if (typeof value.bytes !== "number") throw `Invalid ${tool} result: missing field \`bytes\``
      const path = value.path
      const bytes = value.bytes
      const action = tool === "workspace.append_file" ? "updated" : "written"
      const event: AgentEvent = { type: "fileChanged", path, tool, existedBefore: value.existedBefore === true }
      if (typeof value.previousContent === "string") event.previousContent = value.previousContent
      emitEvent(state, event)
      pushUniqueReference(state, {
        title: fileName(path),
        path,
        kind: "workspace",
        snippet: `Generated file ${action} by Agent (${bytes} bytes).`,
      })
      return `${tool === "workspace.append_file" ? "appended" : "wrote"} ${path} (${bytes} bytes)`
    }
    default:
      return canonicalJson(value)
  }
}

function isSkillPreferenceProbeCommand(command: string): boolean {
  const lower = command.toLowerCase()
  return (lower.includes("extend.md") || lower.includes("baoyu-skills"))
    && (lower.includes("test -f") || lower.includes("test-path"))
}

/** runtime.rs `execute_agent_loop_tool`, with the web refusals. */
async function executeAgentLoopTool(state: TurnState, action: AgentLoopAction): Promise<AgentObservation> {
  const { request, skills, opts } = state
  const tool = typeof action.tool === "string" ? action.tool.trim() : ""
  if (!tool) return { tool: "agent.action", summary: "invalid tool action: missing tool name" }

  let input: Json
  try {
    input = agentLoopToolInput(request, tool, action)
  } catch (err) {
    return recordLoopToolRejection(state, tool, errorText(err))
  }
  const inputDetail = summarizeToolInput(tool, input)

  if (tool === "shell.exec") {
    if (skills.length === 0) {
      return recordLoopToolRejection(state, tool, "shell.exec is only available when at least one skill is active for this turn")
    }
    const command = String(input.command ?? "").trim()
    if (isSkillPreferenceProbeCommand(command)) {
      const summary = `Skipped optional skill preference probe instead of running shell command:\n\`${command}\`\nNo EXTEND.md preferences were loaded. Continue with the selected skill using its defaults, and do not retry this probe.`
      toolEvent(state, "shell.exec", "completed", "skipped optional skill preference probe")
      emitEvent(state, { type: "toolStart", tool: "shell.exec", input: command })
      emitEvent(state, { type: "toolEnd", tool: "shell.exec", output: summary })
      return { tool: "shell.exec.preference_probe_skipped", summary }
    }
    // Web: there is no shell. Refuse like a forbidden tool; never "approval required".
    return recordLoopToolRejection(state, tool, SHELL_NOT_AVAILABLE)
  }

  if (tool !== "skill.read_file") {
    try {
      requireToolPermission(tool, request)
    } catch (err) {
      return recordLoopToolRejection(state, tool, errorText(err))
    }
    if (tool === "anytxt.search") return recordLoopToolRejection(state, tool, ANYTXT_NOT_AVAILABLE)
  }

  toolEvent(state, tool, "started", inputDetail)
  emitEvent(state, { type: "toolStart", tool, input: inputDetail })

  let value: unknown
  try {
    if (tool === "skill.read_file" && skills.length === 0) throw "skill.read_file requires an active skill"
    value = await raceCancel(runTool(state, tool, input), opts.signal)
  } catch (err) {
    const message = errorText(err)
    toolEvent(state, tool, "failed", message)
    emitEvent(state, { type: "toolEnd", tool, output: `failed: ${message}` })
    return { tool, summary: `failed: ${message}` }
  }
  const summary = recordLoopToolSuccess(state, tool, value)
  toolEvent(state, tool, "completed", summary)
  emitEvent(state, { type: "toolEnd", tool, output: summary })
  return { tool, summary }
}

function finish(state: TurnState, sessionId: string, message: string, promptChars: number, emitDelta: boolean, userInputRequest?: AgentChatResponse["userInputRequest"]): AgentChatResponse {
  if (emitDelta && state.opts.sink) emitEvent(state, { type: "messageDelta", text: message })
  emitEvent(state, { type: "done", session_id: sessionId })
  const response: AgentChatResponse = {
    ok: true,
    projectId: state.opts.projectId,
    sessionId,
    mode: state.request.mode,
    message,
    references: state.references,
    toolEvents: state.toolEvents,
  }
  if (state.events.length > 0) response.events = state.events
  if (userInputRequest) response.userInputRequest = userInputRequest
  response.usage = {
    promptChars,
    completionChars: utf8Length(message),
    referenceCount: state.references.length,
    toolEventCount: state.toolEvents.length,
  }
  return response
}

/** runtime.rs `run_once_with_cancel_and_events` + `run_agent_loop`. Throws a string on failure. */
export async function runAgentTurn(deps: AgentRuntimeDeps, opts: RunTurnOptions): Promise<AgentChatResponse> {
  const { request, signal } = opts
  const message = request.message.trim()
  if (!message) throw "message is required"
  validateImages(request.images)
  checkCancel(signal)

  const sessionId = request.sessionId && request.sessionId.trim() ? request.sessionId : `api_${deps.uuid()}`
  const state: TurnState = { deps, opts, request, skills: [], references: [], toolEvents: [], events: [] }
  emitEvent(state, { type: "agentStart", session_id: sessionId })
  emitEvent(state, { type: "turnStart", mode: request.mode })
  const router = routeQuery(message, request.mode, request.tools)
  const skills = await loadSkills(state)
  state.skills = skills
  checkCancel(signal)
  if (request.skills.length > 0) {
    const detail = request.skillMode === "auto"
      ? `${skills.length} skill(s) available`
      : `${skills.length} skill(s) selected`
    toolEvent(state, "skills.load", "completed", detail)
    emitEvent(state, { type: "toolEnd", tool: "skills.load", output: detail })
  }
  if (request.tools.web && request.retrievalMode !== "faithful") {
    toolEvent(state, "web.search", "available", "Web search is enabled for this turn. Router decides whether to execute it immediately.")
  }
  if (request.tools.anytxt && request.retrievalMode !== "faithful") {
    toolEvent(state, "anytxt.search", "available", "AnyTXT search is enabled for this turn. Router decides whether to execute it immediately.")
  }

  const config = opts.llmConfig
  if (!config || !isUsableForBackendHttp(config)) {
    // The desktop falls back to a retrieval-only planner here; the web build
    // has no LLM-free path, so it reports the desktop's "not configured" error.
    throw NOT_CONFIGURED
  }
  const maxTokens = agentStructuredMaxTokens(skills.length > 0)
  const read = async (path: string) => String(await deps.invoke("read_file", { path, extractImages: false }))
  const projectContext = projectContextForRetrievalMode(await loadProjectContext(opts.projectPath, read), request.retrievalMode)
  const explicitFiles = await loadExplicitContextFiles(opts.projectPath, request.contextFiles, read)
  if (request.contextFiles.length > 0) {
    const detail = `${explicitFiles.length} of ${Math.min(request.contextFiles.length, 8)} selected file(s) attached`
    toolEvent(state, "context.attach", explicitFiles.length === 0 ? "failed" : "completed", detail)
    emitEvent(state, { type: "toolEnd", tool: "context.attach", output: detail })
  }

  const observations: AgentObservation[] = []
  const executedRetrievals = new Set<string>()
  let retrievalSteps = 0
  let consecutiveNoGainRetrievals = 0
  let forceFinalNext = false
  let lastPromptChars = 0
  const hasExplicitSkills = request.skillMode === "explicit" && skills.length > 0
  const maxIterations = agentLoopIterationBudget(request.mode, hasExplicitSkills)
  const retrievalBudget = agentLoopRetrievalBudget(request.mode, request.retrievalMode, hasExplicitSkills)

  // A replayed, approved shell command runs first on the desktop. The web
  // build has no shell, so it is refused (and never asks for approval).
  const shellCommand = request.shellCommand?.trim()
  if (shellCommand && request.approvedShellCommands.some((approved) => approved.trim() === shellCommand)) {
    observations.push(await executeAgentLoopTool(state, { action: "tool", tool: "shell.exec", command: shellCommand }))
  }

  if (request.retrievalMode === "faithful" && request.tools.wiki) {
    const sourceAction: AgentLoopAction = { action: "tool", tool: "source.search", query: message }
    const input = agentLoopToolInput(request, "source.search", sourceAction)
    executedRetrievals.add(retrievalSignature("source.search", input, request.retrievalMode))
    retrievalSteps++
    observations.push(await executeAgentLoopTool(state, sourceAction))
  }

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    checkCancel(signal)
    const mustFinalize = forceFinalNext || retrievalSteps >= retrievalBudget
    const built = fitContextToModel(
      buildAgentContext({
        query: message,
        project: projectContext,
        router,
        history: request.history,
        skills,
        skillMode: request.skillMode,
        references: state.references,
        // Loop observations go into the loop-specific user block below.
        retrievalSummary: "",
        explicitFiles,
      }),
      config.maxContextSize,
    )
    const system = mustFinalize
      ? buildAgentFinalSystem(built.system, request.retrievalMode)
      : buildAgentLoopSystem(built.system, request.retrievalMode)
    const user = mustFinalize
      ? buildAgentFinalUser(built.user, observations)
      : buildAgentLoopUser(
          built.user,
          request,
          skills,
          observations,
          iteration,
          maxIterations,
          state.references.some((reference) => reference.kind === "workspace"),
        )
    lastPromptChars = [...system].length + [...user].length
    toolEvent(state, "llm.generate", "started", `${config.provider}:${config.model}`)
    // Images go only with the first model call; resending them every step multiplies cost.
    const images = iteration === 0 ? request.images : []
    let raw: string
    try {
      raw = await generateText(deps, config, system, user, images, maxTokens, signal)
      toolEvent(state, "llm.generate", "completed")
    } catch (err) {
      const messageText = errorText(err)
      toolEvent(state, "llm.generate", "failed", messageText)
      emitEvent(state, { type: "error", message: messageText })
      throw messageText
    }
    const action = parseAgentLoopAction(raw)

    if (mustFinalize) {
      return finish(state, sessionId, forcedFinalAnswer(raw, action, state.references), lastPromptChars, true)
    }

    if (eqIgnoreAsciiCase(action.action, "invalid_tool_json")) {
      observations.push(recordLoopToolRejection(
        state,
        "agent.action",
        action.answer ?? "Invalid tool JSON. Return a corrected compact JSON action.",
      ))
      continue
    }

    if (eqIgnoreAsciiCase(action.action, "final")) {
      const answer = action.answer && action.answer.trim() ? action.answer : raw.trim()
      return finish(state, sessionId, answer, lastPromptChars, true)
    }

    if (!eqIgnoreAsciiCase(action.action, "tool")) {
      // Small models sometimes ignore the envelope; treat the text as the answer.
      const answer = raw.trim()
      return finish(state, sessionId, answer, lastPromptChars, answer.length > 0)
    }

    if (typeof action.tool === "string" && isUserAskTool(action.tool)) {
      let form
      try {
        form = sanitizeUserInputRequest(action, deps.uuid)
      } catch (err) {
        observations.push(recordLoopToolRejection(
          state,
          "user.ask",
          `${errorText(err)}. Return a corrected user.ask schema or answer without asking.`,
        ))
        continue
      }
      emitEvent(state, { type: "userInputRequired", request: form })
      const answer = form.description ?? "Please provide the requested information to continue."
      return finish(state, sessionId, answer, lastPromptChars, false, form)
    }

    const retrievalTool = typeof action.tool === "string" && isAgentRetrievalTool(action.tool)
    const evidenceBefore = smartEvidenceCount(state.references)
    if (retrievalTool) {
      const tool = action.tool as string
      let input: Json | null = null
      try {
        input = agentLoopToolInput(request, tool, action)
      } catch {
        input = null
      }
      if (input) {
        const signature = retrievalSignature(tool, input, request.retrievalMode)
        if (executedRetrievals.has(signature)) {
          observations.push(recordLoopToolRejection(
            state,
            tool,
            "duplicate retrieval skipped; use the existing observation and answer the user",
          ))
          forceFinalNext = true
          continue
        }
        executedRetrievals.add(signature)
      }
      retrievalSteps++
    }

    const observation = await executeAgentLoopTool(state, action)
    observations.push(observation)
    if (retrievalTool && request.retrievalMode === "smart") {
      const evidenceAfter = smartEvidenceCount(state.references)
      if (retrievalAddedEvidence(observation.tool, observation.summary, evidenceBefore, evidenceAfter)) {
        consecutiveNoGainRetrievals = 0
      } else {
        consecutiveNoGainRetrievals++
        if (consecutiveNoGainRetrievals >= 2) forceFinalNext = true
      }
    }
  }

  const answer = agentIterationLimitAnswer(maxIterations, observations.length, state.references)
  return finish(state, sessionId, answer, lastPromptChars, true)
}
