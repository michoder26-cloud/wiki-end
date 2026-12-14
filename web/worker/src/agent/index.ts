// The three server commands of the chat agent (web/design/AGENT-CONTRACT.md):
// agent_list_skills, agent_load_skills, agent_tool. The loop itself runs in
// the browser (web/shim/agent/); these run here, next to the files.
import { vpath } from "../commands/fs"
import { str, strArray, type Args } from "../commands/args"
import { listAvailableSkills, loadProjectSkills } from "./skills"
import { runAgentTool, type AgentToolContext } from "./tools"
import type { Input } from "./text"

const projectOf = (args: Args, op: string) => vpath(str(args, "projectPath", op), op)

export function agentListSkills(ctx: AgentToolContext, args: Args) {
  return listAvailableSkills(ctx.vfs, projectOf(args, "agent_list_skills"))
}

export function agentLoadSkills(ctx: AgentToolContext, args: Args) {
  const project = projectOf(args, "agent_load_skills")
  return loadProjectSkills(ctx.vfs, project, strArray(args, "ids", "agent_load_skills"))
}

export function agentTool(ctx: AgentToolContext, args: Args) {
  const project = projectOf(args, "agent_tool")
  const tool = str(args, "tool", "agent_tool")
  const raw = args.input
  // Rust reads fields with Value::get, which finds nothing on a non-object.
  const input: Input = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Input) : {}
  const skillIds = args.skillIds === undefined || args.skillIds === null ? [] : strArray(args, "skillIds", "agent_tool")
  return runAgentTool(ctx, project, tool, input, skillIds, args.embeddingConfig)
}
