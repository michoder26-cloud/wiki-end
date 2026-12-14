/**
 * Port of src-tauri/src/agent/session.rs: the backend session store at
 * `<project>/.llm-wiki/agent-sessions/<id>.json` (last 40 messages), read and
 * written through the `read_file` / `write_file` commands. The chat panel
 * always sends its own history, so this store is write-only for it.
 */
import { utf8Length } from "./text"

const MAX_SESSION_MESSAGES = 40

export interface AgentSessionMessage {
  role: string
  content: string
  timestamp: number
}

export interface AgentSession {
  sessionId: string
  projectId: string
  messages: AgentSessionMessage[]
  updatedAt: number
}

export type SessionInvoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>

/** session.rs `sanitize_session_id`. */
export function sanitizeSessionId(sessionId: string): string | null {
  const trimmed = sessionId.trim()
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..") || utf8Length(trimmed) > 128) {
    return null
  }
  return Array.from(trimmed, (ch) => (/^[A-Za-z0-9._-]$/.test(ch) ? ch : "_")).join("")
}

export function sessionFile(projectPath: string, sessionId: string): string | null {
  const id = sanitizeSessionId(sessionId)
  if (!id) return null
  return `${projectPath.replace(/\/+$/, "")}/.llm-wiki/agent-sessions/${id}.json`
}

function parseSession(raw: unknown): AgentSession | null {
  if (typeof raw !== "string") return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  // serde: `messages` and `updatedAt` are required, ids default to "".
  if (!Array.isArray(v.messages) || typeof v.updatedAt !== "number") return null
  const messages: AgentSessionMessage[] = []
  for (const m of v.messages) {
    if (!m || typeof m !== "object") return null
    const msg = m as Record<string, unknown>
    if (typeof msg.role !== "string" || typeof msg.content !== "string" || typeof msg.timestamp !== "number") return null
    messages.push({ role: msg.role, content: msg.content, timestamp: msg.timestamp })
  }
  return {
    sessionId: typeof v.sessionId === "string" ? v.sessionId : "",
    projectId: typeof v.projectId === "string" ? v.projectId : "",
    messages,
    updatedAt: v.updatedAt,
  }
}

export class AgentSessionStore {
  // Writes to one file are serialized so two quick turns cannot lose a message.
  private readonly chains = new Map<string, Promise<void>>()

  constructor(private readonly invoke: SessionInvoke, private readonly now: () => number) {}

  private async load(path: string): Promise<AgentSession | null> {
    try {
      return parseSession(await this.invoke("read_file", { path }))
    } catch {
      return null
    }
  }

  async recentMessages(projectPath: string, sessionId: string, limit: number): Promise<AgentSessionMessage[]> {
    const path = sessionFile(projectPath, sessionId)
    if (!path) return []
    await this.chains.get(path)
    const session = await this.load(path)
    if (!session) return []
    return session.messages.slice(Math.max(0, session.messages.length - limit))
  }

  /** session.rs `append_turn`. Errors are swallowed, as in Rust (`let _ = save_session`). */
  appendTurn(projectPath: string, projectId: string, sessionId: string, user: string, assistant: string): Promise<void> {
    const path = sessionFile(projectPath, sessionId)
    if (!path) return Promise.resolve()
    const previous = this.chains.get(path) ?? Promise.resolve()
    const next = previous.then(async () => {
      const now = this.now()
      const session = (await this.load(path)) ?? { sessionId: "", projectId: "", messages: [], updatedAt: 0 }
      session.sessionId = sessionId
      session.projectId = projectId
      session.messages.push({ role: "user", content: user, timestamp: now })
      session.messages.push({ role: "assistant", content: assistant, timestamp: now })
      if (session.messages.length > MAX_SESSION_MESSAGES) {
        session.messages.splice(0, session.messages.length - MAX_SESSION_MESSAGES)
      }
      session.updatedAt = now
      const contents = JSON.stringify(
        { sessionId: session.sessionId, projectId: session.projectId, messages: session.messages, updatedAt: session.updatedAt },
        null,
        2,
      )
      await this.invoke("write_file", { path, contents })
    }).catch(() => {})
    this.chains.set(path, next)
    void next.then(() => {
      if (this.chains.get(path) === next) this.chains.delete(path)
    })
    return next
  }
}
