/**
 * Browser answers for the chat agent commands (port of the
 * `agent_start_turn`, `agent_start_turn_stream` and `agent_cancel_turn`
 * wrappers in src-tauri/src/lib.rs). `web/shim/core.ts` routes these
 * commands here; `agent_list_skills` stays a server command.
 *
 * Events go out on the shim's local bus as
 * `emit("agent-event", {sessionId, runId, event})`, like the Tauri event.
 */
import type { LlmConfig } from "@/stores/wiki-store"
import { AgentCancellationRegistry } from "./cancel"
import { runAgentTurn, type AgentRuntimeDeps } from "./loop"
import { normalizeChatRequest } from "./protocol"
import { AgentSessionStore } from "./session"
import { errorText } from "./text"
import type { AgentChatRequest, AgentChatResponse, AgentEvent } from "./types"

export type { StreamChatFn } from "./loop"
export type { AgentChatRequest, AgentChatResponse, AgentEvent } from "./types"

export interface AgentProject {
  id: string
  path: string
}

export interface AgentCommandDeps extends AgentRuntimeDeps {
  emit(event: string, payload: unknown): unknown
  /** Maps the `projectId` the UI sends (an id, a path or "current") to the project. Throws a string if unknown. */
  resolveProject(projectId: string): AgentProject
  now(): number
}

type Args = Record<string, unknown>

function nonEmpty(value: string | null): boolean {
  return typeof value === "string" && value.trim().length > 0
}

export function createAgentCommands(deps: AgentCommandDeps) {
  const registry = new AgentCancellationRegistry()
  const sessions = new AgentSessionStore((cmd, args) => deps.invoke(cmd, args), () => deps.now())
  const running = new Set<Promise<void>>()

  /** Shared preparation of both start commands (lib.rs). Throws a string. */
  async function prepare(args: Args) {
    const project = deps.resolveProject(String(args.projectId ?? "current"))
    const request: AgentChatRequest = normalizeChatRequest(args.request)
    if (!nonEmpty(request.sessionId)) request.sessionId = `ui_${deps.uuid()}`
    const sessionId = request.sessionId as string
    if (!nonEmpty(request.runId)) request.runId = `run_${deps.uuid()}`
    const runId = request.runId as string
    if (request.history.length === 0 && !request.historyExplicit) {
      request.history = (await sessions.recentMessages(project.path, sessionId, 12))
        .map((message) => ({ role: message.role, content: message.content }))
    }
    const llmConfig = (args.llmConfig ?? null) as LlmConfig | null
    return { project, request, sessionId, runId, llmConfig }
  }

  async function agent_start_turn(args: Args): Promise<AgentChatResponse> {
    let prepared
    try {
      prepared = await prepare(args)
    } catch (err) {
      throw errorText(err)
    }
    const { project, request, sessionId, runId, llmConfig } = prepared
    const controller = registry.start(project.id, sessionId, runId)
    let response: AgentChatResponse
    try {
      response = await runAgentTurn(deps, {
        projectId: project.id,
        projectPath: project.path,
        llmConfig,
        request,
        signal: controller.signal,
      })
    } catch (err) {
      throw errorText(err)
    } finally {
      registry.finish(project.id, sessionId, runId, controller)
    }
    if (request.persistSession) {
      await sessions.appendTurn(project.path, project.id, response.sessionId, request.message, response.message)
    }
    return response
  }

  async function agent_start_turn_stream(args: Args): Promise<string> {
    let prepared
    try {
      prepared = await prepare(args)
    } catch (err) {
      throw errorText(err)
    }
    const { project, request, sessionId, runId, llmConfig } = prepared
    const controller = registry.start(project.id, sessionId, runId)
    const send = (event: AgentEvent | { type: "error"; message: string }) => {
      try {
        deps.emit("agent-event", { sessionId, runId, event })
      } catch {
        // A failing listener must not stop the turn.
      }
    }
    const task = (async () => {
      try {
        const response = await runAgentTurn(deps, {
          projectId: project.id,
          projectPath: project.path,
          llmConfig,
          request,
          signal: controller.signal,
          sink: send,
        })
        registry.finish(project.id, sessionId, runId, controller)
        if (request.persistSession) {
          await sessions.appendTurn(project.path, project.id, response.sessionId, request.message, response.message)
        }
      } catch (err) {
        registry.finish(project.id, sessionId, runId, controller)
        // lib.rs sends one more error event after a failed turn.
        send({ type: "error", message: errorText(err) })
      }
    })()
    running.add(task)
    void task.finally(() => running.delete(task))
    return sessionId
  }

  function agent_cancel_turn(args: Args): boolean {
    let project: AgentProject
    try {
      project = deps.resolveProject(String(args.projectId ?? "current"))
    } catch (err) {
      throw errorText(err)
    }
    const runId = typeof args.runId === "string" ? args.runId : null
    return registry.cancel(project.id, String(args.sessionId ?? ""), runId)
  }

  /** Resolves when every streamed turn started so far has finished (for tests). */
  async function settled(): Promise<void> {
    while (running.size > 0) await Promise.allSettled([...running])
  }

  return { agent_start_turn, agent_start_turn_stream, agent_cancel_turn, settled }
}

// ---------------------------------------------------------------------------
// The browser's real dependencies

type ProjectLike = { id: string; path: string } | null

/** lib.rs `resolve_agent_project`, against the project open in this tab. */
export function resolveOpenProject(project: ProjectLike, projectId: string): AgentProject {
  let decoded = projectId
  try {
    decoded = decodeURIComponent(projectId)
  } catch {
    // keep the raw id
  }
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "")
  if (project && (decoded.toLowerCase() === "current" || project.id === decoded || norm(project.path) === norm(decoded))) {
    return { id: project.id, path: project.path }
  }
  throw `Unknown project: ${decoded}`
}

function randomId(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c && typeof c.randomUUID === "function") return c.randomUUID()
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
}

let defaultCommands: Promise<ReturnType<typeof createAgentCommands>> | null = null

async function browserCommands() {
  const [core, event, llm, search, store] = await Promise.all([
    import("../core"),
    import("../event"),
    import("@/lib/llm-client"),
    import("@/lib/web-search"),
    import("@/stores/wiki-store"),
  ])
  return createAgentCommands({
    invoke: (cmd, args) => core.invoke(cmd, args),
    emit: (name, payload) => event.emit(name, payload),
    streamChat: llm.streamChat,
    webSearch: (query, maxResults) => search.webSearch(query, store.useWikiStore.getState().searchApiConfig, maxResults),
    resolveProject: (projectId) => resolveOpenProject(store.useWikiStore.getState().project, projectId),
    embeddingConfig: () => store.useWikiStore.getState().embeddingConfig,
    uuid: randomId,
    now: () => Date.now(),
  })
}

function commands() {
  if (!defaultCommands) defaultCommands = browserCommands()
  return defaultCommands
}

/** Handlers for `web/shim/core.ts` CLIENT_COMMANDS. They reject with bare strings. */
export const AGENT_COMMANDS: Record<string, (args: Args) => Promise<unknown>> = {
  agent_start_turn_stream: async (args) => (await commands()).agent_start_turn_stream(args),
  agent_start_turn: async (args) => (await commands()).agent_start_turn(args),
  agent_cancel_turn: async (args) => (await commands()).agent_cancel_turn(args),
}
