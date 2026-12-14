/**
 * Verbatim check: every string literal (split at format! placeholders) in the
 * Rust prompt builders must appear in the text the browser port produces.
 * Reads src-tauri/src/agent/{runtime,context}.rs, so a slip in the copied
 * prompt text, or an upstream prompt change, fails here.
 */
import { readFileSync } from "fs"
import path from "path"
import { describe, expect, it } from "vitest"
import { buildAgentContext } from "./context"
import {
  agentIterationLimitAnswer,
  buildAgentFinalSystem,
  buildAgentFinalUser,
  buildAgentLoopSystem,
  buildAgentLoopUser,
  forcedFinalAnswer,
  normalizeChatRequest,
  parseAgentLoopAction,
  requireToolPermission,
  sanitizeUserInputRequest,
} from "./protocol"
import { routeQuery } from "./router"
import type { AgentRetrievalMode, AgentSkill } from "./types"

const ROOT = path.resolve(__dirname, "../../..")
const runtimeRs = readFileSync(path.join(ROOT, "src-tauri/src/agent/runtime.rs"), "utf8").replace(/\r\n/g, "\n")
const contextRs = readFileSync(path.join(ROOT, "src-tauri/src/agent/context.rs"), "utf8").replace(/\r\n/g, "\n")

/** Body of a top-level `fn name(` up to the next top-level item. */
function rustFn(src: string, name: string): string {
  const start = src.indexOf(`\nfn ${name}(`) >= 0 ? src.indexOf(`\nfn ${name}(`) : src.indexOf(`\npub fn ${name}(`)
  if (start < 0) throw new Error(`fn ${name} not found`)
  const end = src.indexOf("\n}\n", start)
  return src.slice(start, end)
}

/** Rust "..." literals with escapes and line continuations resolved. */
function rustLiterals(body: string): string[] {
  const out: string[] = []
  // Char literals such as '"' or '\'' would confuse the string scan.
  const code = body.replace(/'(?:\\.|[^'\\\n])'/g, "''").replace(/^\s*\/\/.*$/gm, "")
  const re = /"((?:[^"\\]|\\[\s\S])*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code))) {
    out.push(
      m[1]
        .replace(/\\\r?\n[ \t\r\n]*/g, "")
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, "\"")
        .replace(/\\\\/g, "\\"),
    )
  }
  return out
}

/** Pieces of a literal between format! placeholders, with {{ }} unescaped. */
function fragments(literal: string): string[] {
  return literal
    .split(/\{[a-z_0-9]*(?::\?)?\}/)
    .map((part) => part.replace(/\{\{/g, "{").replace(/\}\}/g, "}"))
    // Prompt prose only: identifiers, keys and match arms are not prompt text.
    .filter((part) => part.trim().length >= 20 && /\s/.test(part.trim()))
}

function skill(id: string): AgentSkill {
  return { id, name: id, description: "d", source: "project", location: "l", root: "r", body: "b" }
}

