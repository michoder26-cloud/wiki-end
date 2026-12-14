/**
 * Unit tests for the browser port of the pure parts of
 * src-tauri/src/agent/runtime.rs (parser, sanitiser, budgets, signatures,
 * prompts, permissions, trims). Expected values are taken from the Rust code.
 */
import { describe, expect, it } from "vitest"
import {
  agentIterationLimitAnswer,
  agentLoopIterationBudget,
  agentLoopRetrievalBudget,
  agentLoopToolInput,
  buildAgentFinalSystem,
  buildAgentFinalUser,
  buildAgentLoopSystem,
  buildAgentLoopUser,
  forcedFinalAnswer,
  isAgentRetrievalTool,
  isUsableForBackendHttp,
  normalizeChatRequest,
  parseAgentLoopAction,
  renderObservations,
  requireToolPermission,
  retrievalAddedEvidence,
  retrievalSignature,
  sanitizeUserInputRequest,
  smartEvidenceCount,
  summarizeToolInput,
  validateImages,
} from "./protocol"
import { canonicalJson, collapseWhitespace, trimChars } from "./text"
import type { AgentChatRequest, AgentReference } from "./types"

function req(overrides: Partial<AgentChatRequest> = {}): AgentChatRequest {
  return { ...normalizeChatRequest({ message: "q" }), ...overrides }
}

describe("text helpers (context.rs trim_chars / collapse_whitespace)", () => {
  it("trim_chars keeps short text and cuts long text to max-3 chars plus '...'", () => {
    expect(trimChars("abc", 3)).toBe("abc")
    expect(trimChars("abcdef", 5)).toBe("ab...")
  })
  it("trim_chars counts code points, not UTF-16 units", () => {
    expect(trimChars("😀😀😀", 3)).toBe("😀😀😀")
    expect(trimChars("😀😀😀😀", 4)).toBe("😀😀😀😀")
    expect(trimChars("😀😀😀😀😀", 4)).toBe("😀...")
  })
  it("collapse_whitespace joins words with single spaces", () => {
    expect(collapseWhitespace("  a \n\t b  c ")).toBe("a b c")
    expect(collapseWhitespace("   ")).toBe("")
  })
  it("canonicalJson sorts object keys like serde_json without preserve_order", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: "x" } })).toBe(
      '{"a":{"c":"x","d":[1,{"y":2,"z":1}]},"b":1}',
    )
  })
})

describe("normalizeChatRequest (types.rs serde defaults)", () => {
  it("applies the serde defaults", () => {
    const r = normalizeChatRequest({ message: "hello" })
    expect(r.mode).toBe("standard")
    expect(r.retrievalMode).toBe("standard")
    expect(r.tools).toEqual({ wiki: true, web: false, anytxt: false })
    expect(r.skillMode).toBe("explicit")
    expect(r.persistSession).toBe(true)
    expect(r.allowEmptyRetrieval).toBe(false)
    expect(r.historyExplicit).toBe(false)
    expect(r.history).toEqual([])
    expect(r.images).toEqual([])
  })
  it("tools.wiki defaults to true even when tools is partly given", () => {
    expect(normalizeChatRequest({ message: "x", tools: { web: true } }).tools).toEqual({ wiki: true, web: true, anytxt: false })
  })
  it("rejects unknown enum values and a missing message with a string", () => {
    expect(() => normalizeChatRequest({ message: "x", mode: "turbo" })).toThrow(/mode/)
    expect(() => normalizeChatRequest({})).toThrow(/message/)
  })
})

