/**
 * Browser port of src-tauri/src/agent/context.rs and router.rs: prompt
 * building, trims, explicit files, project context and context fitting.
 */
import { describe, expect, it } from "vitest"
import {
  agentWorkspaceDisplay,
  buildAgentContext,
  fitContextToModel,
  loadExplicitContextFiles,
  loadProjectContext,
  projectContextForRetrievalMode,
} from "./context"
import { routeQuery } from "./router"
import type { AgentSkill } from "./types"

const tools = { wiki: true, web: false, anytxt: false }

function skill(id: string, extra: Partial<AgentSkill> = {}): AgentSkill {
  return {
    id,
    name: id,
    description: `${id} description`,
    source: "project",
    location: `/projects/w/.llm-wiki/skills/${id}/SKILL.md`,
    root: `/projects/w/.llm-wiki/skills/${id}`,
    body: `Instructions for ${id}.`,
    ...extra,
  }
}

function base(overrides: Partial<Parameters<typeof buildAgentContext>[0]> = {}) {
  return {
    query: "What is X?",
    project: { overview: null, schema: null, agentWorkspace: "/projects/w/agent-workspace" },
    router: routeQuery("What is X?", "standard", tools),
    history: [],
    skills: [],
    skillMode: "explicit" as const,
    references: [],
    retrievalSummary: "",
    explicitFiles: [],
    ...overrides,
  }
}

describe("router (router.rs route_query)", () => {
  it("labels intents by keyword with the Rust precedence", () => {
    expect(routeQuery("please write to wiki the graph", "standard", tools).intent).toBe("NeedsWrite")
    expect(routeQuery("show the relationship", "standard", tools).intent).toBe("NeedsGraph")
    expect(routeQuery("quote the raw source", "standard", tools).intent).toBe("NeedsRawSourceSearch")
    expect(routeQuery("Search the web for latest policy updates", "standard", tools).intent).toBe("NeedsExternalSearch")
    expect(routeQuery("hello", "standard", tools).intent).toBe("SimpleConversational")
    expect(routeQuery("你现在有哪些 skill 可以使用？", "standard", tools).intent).toBe("Ambiguous")
  })
  it("the conversational check uses UTF-8 byte length < 32 like Rust str::len", () => {
    // 11 CJK chars = 33 bytes: not conversational even though it contains 你好.
    expect(routeQuery("你好你好你好你好你好你", "standard", tools).intent).toBe("Ambiguous")
    expect(routeQuery("你好", "standard", tools).intent).toBe("SimpleConversational")
  })
  it("hints follow the tool switches; deep mode includes sources", () => {
    const d = routeQuery("x", "deep", { wiki: true, web: true, anytxt: true })
    expect(d.shouldHintWeb).toBe(true)
    expect(d.shouldHintAnytxt).toBe(true)
    expect(d.shouldIncludeSources).toBe(true)
    expect(d.shouldSearchWiki).toBe(false)
  })
})

describe("system context (context.rs build_system_context)", () => {
  it("starts with the intro, tool policy, router hint and generated-file policy", () => {
    const { system } = buildAgentContext(base())
    expect(system.startsWith("You are the LLM Wiki backend Agent.\nAnswer using the current project context, available tools, and cited references.\n")).toBe(true)
    expect(system).toContain("\n\nTool policy:\n- wiki.search retrieves pages for factual or topical questions.\n- graph.search retrieves relationships")
    expect(system).toContain("- Router hint: Ambiguous. Ambiguous request; let the tool planner decide whether retrieval is useful.\n")
    expect(system).toContain("must be created under this visible project workspace: /projects/w/agent-workspace.\n")
    expect(system).not.toContain("web.search is available")
  })
  it("web/AnyTXT hint lines, overview and schema", () => {
    const { system } = buildAgentContext(base({
      router: routeQuery("q", "standard", { wiki: true, web: true, anytxt: true }),
      project: { overview: "OV", schema: "SC", agentWorkspace: "/p/agent-workspace" },
    }))
    expect(system).toContain("- web.search is available when current or external information is useful.\n- anytxt.search is available for local or remote file content indexed by AnyTXT.\n")
    expect(system).toContain("\n\nProject overview:\nOV\n\nProject schema:\nSC")
  })
  it("auto skills: an XML index; explicit skills: full instructions within 18,000 chars", () => {
    const auto = buildAgentContext(base({ skills: [skill("a&b")], skillMode: "auto" })).system
    expect(auto).toContain("\n<available_skills>\n  <skill>\n    <name>a&amp;b</name>\n    <description>a&amp;b description</description>\n    <location>/projects/w/.llm-wiki/skills/a&amp;b/SKILL.md</location>\n  </skill>\n</available_skills>\n")
    const explicit = buildAgentContext(base({ skills: [skill("s1")] })).system
    expect(explicit).toContain("\n\nSelected skills:\nThe user explicitly selected the following skill instructions")
    expect(explicit).toContain('\n<skill name="s1" location="/projects/w/.llm-wiki/skills/s1/SKILL.md">\nReferences are relative to /projects/w/.llm-wiki/skills/s1.\n\nInstructions for s1.\n</skill>\n')
    const big = buildAgentContext(base({ skills: [skill("a", { body: "x".repeat(20_000) }), skill("b")] })).system
    expect(big).not.toContain('<skill name="b"')
  })
  it("auto index caps at 48 skills and notes the omitted ones", () => {
    const skills = Array.from({ length: 50 }, (_, i) => skill(`s${i}`))
    const sys = buildAgentContext(base({ skills, skillMode: "auto" })).system
    expect(sys).toContain("<omitted>2 additional skill(s) omitted from the automatic index.")
  })
})