function corpus(): string {
  const parts: string[] = []
  const modes: AgentRetrievalMode[] = ["standard", "smart", "faithful"]
  for (const mode of modes) {
    parts.push(buildAgentLoopSystem("B", mode), buildAgentFinalSystem("B", mode))
    const request = { ...normalizeChatRequest({ message: "q" }), retrievalMode: mode, tools: { wiki: true, web: true, anytxt: true } }
    parts.push(buildAgentLoopUser("U", request, [skill("s")], [], 0, 8, false))
    parts.push(buildAgentLoopUser("U", request, [], [{ tool: "t", summary: "s" }], 7, 8, true))
  }
  parts.push(buildAgentFinalUser("U", [{ tool: "t", summary: "s" }]))
  parts.push(String(parseAgentLoopAction("plain").answer), String(parseAgentLoopAction('{"tool":"x"').answer))
  parts.push(forcedFinalAnswer("{\"action\":\"tool\"}", { action: "tool" }, []))
  parts.push(forcedFinalAnswer("{\"action\":\"tool\"}", { action: "tool" }, [{ title: "t", path: "p", kind: "wiki", snippet: "s" }]))
  parts.push(agentIterationLimitAnswer(4, 1, []))
  parts.push(agentIterationLimitAnswer(4, 1, [{ title: "a", path: "agent-workspace/a", kind: "workspace" }]))
  const req = normalizeChatRequest({ message: "q", tools: { wiki: false, web: false, anytxt: false } })
  for (const tool of ["wiki.search", "wiki.read_page", "graph.search", "source.search", "wiki.write_page", "web.search", "anytxt.search", "deep_research.run", "zzz"]) {
    try {
      requireToolPermission(tool, req)
    } catch (err) {
      parts.push(String(err))
    }
    try {
      requireToolPermission(tool, { ...req, retrievalMode: "faithful" })
    } catch (err) {
      parts.push(String(err))
    }
  }
  for (const bad of [{}, { fields: {} }, { fields: [] }]) {
    try {
      sanitizeUserInputRequest({ action: "tool", ...bad }, () => "id")
    } catch (err) {
      parts.push(String(err))
    }
  }
  const ok = sanitizeUserInputRequest({ action: "tool", fields: [{ type: "text" }] }, () => "id")
  parts.push(ok.title, String(ok.description))
  for (const skillMode of ["auto", "explicit"] as const) {
    const built = buildAgentContext({
      query: "q",
      project: { overview: "o", schema: "s", agentWorkspace: "w" },
      router: routeQuery("q", "standard", { wiki: true, web: true, anytxt: true }),
      history: [{ role: "user", content: "h" }],
      skills: Array.from({ length: 60 }, (_, i) => skill(`s${i}`)),
      skillMode,
      references: [{ title: "t", path: "p", kind: "wiki", snippet: "s", knowledgeContext: { relatedTo: ["a"], tags: ["t"], outgoingLinks: ["o"], backlinks: ["b"], linkCount: 1, latestVersion: { timestamp: 1, author: "a", tool: "t" } } }],
      retrievalSummary: "",
      explicitFiles: [{ path: "f", content: "c" }],
    })
    parts.push(built.system, built.user)
  }
  parts.push(buildAgentContext({
    query: "q", project: { overview: null, schema: null, agentWorkspace: "w" }, router: routeQuery("q", "standard", { wiki: true, web: false, anytxt: false }),
    history: [], skills: [], skillMode: "explicit", references: [], retrievalSummary: "", explicitFiles: [],
  }).user)
  return parts.join("\n<<>>\n")
}

describe("prompt text parity with the Rust source", () => {
  const text = corpus()
  const cases: Array<[string, string]> = [
    ["runtime.rs", "build_agent_loop_system"],
    ["runtime.rs", "build_agent_final_system"],
    ["runtime.rs", "build_agent_final_user"],
    ["runtime.rs", "build_agent_loop_user"],
    ["runtime.rs", "parse_agent_loop_action"],
    ["runtime.rs", "forced_final_answer"],
    ["runtime.rs", "agent_iteration_limit_answer"],
    ["runtime.rs", "require_tool_permission"],
    ["runtime.rs", "sanitize_user_input_request"],
    ["context.rs", "build_system_context"],
    ["context.rs", "render_available_skills"],
    ["context.rs", "render_explicit_skill"],
    ["context.rs", "build_user_context"],
  ]
  for (const [file, fn] of cases) {
    it(`${file} ${fn}: every literal appears verbatim`, () => {
      const body = rustFn(file === "runtime.rs" ? runtimeRs : contextRs, fn)
      const pieces = rustLiterals(body).flatMap(fragments)
      expect(pieces.length).toBeGreaterThan(0)
      const missing = pieces.filter((piece) => !text.includes(piece))
      expect(missing).toEqual([])
    })
  }
})