describe("budgets (runtime.rs agent_loop_iteration_budget / agent_loop_retrieval_budget)", () => {
  it("iteration budget per mode, with and without explicit skills", () => {
    expect([agentLoopIterationBudget("fast", false), agentLoopIterationBudget("standard", false), agentLoopIterationBudget("local_first", false), agentLoopIterationBudget("deep", false)]).toEqual([4, 8, 8, 12])
    expect([agentLoopIterationBudget("fast", true), agentLoopIterationBudget("standard", true), agentLoopIterationBudget("local_first", true), agentLoopIterationBudget("deep", true)]).toEqual([8, 16, 16, 20])
  })
  it("retrieval budget table", () => {
    const row = (rm: "standard" | "smart" | "faithful", skills: boolean) =>
      (["fast", "standard", "local_first", "deep"] as const).map((m) => agentLoopRetrievalBudget(m, rm, skills))
    expect(row("standard", false)).toEqual([2, 4, 4, 8])
    expect(row("standard", true)).toEqual([6, 8, 8, 12])
    expect(row("smart", false)).toEqual([3, 4, 4, 6])
    expect(row("smart", true)).toEqual([3, 4, 4, 6])
    expect(row("faithful", false)).toEqual([2, 3, 3, 5])
    expect(row("faithful", true)).toEqual([2, 3, 3, 5])
  })
  it("retrieval tools", () => {
    for (const t of ["wiki.search", "wiki.read_page", "source.search", "graph.search", "web.search", "anytxt.search"]) expect(isAgentRetrievalTool(t)).toBe(true)
    for (const t of ["wiki.write_page", "skill.read_file", "workspace.write_file", "shell.exec", "user.ask"]) expect(isAgentRetrievalTool(t)).toBe(false)
  })
})

describe("retrieval signatures", () => {
  const input = { query: "Hello,  World!", topK: 5, includeContent: false }
  it("standard mode uses the exact canonical input", () => {
    expect(retrievalSignature("wiki.search", input, "standard")).toBe('wiki.search:{"includeContent":false,"query":"Hello,  World!","topK":5}')
  })
  it("smart and faithful lowercase and collapse ASCII punctuation and whitespace", () => {
    expect(retrievalSignature("wiki.search", input, "smart")).toBe('wiki.search:{"includeContent":false,"query":"hello world","topK":5}')
    expect(retrievalSignature("wiki.search", { ...input, query: "hello world" }, "faithful")).toBe(retrievalSignature("wiki.search", input, "faithful"))
  })
  it("smart evidence counts unique kind:path pairs and read_page content counts as gain", () => {
    const refs: AgentReference[] = [
      { title: "a", path: "wiki/a.md", kind: "wiki" },
      { title: "a2", path: "wiki/a.md", kind: "graph" },
    ]
    expect(smartEvidenceCount(refs)).toBe(2)
    expect(retrievalAddedEvidence("wiki.search", "x", 1, 2)).toBe(true)
    expect(retrievalAddedEvidence("wiki.search", "x", 2, 2)).toBe(false)
    expect(retrievalAddedEvidence("wiki.read_page", "read wiki/a.md\nbody", 2, 2)).toBe(true)
    expect(retrievalAddedEvidence("wiki.read_page", "read wiki/a.md\n  ", 2, 2)).toBe(false)
  })
})

