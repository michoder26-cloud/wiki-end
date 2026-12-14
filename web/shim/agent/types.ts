/**
 * Wire types of the chat agent (src-tauri/src/agent/types.rs, events.rs).
 * Field names are what serde puts on the wire.
 */

export type AgentMode = "fast" | "standard" | "deep" | "local_first"
export type AgentRetrievalMode = "standard" | "smart" | "faithful"
export type AgentSkillMode = "auto" | "explicit"

export interface AgentToolOptions {
  wiki: boolean
  web: boolean
  anytxt: boolean
}

export interface AgentConversationMessage {
  role: string
  content: string
}

export interface AgentImage {
  mediaType: string
  dataBase64: string
}

/** `AgentChatRequest` after serde defaults were applied. */
export interface AgentChatRequest {
  message: string
  sessionId: string | null
  runId: string | null
  mode: AgentMode
  retrievalMode: AgentRetrievalMode
  tools: AgentToolOptions
  topK: number | null
  includeContent: boolean | null
  history: AgentConversationMessage[]
  historyExplicit: boolean
  skills: string[]
  contextFiles: string[]
  skillMode: AgentSkillMode
  approvedShellCommands: string[]
  shellCommand: string | null
  images: AgentImage[]
  stream: boolean | null
  allowEmptyRetrieval: boolean
  persistSession: boolean
}

export interface AgentVersionSummary {
  timestamp: number
  author: string
  tool: string
}

export interface AgentKnowledgeContext {
  relatedTo?: string[]
  tags?: string[]
  outgoingLinks?: string[]
  backlinks?: string[]
  linkCount: number
  latestVersion?: AgentVersionSummary
}

export interface AgentReference {
  title: string
  path: string
  kind: string
  snippet?: string
  score?: number
  knowledgeContext?: AgentKnowledgeContext
}

export interface AgentToolEvent {
  tool: string
  status: string
  detail?: string
}

export interface AgentUserInputOption {
  label: string
  value: string
  description?: string
  recommended?: boolean
}

export interface AgentUserInputField {
  id: string
  type: string
  label: string
  description?: string
  placeholder?: string
  options?: AgentUserInputOption[]
  defaultValue?: unknown
}

export interface AgentUserInputRequest {
  requestId: string
  title: string
  description?: string
  fields: AgentUserInputField[]
}

export type AgentEvent =
  | { type: "agentStart"; session_id: string }
  | { type: "turnStart"; mode: string }
  | { type: "toolStart"; tool: string; input: string | null }
  | { type: "toolEnd"; tool: string; output: string | null }
  | { type: "referenceAdded"; reference: AgentReference }
  | { type: "fileChanged"; path: string; tool: string; existedBefore: boolean; previousContent?: string }
  | { type: "messageDelta"; text: string }
  | { type: "error"; message: string }
  | { type: "userInputRequired"; request: AgentUserInputRequest }
  | { type: "done"; session_id: string }

export interface AgentUsage {
  promptChars: number
  completionChars: number
  referenceCount: number
  toolEventCount: number
}

export interface AgentChatResponse {
  ok: boolean
  projectId: string
  sessionId: string
  mode: AgentMode
  message: string
  references: AgentReference[]
  toolEvents: AgentToolEvent[]
  events?: AgentEvent[]
  userInputRequest?: AgentUserInputRequest
  usage?: AgentUsage
}

/**
 * A skill as `agent_load_skills` returns it (web/design/AGENT-CONTRACT.md).
 * `root` is Rust's `base_dir`, `body` is Rust's `instructions`.
 */
export interface AgentSkill {
  id: string
  name: string
  description: string
  source: string
  location: string
  root: string
  body: string
}

/** runtime.rs `AgentLoopAction` (camelCase on the wire). */
export interface AgentLoopAction {
  action: string
  tool?: string | null
  answer?: string | null
  title?: string | null
  description?: string | null
  query?: string | null
  skill?: string | null
  command?: string | null
  timeoutSeconds?: number | null
  path?: string | null
  content?: string | null
  allowOverwrite?: boolean | null
  includeContent?: boolean | null
  topK?: number | null
  fields?: unknown
  questions?: unknown
}

export interface AgentObservation {
  tool: string
  summary: string
}

/** The browser `LlmConfig` fields the agent reads (src/stores/wiki-store.ts). */
export interface AgentLlmConfigLike {
  provider: string
  model?: string
  apiKey?: string
  ollamaUrl?: string
  customEndpoint?: string
  maxContextSize?: number
}
