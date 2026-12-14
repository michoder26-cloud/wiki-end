/**
 * Loop tests for the browser chat agent (port of runtime.rs run_agent_loop
 * and the lib.rs command wrappers). The LLM, `invoke`, `emit` and web search
 * are fakes; the server tools return the shapes src-tauri/src/agent/tools.rs
 * returns.
 */
import { describe, expect, it } from "vitest"
import { createAgentCommands, type AgentCommandDeps } from "./index"
import type { StreamChatFn } from "./loop"

const PROJECT = { id: "p1", path: "/projects/wiki" }
const LLM = { provider: "openai", apiKey: "k", model: "gpt-x", ollamaUrl: "", customEndpoint: "", maxContextSize: 204800 }

type Reply = string | { error: string } | "HANG"

interface Harness {
  commands: ReturnType<typeof createAgentCommands>
  emitted: Array<{ sessionId: string; runId: string; event: Record<string, unknown> }>
  calls: Array<{ messages: Array<{ role: string; content: unknown }>; overrides: unknown }>
  invokes: Array<{ cmd: string; args: Record<string, unknown> }>
  written: Record<string, string>
  types(): string[]
}

function harness(opts: {
  replies: Reply[]
  tools?: Record<string, (input: Record<string, unknown>) => unknown>
  files?: Record<string, string>
  skills?: unknown[]
  web?: Array<{ title: string; url: string; snippet: string; source: string }>
  missingServer?: boolean
  embeddingConfig?: unknown
}): Harness {
  const emitted: Harness["emitted"] = []
  const calls: Harness["calls"] = []
  const invokes: Harness["invokes"] = []
  const files: Record<string, string> = { ...(opts.files ?? {}) }
  const written: Record<string, string> = {}
  const replies = [...opts.replies]
  let ids = 0

  const streamChat: StreamChatFn = async (_config, messages, callbacks, signal, overrides) => {
    calls.push({ messages: messages as Harness["calls"][number]["messages"], overrides })
    const reply = replies.shift()
    if (reply === undefined) throw new Error("fake LLM ran out of scripted replies")
    if (reply === "HANG") {
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()))
      callbacks.onDone()
      return
    }
    if (typeof reply === "object") {
      callbacks.onError(new Error(reply.error))
      return
    }
    // Deliver in two chunks to prove the tokens are collected into one string.
    const mid = Math.floor(reply.length / 2)
    callbacks.onToken(reply.slice(0, mid))
    callbacks.onToken(reply.slice(mid))
    callbacks.onDone()
  }

  const deps: AgentCommandDeps = {
    async invoke(cmd, args) {
      invokes.push({ cmd, args })
      if (cmd === "read_file") {
        const path = String(args.path)
        if (path in files) return files[path]
        throw `File does not exist: '${path}'`
      }
      if (cmd === "write_file") {
        written[String(args.path)] = String(args.contents)
        files[String(args.path)] = String(args.contents)
        return null
      }
      if (opts.missingServer) throw `'${cmd}' is not supported in the web version`
      if (cmd === "agent_load_skills") return opts.skills ?? []
      if (cmd === "agent_tool") {
        const fn = opts.tools?.[String(args.tool)]
        if (!fn) throw `Unknown Agent tool: ${String(args.tool)}`
        return fn(args.input as Record<string, unknown>)
      }
      throw `'${cmd}' is not supported in the web version`
    },
    emit(event, payload) {
      expect(event).toBe("agent-event")
      emitted.push(payload as Harness["emitted"][number])
    },
    streamChat,
    async webSearch() {
      return opts.web ?? []
    },
    resolveProject(projectId) {
      if (projectId === "p1" || projectId === "current") return PROJECT
      throw `Unknown project: ${projectId}`
    },
    uuid: () => `uuid-${++ids}`,
    now: () => 1700000000000,
    ...("embeddingConfig" in opts ? { embeddingConfig: () => opts.embeddingConfig } : {}),
  }
  const commands = createAgentCommands(deps)
  return {
    commands,
    emitted,
    calls,
    invokes,
    written,
    types: () => emitted.map((e) => String(e.event.type)),
  }
}