describe("parseAgentLoopAction (runtime.rs parse_agent_loop_action + normalize)", () => {
  it("parses a compact JSON tool action", () => {
    const a = parseAgentLoopAction('{"action":"tool","tool":"wiki.search","query":"x","topK":3}')
    expect(a).toMatchObject({ action: "tool", tool: "wiki.search", query: "x", topK: 3 })
  })
  it("extracts the outermost {...} from surrounding prose", () => {
    expect(parseAgentLoopAction('Sure!\n```json\n{"action":"final","answer":"hi"}\n```')).toMatchObject({ action: "final", answer: "hi" })
  })
  it("a bare tool name in action becomes a tool action", () => {
    expect(parseAgentLoopAction('{"action":"graph.search","query":"x"}')).toMatchObject({ action: "tool", tool: "graph.search" })
  })
  it("a known tool forces action=tool and an empty action defaults to final", () => {
    expect(parseAgentLoopAction('{"action":"final","tool":"wiki.search","query":"x"}').action).toBe("tool")
    expect(parseAgentLoopAction('{"answer":"done"}')).toMatchObject({ action: "final", answer: "done" })
    expect(parseAgentLoopAction('{"tool":"something.else"}').action).toBe("tool")
  })
  it("ask aliases become user.ask", () => {
    for (const alias of ["askUserQuestion", "AskUserQuestion", "ask_user_question", "user_input.ask"]) {
      expect(parseAgentLoopAction(`{"action":"tool","tool":"${alias}","fields":[]}`).tool).toBe("user.ask")
    }
  })
  it("truncated tool JSON is invalid_tool_json with the chunking hint", () => {
    const a = parseAgentLoopAction('{"action":"tool","tool":"workspace.write_file","content":"<html')
    expect(a.action).toBe("invalid_tool_json")
    expect(a.answer).toContain("Invalid or truncated Agent tool JSON.")
  })
  it("plain text is invalid_tool_json with the compact-JSON hint", () => {
    const a = parseAgentLoopAction("I will search the wiki now.")
    expect(a.action).toBe("invalid_tool_json")
    expect(a.answer).toContain("Agent loop responses must be compact JSON.")
  })
  it("a field with the wrong type fails like serde (topK as string)", () => {
    expect(parseAgentLoopAction('{"action":"tool","tool":"wiki.search","query":"x","topK":"3"}').action).toBe("invalid_tool_json")
    expect(parseAgentLoopAction('{"action":null}').action).toBe("invalid_tool_json")
  })
})

describe("sanitizeUserInputRequest (runtime.rs user.ask sanitiser)", () => {
  const ask = (rest: Record<string, unknown>) => parseAgentLoopAction(JSON.stringify({ action: "tool", tool: "user.ask", ...rest }))
  it("requires fields or questions, an array, and at least one valid field", () => {
    expect(() => sanitizeUserInputRequest(ask({}), () => "id")).toThrow("user.ask requires fields or questions")
    expect(() => sanitizeUserInputRequest(ask({ fields: {} }), () => "id")).toThrow("user.ask fields must be an array")
    expect(() => sanitizeUserInputRequest(ask({ fields: [{ type: "single", label: "x" }] }), () => "id")).toThrow("user.ask requires at least one valid field")
  })
  it("cleans text, drops invalid types and option-less choice fields, dedupes ids and values", () => {
    const r = sanitizeUserInputRequest(ask({
      title: "<b>Pick</b>\u0007",
      fields: [
        { id: "c", type: "radio", label: "Colour", options: [{ label: "Red" }, { label: "Red" }, { title: "Blue", value: "b", recommended: true }], defaultValue: "b" },
        { id: "c", type: "longText", question: "Why?" },
        { type: "slider", label: "dropped" },
        { type: "multi", label: "no options" },
        "not an object",
        { id: "ok", type: "confirm", label: "Sure?", default: "yes" },
      ],
    }), () => "req-1")
    expect(r.requestId).toBe("req-1")
    expect(r.title).toBe("bPick/b")
    expect(r.description).toBe("Please provide the requested information so the Agent can continue.")
    expect(r.fields.map((f) => [f.id, f.type, f.label])).toEqual([
      ["c", "single", "Colour"],
      ["c_2", "textarea", "Why?"],
      ["ok", "confirm", "Sure?"],
    ])
    expect(r.fields[0].options).toEqual([
      { label: "Red", value: "Red" },
      { label: "Red", value: "Red_2" },
      { label: "Blue", value: "b", recommended: true },
    ])
    expect(r.fields[0].defaultValue).toBe("b")
    expect("defaultValue" in r.fields[2]).toBe(false)
    expect("options" in r.fields[1]).toBe(false)
  })
  it("caps fields at 12, options at 8 and texts at 400 chars", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, type: "text", label: "x".repeat(500) }))
    const r = sanitizeUserInputRequest(ask({ questions: many }), () => "id")
    expect(r.fields).toHaveLength(12)
    expect(r.fields[0].label).toHaveLength(400)
    const opts = Array.from({ length: 10 }, (_, i) => ({ label: `o${i}` }))
    const r2 = sanitizeUserInputRequest(ask({ fields: [{ type: "multi", label: "m", options: opts }] }), () => "id")
    expect(r2.fields[0].options).toHaveLength(8)
  })
})

