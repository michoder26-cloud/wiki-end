// Remote MCP server at /mcp. OAuthProvider has already checked the bearer
// token before this runs; ctx.props / ctx.auth describe the grant.
// Tool names match the desktop app's stdio server (mcp-server/src/index.ts).
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { wiki } from "./auth"
import { VERSION } from "./version"

type Scoped = { scope?: string[] }

const projectId = z.string().optional().describe("Project name, project path, or 'current'. Defaults to current.")

function buildServer(env: Env, scopes: string[]): McpServer {
  const server = new McpServer({ name: "wiki-end", version: VERSION })
  const run = async (tool: string, args: Record<string, unknown>) => {
    const r = await wiki(env).mcpTool(tool, args, scopes)
    return { content: [{ type: "text" as const, text: r.text }], isError: r.isError || undefined }
  }

  server.registerTool(
    "llm_wiki_status",
    { description: "Check that this wiki-end server is reachable and show its projects.", inputSchema: z.object({}), annotations: { readOnlyHint: true } },
    async () => run("status", {}),
  )
  server.registerTool(
    "llm_wiki_projects",
    { description: "List the wiki projects stored on this server. currentProject is the one used when project_id is omitted.", inputSchema: z.object({}), annotations: { readOnlyHint: true } },
    async () => run("projects", {}),
  )
  server.registerTool(
    "llm_wiki_files",
    {
      description: "List files in a project.",
      inputSchema: z.object({
        project_id: projectId,
        root: z.enum(["wiki", "sources", "all"]).optional().describe("Tree root to list. Defaults to wiki."),
        recursive: z.boolean().optional().describe("Whether to list recursively. Defaults to true."),
        max_files: z.number().int().positive().max(10000).optional().describe("Maximum files returned. Max 10000."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("files", args),
  )
  server.registerTool(
    "llm_wiki_read_file",
    {
      description: "Read a text file from a project. Only wiki/, raw/sources/, purpose.md and schema.md can be read.",
      inputSchema: z.object({ project_id: projectId, path: z.string().describe("Project-relative file path, for example wiki/index.md.") }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("read_file", args),
  )
  server.registerTool(
    "llm_wiki_search",
    {
      description: "Search a project's wiki pages by keywords (titles, file names and text).",
      inputSchema: z.object({
        project_id: projectId,
        query: z.string().min(1).describe("Search query."),
        top_k: z.number().int().positive().max(50).optional().describe("Maximum results. Defaults to 10."),
        include_content: z.boolean().optional().describe("Include full page content in results."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("search", args),
  )
  server.registerTool(
    "llm_wiki_graph",
    {
      description: "Query the project's knowledge graph: wiki pages as nodes and [[wikilinks]] between them as edges.",
      inputSchema: z.object({
        project_id: projectId,
        q: z.string().optional().describe("Optional text filter on page titles and paths."),
        node_type: z.string().optional().describe("Optional page type filter, for example concept or entity."),
        limit: z.number().int().positive().max(1000).optional().describe("Maximum nodes. Defaults to 200."),
        offset: z.number().int().min(0).optional().describe("Zero-based node offset."),
        edge_scope: z.enum(["page", "filtered"]).optional().describe("'page': only edges between returned nodes. 'filtered': edges from returned nodes to any page."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("graph", args),
  )
  server.registerTool(
    "llm_wiki_skills_for_task",
    {
      description:
        "Before starting a task, call this with a one-sentence description of the work. It returns the owner's skills that must be loaded for that kind of work (from the skill bundles). Then read each one with llm_wiki_skill_get.",
      inputSchema: z.object({ project_id: projectId, task: z.string().min(1).describe("The work to do, in any language, for example 'redesign the home page'.") }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("skills_for_task", args),
  )
  server.registerTool(
    "llm_wiki_skills_search",
    {
      description: "Search the skill library stored in this wiki (id, name and description). An empty query lists every skill.",
      inputSchema: z.object({
        project_id: projectId,
        query: z.string().optional().describe("Words to look for. Leave empty to list all skills."),
        top_k: z.number().int().positive().max(1000).optional().describe("Maximum results. Defaults to 20 (all when the query is empty)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("skills_search", args),
  )
  server.registerTool(
    "llm_wiki_skill_get",
    {
      description: "Read one skill: its SKILL.md instructions and the list of its other files (references, scripts, assets). Follow the instructions.",
      inputSchema: z.object({ project_id: projectId, id: z.string().describe("Skill id from llm_wiki_skills_search, for example seo-audit.") }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("skill_get", args),
  )
  server.registerTool(
    "llm_wiki_skill_file",
    {
      description: "Read one file inside a skill folder, such as a reference or a script SKILL.md points to. Binary files come back as base64.",
      inputSchema: z.object({
        project_id: projectId,
        id: z.string().describe("Skill id."),
        path: z.string().describe("Path inside the skill folder, as listed by llm_wiki_skill_get, for example references/checklist.md."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("skill_file", args),
  )
  server.registerTool(
    "llm_wiki_skill_folder",
    {
      description: "Get every file of a skill at once (SKILL.md first), to copy a skill that ships scripts or references to your own computer. Text comes as utf-8, other files as base64. Big skills come in parts: call again with next_offset.",
      inputSchema: z.object({
        project_id: projectId,
        id: z.string().describe("Skill id, for example seo-audit or design:design-system."),
        offset: z.number().int().min(0).optional().describe("Where to continue: the next_offset of the previous answer. Defaults to 0."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => run("skill_folder", args),
  )
  server.registerTool(
    "llm_wiki_write_page",
    {
      description: "Create or explicitly overwrite one Markdown page under wiki/. Success is returned only after the stored bytes are read back and match.",
      inputSchema: z.object({
        project_id: projectId,
        path: z.string().describe("Project-relative Markdown path under wiki/, for example wiki/concepts/example.md."),
        content: z.string().describe("Exact UTF-8 page content to store."),
        allow_overwrite: z.boolean().optional().describe("Defaults to false. Must be true to replace an existing page."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (args) => run("write_page", args),
  )
  return server
}

// One handler per isolate (building it logs a notice each time); it still
// makes a fresh server per request, with that request's granted scopes.
const handlers = new WeakMap<Env, ReturnType<typeof createMcpHandler>>()

function handlerFor(env: Env): ReturnType<typeof createMcpHandler> {
  let h = handlers.get(env)
  if (!h) {
    h = createMcpHandler(({ authInfo }) => buildServer(env, authInfo?.scopes ?? []), {
      responseMode: "json",
      maxRequestBodySize: 4 * 1024 * 1024,
    })
    handlers.set(env, h)
  }
  return h
}

export const mcpApi = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const auth = (ctx as ExecutionContext & { auth?: Scoped }).auth
    const scopes = Array.isArray(auth?.scope) ? auth.scope.filter((s): s is string => typeof s === "string") : []
    return handlerFor(env).fetch(request, { authInfo: { token: "", clientId: "", scopes } })
  },
}