function startArgs(request: Record<string, unknown>) {
  return {
    projectId: "p1",
    llmConfig: LLM,
    request: { sessionId: "conv1", runId: "run1", historyExplicit: true, history: [], tools: { wiki: true, web: false, anytxt: false }, ...request },
  }
}

const ALPHA = { title: "Alpha", path: "wiki/alpha.md", kind: "wiki", snippet: "Alpha is the first letter." }
const wikiSearch = (refs: unknown[]) => () => ({ mode: "hybrid", tokenHits: refs.length, vectorHits: 0, graphHits: 0, references: refs })

function events(h: Harness, type: string) {
  return h.emitted.map((e) => e.event).filter((e) => e.type === type)
}

function userText(call: Harness["calls"][number]): string {
  const content = call.messages[1].content
  if (typeof content === "string") return content
  return (content as Array<{ type: string; text?: string }>).filter((b) => b.type === "text").map((b) => b.text).join("")
}

describe("agent_start_turn_stream: a search → final turn", () => {
  it("returns the session id at once and emits the desktop's event order", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"alpha"}', '{"action":"final","answer":"Alpha is a letter."}'],
      tools: { "wiki.search": wikiSearch([ALPHA]) },
    })
    const sessionId = await h.commands.agent_start_turn_stream(startArgs({ message: "  What is alpha? " }))
    expect(sessionId).toBe("conv1")
    await h.commands.settled()

    expect(h.emitted.every((e) => e.sessionId === "conv1" && e.runId === "run1")).toBe(true)
    expect(h.emitted.map((e) => e.event)).toEqual([
      { type: "agentStart", session_id: "conv1" },
      { type: "turnStart", mode: "standard" },
      { type: "toolStart", tool: "wiki.search", input: "alpha" },
      { type: "referenceAdded", reference: ALPHA },
      { type: "toolEnd", tool: "wiki.search", output: "1 result(s), 1 new, mode=hybrid, tokenHits=1, vectorHits=0, graphHits=0" },
      { type: "messageDelta", text: "Alpha is a letter." },
      { type: "done", session_id: "conv1" },
    ])
    const toolCall = h.invokes.find((i) => i.cmd === "agent_tool")
    expect(toolCall?.args).toEqual({ projectPath: "/projects/wiki", tool: "wiki.search", input: { query: "alpha", topK: 5, includeContent: false } })
  })

  it("sends the embedding settings with wiki.search only, so the server can search by meaning", async () => {
    const cfg = { enabled: true, endpoint: "https://e.example/v1/embeddings", apiKey: "", model: "m" }
    const h = harness({
      replies: [
        '{"action":"tool","tool":"wiki.search","query":"alpha"}',
        '{"action":"tool","tool":"graph.search","query":"beta"}',
        '{"action":"final","answer":"ok"}',
      ],
      tools: { "wiki.search": wikiSearch([ALPHA]), "graph.search": () => ({ references: [] }) },
      embeddingConfig: cfg,
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "alpha?" }))
    await h.commands.settled()
    const calls = h.invokes.filter((i) => i.cmd === "agent_tool")
    expect(calls.find((c) => c.args.tool === "wiki.search")?.args.embeddingConfig).toEqual(cfg)
    const graph = calls.find((c) => c.args.tool === "graph.search")
    if (graph) expect("embeddingConfig" in graph.args).toBe(false)
  })

  it("calls the LLM with one system + one user message, reasoning off and 8192 max tokens", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"alpha"}', '{"action":"final","answer":"ok"}'],
      tools: { "wiki.search": wikiSearch([ALPHA]) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "What is alpha?" }))
    await h.commands.settled()
    expect(h.calls).toHaveLength(2)
    for (const call of h.calls) {
      expect(call.messages.map((m) => m.role)).toEqual(["system", "user"])
      expect(call.overrides).toEqual({ max_tokens: 8192, reasoning: { mode: "off" } })
    }
    expect(String(h.calls[0].messages[0].content)).toContain("\n\nAgent loop protocol:\n")
    expect(userText(h.calls[0])).toContain("\nTool observations so far: none.\n")
    expect(userText(h.calls[1])).toContain("Retrieved project context:\n1. [wiki] Alpha (wiki/alpha.md)\nSnippet: Alpha is the first letter.\n")
    expect(userText(h.calls[1])).toContain("\nTool observations so far:\n1. wiki.search:\n1 result(s), 1 new, mode=hybrid")
    expect(userText(h.calls[1])).toContain("Iteration budget: step 2 of 8.")
  })

  it("appends the turn to the backend session store (last 40 messages)", async () => {
    const old = { sessionId: "conv1", projectId: "p1", messages: Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}`, timestamp: 1 })), updatedAt: 1 }
    const h = harness({ replies: ['{"action":"final","answer":"Hi!"}'], files: { "/projects/wiki/.llm-wiki/agent-sessions/conv1.json": JSON.stringify(old) } })
    await h.commands.agent_start_turn_stream(startArgs({ message: "hello" }))
    await h.commands.settled()
    const saved = JSON.parse(h.written["/projects/wiki/.llm-wiki/agent-sessions/conv1.json"])
    expect(saved.sessionId).toBe("conv1")
    expect(saved.projectId).toBe("p1")
    expect(saved.updatedAt).toBe(1700000000000)
    expect(saved.messages).toHaveLength(40)
    expect(saved.messages.slice(-2)).toEqual([
      { role: "user", content: "hello", timestamp: 1700000000000 },
      { role: "assistant", content: "Hi!", timestamp: 1700000000000 },
    ])
    expect(saved.messages[0].content).toBe("m2")
    expect(h.written["/projects/wiki/.llm-wiki/agent-sessions/conv1.json"]).toContain('\n  "sessionId": "conv1",')
  })

  it("gives empty session and run ids ui_/run_ uuids and loads stored history when it is not explicit", async () => {
    const stored = { sessionId: "s9", projectId: "p1", messages: [{ role: "user", content: "earlier question", timestamp: 1 }], updatedAt: 1 }
    const h = harness({ replies: ['{"action":"final","answer":"ok"}'], files: { "/projects/wiki/.llm-wiki/agent-sessions/ui_uuid-1.json": JSON.stringify(stored) } })
    const id = await h.commands.agent_start_turn_stream({ projectId: "p1", llmConfig: LLM, request: { message: "next", sessionId: " ", historyExplicit: false } })
    expect(id).toBe("ui_uuid-1")
    await h.commands.settled()
    expect(h.emitted[0]).toMatchObject({ sessionId: "ui_uuid-1", runId: "run_uuid-2" })
    expect(userText(h.calls[0])).toContain("Recent conversation history:\nuser: earlier question\n")
  })
})

describe("loop branches", () => {
  it("invalid JSON becomes a rejection observation and the next reply can be final", async () => {
    const h = harness({ replies: ["I will look it up now.", '{"action":"final","answer":"done"}'] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(h.types()).toEqual(["agentStart", "turnStart", "toolEnd", "messageDelta", "done"])
    expect(events(h, "toolEnd")[0]).toEqual({ type: "toolEnd", tool: "agent.action", output: expect.stringMatching(/^rejected: Agent loop responses must be compact JSON\./) })
    expect(userText(h.calls[1])).toContain("1. agent.action:\nrejected: Agent loop responses must be compact JSON.")
  })

  it("a duplicate retrieval is skipped and forces the final step", async () => {
    const h = harness({
      replies: [
        '{"action":"tool","tool":"wiki.search","query":"alpha"}',
        '{"action":"tool","tool":"wiki.search","query":"alpha"}',
        '{"action":"final","answer":"Final from evidence."}',
      ],
      tools: { "wiki.search": wikiSearch([ALPHA]) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(h.invokes.filter((i) => i.cmd === "agent_tool")).toHaveLength(1)
    expect(events(h, "toolEnd")[1]).toEqual({ type: "toolEnd", tool: "wiki.search", output: "rejected: duplicate retrieval skipped; use the existing observation and answer the user" })
    expect(String(h.calls[2].messages[0].content)).toContain("The retrieval phase is complete. No tools are available now.")
    expect(userText(h.calls[2])).toContain("Completed tool observations:\n1. wiki.search:")
    expect(events(h, "messageDelta")).toEqual([{ type: "messageDelta", text: "Final from evidence." }])
    expect(h.types().slice(-1)[0]).toBe("done")
  })

  it("a used-up retrieval budget forces the final step; a tool reply then lists the references", async () => {
    const h = harness({
      replies: [
        '{"action":"tool","tool":"wiki.search","query":"a"}',
        '{"action":"tool","tool":"graph.search","query":"b"}',
        '{"action":"tool","tool":"wiki.search","query":"c"}',
      ],
      tools: { "wiki.search": wikiSearch([ALPHA]), "graph.search": () => [{ title: "Beta", path: "wiki/beta.md", kind: "graph", snippet: "matched entity; 2 related link(s)" }] },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", mode: "fast" }))
    await h.commands.settled()
    expect(h.invokes.filter((i) => i.cmd === "agent_tool")).toHaveLength(2)
    expect(h.calls).toHaveLength(3)
    expect(String(h.calls[2].messages[0].content)).toContain("The retrieval phase is complete.")
    expect(events(h, "messageDelta")[0].text).toBe(
      "I found the following relevant project context:\n- Alpha (wiki/alpha.md): Alpha is the first letter.\n- Beta (wiki/beta.md): matched entity; 2 related link(s)\n",
    )
  })

  it("out of steps: the iteration-limit answer", async () => {
    const h = harness({ replies: ["a", "b", "c", "d"] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", mode: "fast" }))
    await h.commands.settled()
    expect(h.calls).toHaveLength(4)
    expect(userText(h.calls[3])).toContain("Iteration budget: step 4 of 4. You have 0 step(s) after this response.\nBudget is nearly exhausted.")
    expect(events(h, "messageDelta")[0].text).toBe(
      "The Agent reached the tool-iteration limit after 4 step(s). It gathered 4 tool observation(s), but did not produce a final answer. Please narrow the request or ask it to continue from the latest result.",
    )
  })

  it("user.ask: userInputRequired then done, no messageDelta; the session keeps the description", async () => {
    const h = harness({
      replies: [JSON.stringify({ action: "tool", tool: "AskUserQuestion", title: "Style", description: "Pick a style", fields: [{ id: "style", type: "single", label: "Style", options: [{ label: "Bold", recommended: true }, { label: "Calm" }] }] })],
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "make a cover" }))
    await h.commands.settled()
    expect(h.types()).toEqual(["agentStart", "turnStart", "userInputRequired", "done"])
    expect(events(h, "userInputRequired")[0].request).toEqual({
      requestId: "uuid-1",
      title: "Style",
      description: "Pick a style",
      fields: [{ id: "style", type: "single", label: "Style", options: [{ label: "Bold", value: "Bold", recommended: true }, { label: "Calm", value: "Calm" }] }],
    })
    const saved = JSON.parse(h.written["/projects/wiki/.llm-wiki/agent-sessions/conv1.json"])
    expect(saved.messages[1]).toMatchObject({ role: "assistant", content: "Pick a style" })
  })

  it("an invalid user.ask is rejected with the correction hint", async () => {
    const h = harness({ replies: ['{"action":"tool","tool":"user.ask","fields":[]}', '{"action":"final","answer":"x"}'] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(events(h, "toolEnd")[0].output).toBe("rejected: user.ask requires at least one valid field. Return a corrected user.ask schema or answer without asking.")
  })

  it("reference de-duplication by kind + path", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"a"}', '{"action":"tool","tool":"wiki.search","query":"b"}', '{"action":"final","answer":"x"}'],
      tools: { "wiki.search": wikiSearch([ALPHA]) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(events(h, "referenceAdded")).toHaveLength(1)
    expect(events(h, "toolEnd")[1].output).toBe("1 result(s), 0 new, mode=hybrid, tokenHits=1, vectorHits=0, graphHits=0")
  })

  it("the same path under another kind is a new reference", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"a"}', '{"action":"tool","tool":"graph.search","query":"a"}', '{"action":"final","answer":"x"}'],
      tools: {
        "wiki.search": wikiSearch([ALPHA]),
        "graph.search": () => [{ ...ALPHA, kind: "graph", snippet: "matched entity; 1 related link(s)" }],
      },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(events(h, "referenceAdded").map((e) => (e.reference as { kind: string }).kind)).toEqual(["wiki", "graph"])
    expect(events(h, "toolEnd")[1].output).toBe("1 result(s), 1 new")
  })

  it("smart mode: two retrievals in a row without new evidence force the final step", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"a"}', '{"action":"tool","tool":"wiki.search","query":"b"}', '{"action":"tool","tool":"wiki.search","query":"c"}', '{"action":"final","answer":"x"}'],
      tools: { "wiki.search": wikiSearch([]) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", retrievalMode: "smart" }))
    await h.commands.settled()
    expect(h.invokes.filter((i) => i.cmd === "agent_tool")).toHaveLength(2)
    expect(String(h.calls[2].messages[0].content)).toContain("The retrieval phase is complete.")
  })

  it("faithful mode runs source.search on the message first and refuses wiki.search", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"x"}', '{"action":"final","answer":"quoted"}'],
      tools: { "source.search": () => [{ title: "a.txt", path: "raw/sources/a.txt", kind: "source", snippet: "quote" }] },
      files: { "/projects/wiki/wiki/overview.md": "OVERVIEW TEXT" },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "quote it", retrievalMode: "faithful" }))
    await h.commands.settled()
    expect(h.emitted.map((e) => e.event).slice(2, 5)).toEqual([
      { type: "toolStart", tool: "source.search", input: "quote it" },
      { type: "referenceAdded", reference: { title: "a.txt", path: "raw/sources/a.txt", kind: "source", snippet: "quote" } },
      { type: "toolEnd", tool: "source.search", output: "1 result(s), 1 new" },
    ])
    expect(events(h, "toolEnd")[1].output).toBe("rejected: wiki.search is unavailable in faithful-source mode; use source.search")
    expect(String(h.calls[0].messages[0].content)).not.toContain("OVERVIEW TEXT")
  })

  it("workspace.write_file: fileChanged, a workspace reference and the observation", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"workspace.write_file","path":"cover/x.svg","content":"<svg></svg>"}', '{"action":"final","answer":"done"}'],
      skills: [{ id: "cover", name: "cover", description: "d", source: "project", location: "/projects/wiki/.llm-wiki/skills/cover/SKILL.md", root: "/projects/wiki/.llm-wiki/skills/cover", body: "Make covers." }],
      tools: { "workspace.write_file": () => ({ path: "agent-workspace/cover/x.svg", bytes: 11, existedBefore: true, previousContent: "old" }) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "cover", skills: ["cover"] }))
    await h.commands.settled()
    expect(h.emitted.map((e) => e.event).slice(2)).toEqual([
      { type: "toolEnd", tool: "skills.load", output: "1 skill(s) selected" },
      { type: "toolStart", tool: "workspace.write_file", input: "cover/x.svg" },
      { type: "fileChanged", path: "agent-workspace/cover/x.svg", tool: "workspace.write_file", existedBefore: true, previousContent: "old" },
      { type: "referenceAdded", reference: { title: "x.svg", path: "agent-workspace/cover/x.svg", kind: "workspace", snippet: "Generated file written by Agent (11 bytes)." } },
      { type: "toolEnd", tool: "workspace.write_file", output: "wrote agent-workspace/cover/x.svg (11 bytes)" },
      { type: "messageDelta", text: "done" },
      { type: "done", session_id: "conv1" },
    ])
    expect(h.calls[0].overrides).toEqual({ max_tokens: 16384, reasoning: { mode: "off" } })
    expect(h.invokes.find((i) => i.cmd === "agent_load_skills")?.args).toEqual({ projectPath: "/projects/wiki", ids: ["cover"] })
    expect(String(h.calls[0].messages[0].content)).toContain('<skill name="cover" location="/projects/wiki/.llm-wiki/skills/cover/SKILL.md">\nReferences are relative to /projects/wiki/.llm-wiki/skills/cover.\n\nMake covers.\n</skill>')
  })

  it("skill.read_file goes to the server with the active skill ids", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"skill.read_file","path":"refs/a.md"}', '{"action":"final","answer":"ok"}'],
      skills: [{ id: "cover", name: "Cover", description: "d", source: "project", location: "l", root: "r", body: "b" }],
      tools: { "skill.read_file": () => ({ skill: "Cover", path: "refs/a.md", content: "line  one\nline two" }) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", skills: ["cover"], skillMode: "auto" }))
    await h.commands.settled()
    expect(h.invokes.find((i) => i.cmd === "agent_tool")?.args).toEqual({ projectPath: "/projects/wiki", tool: "skill.read_file", input: { skill: null, path: "refs/a.md" }, skillIds: ["cover"] })
    expect(events(h, "toolEnd").map((e) => e.output)).toEqual(["1 skill(s) available", "read Cover:refs/a.md\nline one line two"])
  })

  it("skill.read_file sends the turn's requested skill ids, not the server's sorted list", async () => {
    // The server de-duplicates and sorts loaded skills by id; agent_tool
    // expects skillIds = request.skills as the user sent them.
    const skill = (id: string) => ({ id, name: id, description: "d", source: "project", location: "l", root: "r", body: "b" })
    const h = harness({
      replies: ['{"action":"tool","tool":"skill.read_file","skill":"zeta","path":"refs/a.md"}', '{"action":"final","answer":"ok"}'],
      skills: [skill("alpha"), skill("zeta")],
      tools: { "skill.read_file": () => ({ skill: "zeta", path: "refs/a.md", content: "x" }) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", skills: ["zeta", "alpha", "zeta"] }))
    await h.commands.settled()
    expect(h.invokes.find((i) => i.cmd === "agent_tool")?.args).toEqual({
      projectPath: "/projects/wiki",
      tool: "skill.read_file",
      input: { skill: "zeta", path: "refs/a.md" },
      skillIds: ["zeta", "alpha", "zeta"],
    })
  })

  it("web.search uses the browser search config and maps results to web references", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"web.search","query":"news"}', '{"action":"final","answer":"ok"}'],
      web: [{ title: "N", url: "https://n.example/a", snippet: "s", source: "n" }, { title: "No URL", url: " ", snippet: "", source: "x" }],
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "latest news", tools: { wiki: true, web: true, anytxt: false } }))
    await h.commands.settled()
    expect(events(h, "referenceAdded")).toEqual([{ type: "referenceAdded", reference: { title: "N", path: "https://n.example/a", kind: "web", snippet: "s" } }])
    expect(events(h, "toolEnd")[0].output).toBe("1 result(s), 1 new")
  })

  it("a missing server command becomes a failed observation, not a crash", async () => {
    const h = harness({ replies: ['{"action":"tool","tool":"wiki.search","query":"a"}', '{"action":"final","answer":"sorry"}'], missingServer: true })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(events(h, "toolEnd")[0].output).toBe("failed: 'agent_tool' is not supported in the web version")
    expect(userText(h.calls[1])).toContain("1. wiki.search:\nfailed: 'agent_tool' is not supported in the web version")
    expect(h.types().slice(-1)[0]).toBe("done")
  })

  it("context.attach reports how many selected files were attached", async () => {
    const h = harness({ replies: ['{"action":"final","answer":"ok"}'], files: { "/projects/wiki/wiki/a.md": "Page A" } })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", contextFiles: ["wiki/a.md", "missing.md"] }))
    await h.commands.settled()
    expect(h.emitted[2].event).toEqual({ type: "toolEnd", tool: "context.attach", output: "1 of 2 selected file(s) attached" })
    expect(userText(h.calls[0])).toContain('<file path="/projects/wiki/wiki/a.md">\nPage A\n</file>')
  })
})

describe("web refusals: shell.exec and anytxt.search", () => {
  const skill = { id: "deck", name: "deck", description: "d", source: "project", location: "l", root: "r", body: "b" }

  it("shell.exec is refused with a clear observation and never asks for approval", async () => {
    const h = harness({ replies: ['{"action":"tool","tool":"shell.exec","command":"node build.js"}', '{"action":"final","answer":"ok"}'], skills: [skill] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "build", skills: ["deck"] }))
    await h.commands.settled()
    const outputs = events(h, "toolEnd").map((e) => String(e.output))
    expect(outputs).toContain("rejected: shell.exec is not available in the web version: there is no shell. Write files with workspace.write_file instead.")
    expect(outputs.some((o) => o.startsWith("approval required"))).toBe(false)
    expect(events(h, "toolStart")).toEqual([])
    expect(JSON.stringify(h.emitted)).not.toContain("needs approval")
    expect(events(h, "messageDelta")[0].text).toBe("ok")
  })

  it("a replayed shellCommand is refused too, without approval text", async () => {
    const h = harness({ replies: ['{"action":"final","answer":"ok"}'], skills: [skill] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "build", skills: ["deck"], shellCommand: "rm -rf /", approvedShellCommands: ["rm -rf /"] }))
    await h.commands.settled()
    expect(events(h, "toolEnd").map((e) => e.output)).toContain("rejected: shell.exec is not available in the web version: there is no shell. Write files with workspace.write_file instead.")
    expect(JSON.stringify(h.emitted)).not.toContain("approval required")
  })

  it("shell.exec without an active skill keeps the desktop's message", async () => {
    const h = harness({ replies: ['{"action":"tool","tool":"shell.exec","command":"ls"}', '{"action":"final","answer":"ok"}'] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(events(h, "toolEnd")[0].output).toBe("rejected: shell.exec is only available when at least one skill is active for this turn")
  })

  it("anytxt.search is refused in the web version", async () => {
    const h = harness({ replies: ['{"action":"tool","tool":"anytxt.search","query":"invoice"}', '{"action":"final","answer":"ok"}'] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", tools: { wiki: true, web: false, anytxt: true } }))
    await h.commands.settled()
    expect(events(h, "toolEnd")[0].output).toBe("rejected: anytxt.search is not available in the web version: AnyTXT is a program on your own computer. Search the wiki or the web instead.")
    expect(events(h, "toolStart")).toEqual([])
  })
})

describe("images", () => {
  it("are sent only on step 0", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"a"}', '{"action":"final","answer":"ok"}'],
      tools: { "wiki.search": wikiSearch([ALPHA]) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "what is this?", images: [{ mediaType: "image/png", dataBase64: "AAAA" }] }))
    await h.commands.settled()
    const first = h.calls[0].messages[1].content as Array<Record<string, unknown>>
    expect(Array.isArray(first)).toBe(true)
    expect(first[0].type).toBe("text")
    expect(first.slice(1)).toEqual([{ type: "image", mediaType: "image/png", dataBase64: "AAAA" }])
    expect(typeof h.calls[1].messages[1].content).toBe("string")
  })

  it("invalid images fail the turn before agentStart with one error event", async () => {
    const h = harness({ replies: [] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q", images: [{ mediaType: "image/bmp", dataBase64: "AAAA" }] }))
    await h.commands.settled()
    expect(h.emitted.map((e) => e.event)).toEqual([{ type: "error", message: "Unsupported image media type: image/bmp" }])
  })
})

describe("errors and cancel", () => {
  it("an LLM error emits the runtime error and the wrapper's extra error; nothing is persisted", async () => {
    const h = harness({ replies: [{ error: "LLM HTTP 500: boom" }] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(h.emitted.map((e) => e.event)).toEqual([
      { type: "agentStart", session_id: "conv1" },
      { type: "turnStart", mode: "standard" },
      { type: "error", message: "LLM HTTP 500: boom" },
      { type: "error", message: "LLM HTTP 500: boom" },
    ])
    expect(Object.keys(h.written)).toEqual([])
  })

  it("an empty LLM reply is an error, as in provider.rs", async () => {
    const h = harness({ replies: ["   "] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await h.commands.settled()
    expect(events(h, "error").map((e) => e.message)).toEqual(["LLM response did not contain assistant content", "LLM response did not contain assistant content"])
  })

  it("cancel mid-turn ends with 'Agent turn cancelled'", async () => {
    const h = harness({ replies: ["HANG"] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await new Promise((r) => setTimeout(r, 5))
    expect(h.commands.agent_cancel_turn({ projectId: "p1", sessionId: "conv1", runId: "other" })).toBe(false)
    expect(h.commands.agent_cancel_turn({ projectId: "p1", sessionId: "conv1", runId: "run1" })).toBe(true)
    await h.commands.settled()
    expect(h.types().slice(-2)).toEqual(["error", "error"])
    expect(events(h, "error").map((e) => e.message)).toEqual(["Agent turn cancelled", "Agent turn cancelled"])
    expect(h.types()).not.toContain("done")
    // The run is finished: a second cancel finds nothing.
    expect(h.commands.agent_cancel_turn({ projectId: "p1", sessionId: "conv1" })).toBe(false)
  })

  it("cancel without runId cancels any run of the session", async () => {
    const h = harness({ replies: ["HANG"] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await new Promise((r) => setTimeout(r, 5))
    expect(h.commands.agent_cancel_turn({ projectId: "p1", sessionId: "conv1" })).toBe(true)
    await h.commands.settled()
    expect(events(h, "error").slice(-1)[0]?.message).toBe("Agent turn cancelled")
  })

  it("a cancel during a tool call fails the tool and stops before the next step", async () => {
    let release: (() => void) | undefined
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"a"}'],
      tools: { "wiki.search": () => new Promise((resolve) => { release = () => resolve(wikiSearch([ALPHA])()) }) },
    })
    await h.commands.agent_start_turn_stream(startArgs({ message: "q" }))
    await new Promise((r) => setTimeout(r, 5))
    h.commands.agent_cancel_turn({ projectId: "p1", sessionId: "conv1", runId: "run1" })
    await h.commands.settled()
    release?.()
    expect(h.emitted.map((e) => e.event).slice(-2)).toEqual([
      { type: "toolEnd", tool: "wiki.search", output: "failed: Agent turn cancelled" },
      { type: "error", message: "Agent turn cancelled" },
    ])
  })

  it("an empty message rejects inside the run with one error event and no agentStart", async () => {
    const h = harness({ replies: [] })
    await h.commands.agent_start_turn_stream(startArgs({ message: "   " }))
    await h.commands.settled()
    expect(h.emitted.map((e) => e.event)).toEqual([{ type: "error", message: "message is required" }])
  })

  it("an unusable LLM config fails with the desktop's 'not configured' message", async () => {
    const h = harness({ replies: [] })
    await h.commands.agent_start_turn_stream({ ...startArgs({ message: "q" }), llmConfig: { ...LLM, apiKey: "" } })
    await h.commands.settled()
    expect(h.types()).toEqual(["agentStart", "turnStart", "error"])
    expect(events(h, "error")[0].message).toBe("Backend Agent LLM is not configured or the selected Chat model is unavailable. Check Settings > Models and try again.")
  })

  it("an unknown project rejects the invoke itself", async () => {
    const h = harness({ replies: [] })
    await expect(h.commands.agent_start_turn_stream({ ...startArgs({ message: "q" }), projectId: "nope" })).rejects.toBe("Unknown project: nope")
    expect(() => h.commands.agent_cancel_turn({ projectId: "nope", sessionId: "x" })).toThrow()
  })
})

describe("agent_start_turn (non-streaming)", () => {
  it("returns the whole AgentChatResponse and emits nothing", async () => {
    const h = harness({
      replies: ['{"action":"tool","tool":"wiki.search","query":"alpha"}', '{"action":"final","answer":"Alpha!"}'],
      tools: { "wiki.search": wikiSearch([ALPHA]) },
    })
    const res = await h.commands.agent_start_turn(startArgs({ message: "What is alpha?", persistSession: false }))
    expect(h.emitted).toEqual([])
    expect(res).toMatchObject({ ok: true, projectId: "p1", sessionId: "conv1", mode: "standard", message: "Alpha!", references: [ALPHA] })
    expect(res.toolEvents).toEqual([
      { tool: "llm.generate", status: "started", detail: "openai:gpt-x" },
      { tool: "llm.generate", status: "completed" },
      { tool: "wiki.search", status: "started", detail: "alpha" },
      { tool: "wiki.search", status: "completed", detail: "1 result(s), 1 new, mode=hybrid, tokenHits=1, vectorHits=0, graphHits=0" },
      { tool: "llm.generate", status: "started", detail: "openai:gpt-x" },
      { tool: "llm.generate", status: "completed" },
    ])
    expect((res.events ?? []).map((e) => e.type)).toEqual(["agentStart", "turnStart", "toolStart", "referenceAdded", "toolEnd", "done"])
    expect(res.usage).toMatchObject({ completionChars: 6, referenceCount: 1, toolEventCount: 6 })
    expect(Object.keys(h.written)).toEqual([])
  })

  it("rejects with the error string", async () => {
    const h = harness({ replies: [{ error: "LLM HTTP 401: bad key" }] })
    await expect(h.commands.agent_start_turn(startArgs({ message: "q" }))).rejects.toBe("LLM HTTP 401: bad key")
  })
})