describe("tool inputs and summaries (runtime.rs agent_loop_tool_input)", () => {
  it("search tools: query required, topK clamped 1-10 from action, request, default 5", () => {
    const r = req({ topK: 8, includeContent: true })
    expect(agentLoopToolInput(r, "wiki.search", { action: "tool", query: " x " })).toEqual({ query: "x", topK: 8, includeContent: true })
    expect(agentLoopToolInput(req(), "source.search", { action: "tool", query: "x", topK: 99 })).toEqual({ query: "x", topK: 10, includeContent: false })
    expect(agentLoopToolInput(req(), "graph.search", { action: "tool", query: "x", topK: 0 })).toMatchObject({ topK: 1 })
    expect(agentLoopToolInput(req(), "web.search", { action: "tool", query: "x" })).toMatchObject({ topK: 5 })
    expect(() => agentLoopToolInput(req(), "wiki.search", { action: "tool", query: "  " })).toThrow("wiki.search requires query")
  })
  it("path/content tools and unknown tools", () => {
    expect(agentLoopToolInput(req(), "wiki.write_page", { action: "tool", path: "wiki/a.md", content: " body " })).toEqual({ path: "wiki/a.md", content: "body", allowOverwrite: false })
    expect(agentLoopToolInput(req(), "workspace.append_file", { action: "tool", tool: "workspace.append_file", path: "a.html", content: "" })).toEqual({ path: "a.html", content: "" })
    expect(() => agentLoopToolInput(req(), "workspace.write_file", { action: "tool", tool: "workspace.write_file", path: "a" })).toThrow("workspace.write_file requires content")
    expect(agentLoopToolInput(req(), "skill.read_file", { action: "tool", path: "ref.md" })).toEqual({ skill: null, path: "ref.md" })
    expect(agentLoopToolInput(req(), "shell.exec", { action: "tool", query: "ls" })).toEqual({ command: "ls", timeoutSeconds: null })
    expect(() => agentLoopToolInput(req(), "deep_research.run", { action: "tool", query: "x" })).toThrow("Unknown Agent tool: deep_research.run")
  })
  it("summarize_tool_input", () => {
    expect(summarizeToolInput("wiki.search", { query: "q" })).toBe("q")
    expect(summarizeToolInput("workspace.write_file", { path: "p" })).toBe("p")
    expect(summarizeToolInput("shell.exec", { command: "c" })).toBe("c")
    expect(summarizeToolInput("user.ask", {})).toBeNull()
  })
})

describe("permissions (runtime.rs require_tool_permission)", () => {
  it("faithful mode refuses everything but source.search", () => {
    const r = req({ retrievalMode: "faithful" })
    expect(() => requireToolPermission("wiki.search", r)).toThrow("wiki.search is unavailable in faithful-source mode; use source.search")
    expect(() => requireToolPermission("web.search", { ...r, tools: { wiki: true, web: true, anytxt: false } })).toThrow(/faithful-source/)
    expect(() => requireToolPermission("source.search", r)).not.toThrow()
  })
  it("tool switches and the always-rejected deep_research.run", () => {
    const off = req({ tools: { wiki: false, web: false, anytxt: false } })
    expect(() => requireToolPermission("wiki.search", off)).toThrow("wiki.search is disabled for this turn")
    expect(() => requireToolPermission("graph.search", off)).toThrow("graph.search is disabled for this turn")
    expect(() => requireToolPermission("web.search", off)).toThrow("web.search is disabled for this turn")
    expect(() => requireToolPermission("anytxt.search", off)).toThrow("anytxt.search is disabled for this turn")
    expect(() => requireToolPermission("workspace.write_file", off)).not.toThrow()
    expect(() => requireToolPermission("deep_research.run", req())).toThrow(/deep_research.run is not available in the loop executor/)
    expect(() => requireToolPermission("nope", req())).toThrow("Unknown Agent tool: nope")
  })
})

