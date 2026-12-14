# Chat agent in the web build: the split and the contract (2026-12-14)

Background: `research/agent.md` (the whole Rust agent), `PARITY-PLAN.md` step 3.

## The split
- **Browser** (`web/shim/agent/`): the port of `src-tauri/src/agent/runtime.rs` (the loop, prompts verbatim, budgets, action parser, de-duplication, forced final, iteration-limit answer, `user.ask` sanitiser, observation rendering, permissions), `context.rs` (prompt building and trimming), `router.rs`, `events.rs`, `cancel.rs`, plus the commands the chat panel calls: `agent_start_turn_stream`, `agent_start_turn`, `agent_cancel_turn`. LLM calls go through `streamChat` from `src/lib/llm-client.ts` (reasoning off, max tokens 8192 or 16384 with skills), with the tokens collected into one string. Events go out on the shim's local bus as `emit("agent-event", {sessionId, runId, event})`. Overview, schema and the user's selected context files are read with `invoke("read_file", …)` (so PDF/Office extraction applies). Web search through `invoke("web_search", …)` with the browser's `searchApiConfig`. The backend session store (`.llm-wiki/agent-sessions/<id>.json`, last 40 messages) through `read_file`/`write_file`.
- **Durable Object** (`web/worker/src/agent/`): the port of the tool bodies in `src-tauri/src/agent/tools.rs`, `skills.rs`, and the `skill.read_file` resolution from `runtime.rs` (about lines 2498-2768). These scan many files, so they run where the files are.

## Server commands (new entries in `web/worker/src/commands/index.ts`)
1. `agent_list_skills {projectPath}` → `AvailableAgentSkill[]` (`{id, name, description, source: "project"}`), from `<projectPath>/.llm-wiki/skills` only. Same file rules as `skills.rs` (`<id>.md` or `<id>/SKILL.md`, case-insensitive, ≤8 folders deep, hidden folders and `node_modules` skipped, ≤64,000 bytes, frontmatter `name` defaulting to the id, `description` required, body not empty, first match wins).
2. `agent_load_skills {projectPath, ids: string[]}` → `AgentSkill[]` in the given order, unknown ids skipped: `{id, name, description, source: "project", location, root, body}` where `location` is the skill file's virtual path and `root` its folder (`<projectPath>/.llm-wiki/skills` for `<id>.md`, the skill's own folder for `<id>/SKILL.md`). `body` is the main skill file content as Rust loads it.
3. `agent_tool {projectPath, tool, input, skillIds?: string[]}` → the JSON value the Rust tool returns (same field names and shapes, so the browser renders observations exactly as `runtime.rs` does), or rejects with the Rust error string. Tools:
   - `wiki.search {query, topK, includeContent}`: uses the existing `searchProject` port (`web/worker/src/wiki/search.ts`), then the knowledge-context enrichment (wiki scan + file history `latestVersion`).
   - `wiki.read_page {path}` → `{path, content, knowledgeContext}`.
   - `source.search {query, topK}`.
   - `graph.search {query, topK}`.
   - `wiki.write_page {path, content, allowOverwrite}`: with file history (`baseline` before, `agent` after, through `web/worker/src/history.ts`) and the change log.
   - `workspace.write_file` / `workspace.append_file {path, content}` → `{path, bytes, existedBefore, previousContent?}` (previousContent capped at 512 KB as in Rust).
   - `skill.read_file {skill?, path}` with `skillIds` = the turn's active skills.
   Unknown tools reject with a clear string. `shell.exec`, `anytxt.search`, `web.search` and `deep_research.run` are not server tools (the browser handles or refuses them).

Paths: the project is a virtual path such as `/projects/wiki`; the agent workspace is `<projectPath>/agent-workspace`. Prompts show virtual paths where Rust shows absolute OS paths.

## Cannot exist on the web (the browser loop refuses them the way the desktop refuses a forbidden tool)
- `shell.exec`: observation "shell.exec is not available in the web version: there is no shell. Write files with workspace.write_file instead." It must not produce "approval required", so no Approve button appears.
- `anytxt.search`: AnyTXT is a program on the owner's computer; refused with a clear observation unless step 7 of the plan adds a browser-direct call.