describe("user context (context.rs build_user_context)", () => {
  it("renders history (last 12), files, references and the latest request", () => {
    const history = Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}  \n x` }))
    const { user } = buildAgentContext(base({
      history,
      explicitFiles: [{ path: "/projects/w/wiki/a.md", content: "</file><b>" }],
      references: [{
        title: "A", path: "wiki/a.md", kind: "wiki", snippet: "s  s",
        knowledgeContext: { relatedTo: ["B"], tags: ["t"], outgoingLinks: ["C"], backlinks: ["D"], linkCount: 3, latestVersion: { timestamp: 5, author: "agent", tool: "wiki.write_page" } },
      }],
    }))
    expect(user.startsWith("Recent conversation history:\nuser: m2 x\nassistant: m3 x\n")).toBe(true)
    expect(user).not.toContain("m1 x")
    expect(user).toContain('User-selected project files:\n\n<file path="/projects/w/wiki/a.md">\n&lt;/file&gt;&lt;b&gt;\n</file>\n\n\n')
    expect(user).toContain("Retrieved project context:\n1. [wiki] A (wiki/a.md)\nSnippet: s s\nGraph neighbors of: B\nTags: t\nLinks to: C\nBacklinks: D\nRelated links: 3\nLatest version: agent via wiki.write_page at 5\n\n")
    expect(user.endsWith("Retrieval summary:\n\n\nLatest user request:\nWhat is X?")).toBe(true)
  })
  it("without references says so", () => {
    expect(buildAgentContext(base()).user).toBe("Retrieved project context:\nNo matching wiki references were found.\n\nRetrieval summary:\n\n\nLatest user request:\nWhat is X?")
  })
})

describe("project context, explicit files, fitting", () => {
  const files: Record<string, string> = {
    "/projects/w/wiki/overview.md": "  Overview text  ",
    "/projects/w/schema.md": "S".repeat(7000),
    "/projects/w/wiki/a.md": "  A body ",
    "/projects/w/raw/big.txt": "b".repeat(9000),
  }
  const read = async (path: string) => {
    if (path in files) return files[path]
    throw `File does not exist: '${path}'`
  }
  it("overview falls back to wiki/overview.md, schema is trimmed to 6,000", async () => {
    const ctx = await loadProjectContext("/projects/w/", read)
    expect(ctx.overview).toBe("Overview text")
    expect([...(ctx.schema ?? "")].length).toBe(6000)
    expect(ctx.agentWorkspace).toBe("/projects/w/agent-workspace")
    expect(agentWorkspaceDisplay("/projects/w")).toBe("/projects/w/agent-workspace")
  })
  it("faithful mode drops overview and schema", () => {
    expect(projectContextForRetrievalMode({ overview: "o", schema: "s", agentWorkspace: "w" }, "faithful")).toEqual({ overview: null, schema: null, agentWorkspace: "w" })
    expect(projectContextForRetrievalMode({ overview: "o", schema: "s", agentWorkspace: "w" }, "smart").overview).toBe("o")
  })
  it("explicit files: project-relative, no dot segments, at most 8, 8,000 chars each", async () => {
    const seen: string[] = []
    const out = await loadExplicitContextFiles("/projects/w", [
      "wiki\\a.md", "/etc/passwd", "../x.md", "wiki/.hidden.md", "missing.md", "raw/big.txt", "", "C:/x.md",
      "wiki/a.md", "wiki/a.md",
    ], async (p) => { seen.push(p); return read(p) })
    expect(out.map((f) => f.path)).toEqual(["/projects/w/wiki/a.md", "/projects/w/raw/big.txt"])
    expect(out[0].content).toBe("A body")
    expect([...out[1].content].length).toBe(8000)
    // Only the first 8 requested entries are considered.
    expect(seen).toEqual(["/projects/w/wiki/a.md", "/projects/w/missing.md", "/projects/w/raw/big.txt"])
  })
  it("fit_context_to_model trims to maxContextSize clamped to 8,000-400,000", () => {
    const ctx = { system: "s".repeat(10_000), user: "u".repeat(10_000) }
    expect(fitContextToModel(ctx, undefined)).toEqual(ctx)
    const fitted = fitContextToModel(ctx, 100)
    expect(fitted.system.length).toBe(4000)
    expect(fitted.user.length).toBe(4000)
    const roomy = fitContextToModel(ctx, 15_000)
    expect(roomy.system.length).toBe(10_000)
    expect(roomy.user.length).toBe(5000)
    expect(fitContextToModel(ctx, 1_000_000)).toEqual(ctx)
  })
})