describe("images (runtime.rs validate_images)", () => {
  const img = (mediaType: string, dataBase64 = "AAAA") => ({ mediaType, dataBase64 })
  it("accepts up to five allowed images", () => {
    expect(() => validateImages([img("image/png"), img("image/jpeg"), img("image/webp"), img("image/gif"), img(" image/png ")])).not.toThrow()
  })
  it("rejects too many, a wrong type, too large and empty images", () => {
    expect(() => validateImages(Array.from({ length: 6 }, () => img("image/png")))).toThrow("At most 5 images can be attached to one Agent turn")
    expect(() => validateImages([img("image/bmp")])).toThrow("Unsupported image media type: image/bmp")
    expect(() => validateImages([img("image/png", "A".repeat(7 * 1024 * 1024 + 1))])).toThrow("Attached image is too large")
    expect(() => validateImages([img("image/png", "   ")])).toThrow("Attached image is empty")
  })
})

describe("usable LLM config (provider.rs is_usable_for_backend_http)", () => {
  const cfg = (provider: string, extra: Record<string, string> = {}) => ({ provider, model: "m", apiKey: "k", ollamaUrl: "", customEndpoint: "", ...extra })
  it("matches the Rust table", () => {
    expect(isUsableForBackendHttp(cfg("openai"))).toBe(true)
    expect(isUsableForBackendHttp(cfg("google", { apiKey: " " }))).toBe(false)
    expect(isUsableForBackendHttp(cfg("ollama", { apiKey: "" }))).toBe(false)
    expect(isUsableForBackendHttp(cfg("ollama", { apiKey: "", ollamaUrl: "http://x" }))).toBe(true)
    expect(isUsableForBackendHttp(cfg("custom", { customEndpoint: "https://x/v1" }))).toBe(true)
    expect(isUsableForBackendHttp(cfg("claude-code"))).toBe(false)
    expect(isUsableForBackendHttp(cfg("openai", { model: " " }))).toBe(false)
    expect(isUsableForBackendHttp(undefined)).toBe(false)
  })
})

describe("prompts (runtime.rs build_agent_* — text copied verbatim)", () => {
  it("loop system: base, protocol, example per mode, smart and faithful notes", () => {
    const s = buildAgentLoopSystem("BASE", "standard")
    expect(s.startsWith("BASE\n\nAgent loop protocol:\nReturn only compact JSON. Do not wrap it in markdown.\nChoose exactly one action per turn:\n1. {\"action\":\"tool\",\"tool\":\"wiki.search\",\"query\":\"...\"}\n2. {\"action\":\"tool\",\"tool\":\"user.ask\"")).toBe(true)
    expect(s).toContain("\nUse tools when they are useful, then wait for the observation in the next turn before deciding the next step.\nDo not return natural-language plans such as \"I need to read...\" or \"Let me search...\".")
    expect(s).not.toContain("\t")
    expect(s.endsWith("Existing pages are create-only unless allowOverwrite is explicitly justified by the user's request.")).toBe(true)
    expect(buildAgentLoopSystem("B", "smart")).toContain("\nSmart retrieval is enabled. Treat retrieval as a bounded evidence loop")
    const f = buildAgentLoopSystem("B", "faithful")
    expect(f).toContain("1. {\"action\":\"tool\",\"tool\":\"source.search\",\"query\":\"...\"}")
    expect(f).toContain("\nFaithful-source mode is enabled by explicit user choice.")
  })
  it("final system and final user", () => {
    expect(buildAgentFinalSystem("B", "standard")).toBe("B\n\nThe retrieval phase is complete. No tools are available now. Answer the user's latest request directly using the permitted context and tool observations already provided. Return only compact JSON in the form {\"action\":\"final\",\"answer\":\"...\"}. Do not request, announce, or simulate another search or file read.")
    expect(buildAgentFinalSystem("B", "faithful")).toContain("provided. Faithful-source mode remains in force:")
    expect(buildAgentFinalUser("U", [])).toBe("U\n\nProvide the final answer now. No further tool action is permitted.")
    expect(buildAgentFinalUser("U", [{ tool: "wiki.search", summary: "1 result(s)" }])).toBe("U\n\nCompleted tool observations:\n1. wiki.search:\n1 result(s)\n\nProvide the final answer now. No further tool action is permitted.")
  })
  it("loop user: tool list, observations, step counter and budget notes", () => {
    const u = buildAgentLoopUser("BASE", req(), [], [], 0, 8, false)
    expect(u.startsWith("BASE\n\nAvailable Agent tools for this turn:\n- wiki.search: retrieve wiki pages")).toBe(true)
    expect(u).toContain("\nTool observations so far: none.\n")
    expect(u).toContain("\nIteration budget: step 1 of 8. You have 7 step(s) after this response.\n")
    expect(u).not.toContain("Budget is nearly exhausted")
    expect(u.endsWith("\nReturn the next JSON action now. Prefer {\"action\":\"final\",\"answer\":\"...\"} whenever the core request is already satisfied.")).toBe(true)
    const late = buildAgentLoopUser("B", req({ tools: { wiki: true, web: true, anytxt: true } }), [{ id: "s", name: "s", description: "d", source: "project", location: "l", root: "r", body: "b" }], [{ tool: "t", summary: "s" }], 5, 8, true)
    expect(late).toContain("- web.search: search external web sources.\n- anytxt.search: search files indexed by AnyTXT.\n- skill.read_file:")
    expect(late).toContain("\nTool observations so far:\n1. t:\ns\n")
    expect(late).toContain("A generated workspace file has already been observed.")
    expect(late).toContain("Budget is nearly exhausted.")
    const faithful = buildAgentLoopUser("B", req({ retrievalMode: "faithful", tools: { wiki: true, web: true, anytxt: false } }), [], [], 0, 8, false)
    expect(faithful).toContain("- source.search: search raw source excerpts. This is the only retrieval tool permitted in faithful-source mode.\n")
    expect(faithful).not.toContain("web.search")
  })
  it("observations are numbered and each is trimmed to 8,000 chars", () => {
    const out = renderObservations([{ tool: "a", summary: "x".repeat(9000) }, { tool: "b", summary: "y" }])
    expect(out.startsWith("1. a:\n" + "x".repeat(7997) + "...\n\n2. b:\ny")).toBe(true)
  })
})

describe("final answers (runtime.rs forced_final_answer / agent_iteration_limit_answer)", () => {
  const refs: AgentReference[] = [{ title: "Alpha", path: "wiki/alpha.md", kind: "wiki", snippet: "a  b\nc" }]
  it("forced final: answer, else raw text, else a list of references, else a fallback", () => {
    expect(forcedFinalAnswer("x", { action: "final", answer: " A " }, refs)).toBe("A")
    expect(forcedFinalAnswer("  plain words ", { action: "invalid_tool_json" }, refs)).toBe("plain words")
    expect(forcedFinalAnswer('{"action":"tool","tool":"wiki.search"', { action: "invalid_tool_json" }, refs)).toBe("I found the following relevant project context:\n- Alpha (wiki/alpha.md): a b c\n")
    expect(forcedFinalAnswer('{"action":"tool"}', { action: "tool" }, [])).toBe("I could not find enough project context to answer this request reliably.")
  })
  it("iteration limit answer with and without generated workspace files", () => {
    expect(agentIterationLimitAnswer(8, 3, refs)).toBe("The Agent reached the tool-iteration limit after 8 step(s). It gathered 3 tool observation(s), but did not produce a final answer. Please narrow the request or ask it to continue from the latest result.")
    const ws: AgentReference[] = [
      { title: "a.html", path: "agent-workspace/a.html", kind: "workspace" },
      { title: "a.html", path: "agent-workspace/a.html", kind: "workspace" },
    ]
    expect(agentIterationLimitAnswer(4, 4, ws)).toBe("The Agent reached the tool-iteration budget after 4 step(s), but it did generate file(s).\n\nGenerated files:\n- agent-workspace/a.html\n\nOpen the generated file reference(s) to preview them. Some optional validation or follow-up steps may not have completed.")
  })
})
