# Desktop chat agent: the contract to port (research 2026-12-14)

Source: a read-only survey of `src-tauri/src/agent/*` (RT = runtime.rs, TL = tools.rs) and `src/components/chat/chat-panel.tsx`. Line numbers refer to upstream v0.6.13.

## Findings that shape the port
- No real token streaming: with an HTTP LLM every turn runs `run_agent_loop` (RT:244-265); each LLM call is non-streaming (`generate_text`, RT:1492). The answer arrives as one `messageDelta`.
- No native tool calling: the model replies with compact JSON actions in plain text, parsed by the runtime (RT:3076).
- Search, embedding and AnyTXT settings come from desktop `app-state.json`, not from the request. In the web build they live in the browser (localStorage). `llmConfig` (with `apiKey`) is in the invoke args.

## Commands
- `agent_start_turn_stream {projectId, llmConfig?, request}` → sessionId string at once; the turn runs in the background and reports through events. Empty sessionId/runId get `ui_<uuid>`/`run_<uuid>`. Empty history with `historyExplicit` false loads the last 12 stored messages. With `persistSession` (default true) the turn is appended to the session store.
- `agent_start_turn` (same args) → the whole `AgentChatResponse`, no events. Used only by the CLI providers as a retrieval preflight (`persistSession:false, allowEmptyRetrieval:true`).
- `agent_cancel_turn {projectId, sessionId, runId?}` → boolean.
- `agent_list_skills {projectPath}` → `{id, name, description, source: "project"|"claude"|"codex"|"agents"}[]`.

`AgentChatRequest`: `message` (required, trimmed, not empty), `sessionId?`, `runId?`, `mode: fast|standard|deep|local_first` (default standard), `retrievalMode: standard|smart|faithful`, `tools {wiki=true, web=false, anytxt=false}`, `topK?`, `includeContent?`, `history [{role, content}]`, `historyExplicit`, `skills: string[]`, `skillMode: auto|explicit` (default explicit), `contextFiles: string[]`, `approvedShellCommands: string[]`, `shellCommand?`, `images [{mediaType, dataBase64}]`, `stream?` (ignored), `allowEmptyRetrieval` (default false), `persistSession` (default true). The UI sends topK 8/5 (deep/other), includeContent only in deep, `tools.wiki: true`, `historyExplicit: true`, and in auto skill mode all enabled skill ids.

`AgentChatResponse`: `{ok, projectId, sessionId, mode, message, references: AgentReference[], toolEvents: {tool, status: started|completed|failed|available, detail?}[], events?, userInputRequest?, usage?: {promptChars, completionChars, referenceCount, toolEventCount}}`. `AgentReference = {title, path, kind: wiki|graph|source|web|anytxt|workspace, snippet?, score?, knowledgeContext?: {relatedTo?, tags?, outgoingLinks?, backlinks?, linkCount, latestVersion?: {timestamp, author, tool}}}`.

## Events
Tauri event `"agent-event"`, payload `{sessionId, runId, event}`; after an Err one more `{type:"error", message}`. The UI listens before it invokes and filters on sessionId and runId; idle timeout 8 min (15 with skills or deep), reset by every event.

| type | fields |
|---|---|
| agentStart | `session_id` (snake_case) |
| turnStart | `mode` |
| toolStart | `tool`, `input?` |
| toolEnd | `tool`, `output?` ("failed: …" = failed; "approval required: <cmd>" = Approve button; "rejected: …" shown as completed) |
| referenceAdded | `reference` |
| fileChanged | `path` (project-relative), `tool`, `existedBefore`, `previousContent?` (512 KB cap) |
| messageDelta | `text` |
| error | `message` |
| userInputRequired | `request {requestId, title, description?, fields: [{id, type: single|multi|text|textarea|confirm, label, description?, placeholder?, options?: [{label, value, description?, recommended?}], defaultValue?}]}` |
| done | `session_id` |

Order: agentStart, turnStart, [toolEnd skills.load "N skill(s) available/selected"], [toolEnd context.attach "X of Y selected file(s) attached"], per step toolStart → referenceAdded/fileChanged → toolEnd, one messageDelta, done. A `user.ask` turn: userInputRequired then done, no messageDelta.

Cancel: per run flag checked between steps; LLM and tool calls race the flag. A cancelled turn ends with error "Agent turn cancelled". The UI's Stop bumps its run id, calls `agent_cancel_turn` and resets.

## The loop (RT:1294-1855)
- LLM settings: reasoning off, max_tokens 8192 (16384 with any skills).
- Project context: `overview.md` else `wiki/overview.md` (8,000 chars) and `schema.md` else `wiki/schema.md` (6,000 chars); dropped in faithful mode. `purpose.md` and `index.md` are not used.
- Context files: at most 8, project-relative, no dot segments, read with `read_file` (extraction applies, images become a placeholder), 8,000 chars each, 24,000 total.
- Pre-steps: an approved/workspace-only `shellCommand` runs first; faithful mode with tools.wiki runs `source.search(message)` first.
- Budgets (steps / retrieval steps):

| | fast | standard, local_first | deep |
|---|---|---|---|
| steps | 4 | 8 | 12 |
| steps with explicit skills | 8 | 16 | 20 |
| retrieval, standard mode | 2 | 4 | 8 (+4 explicit skills) |
| retrieval, smart | 3 | 4 | 6 |
| retrieval, faithful | 2 | 3 | 5 |

  Retrieval tools: wiki.search, wiki.read_page, source.search, graph.search, web.search, anytxt.search.
- Each step: build context (system: intro, tool policy, router hint, generated-file policy for `<project>/agent-workspace`, overview, schema, skills; user: last 12 history messages collapsed to 12,000 chars, selected files as `<file path="…">` XML-escaped, numbered "Retrieved project context" up to 24,000 chars, "Retrieval summary", "Latest user request"); trim to `maxContextSize` chars clamped 8,000-400,000; add the protocol text (loop system RT:2915-2951, loop user RT:3014-3074 with available tools, observations, "step N of M" and a "nearly exhausted" note at ≤2 left; final-step variants RT:2953-2973); call the LLM (images only on step 0); parse the action (JSON, else outermost `{…}`, else invalid_tool_json; a bare tool name in `action` becomes a tool action; ask aliases become `user.ask`).
- Acting: forced final when the retrieval budget is used up or flagged (answer, else raw text, else a list of references); invalid JSON → rejection observation; `final` → `answer` or raw text; other non-tool action → raw text; `user.ask` → sanitise (≤12 fields, ≤8 options, 400-char texts without `<>` and control chars, unique ids, invalid types dropped, choice fields without options dropped), emit userInputRequired + done, stop; retrieval tools → signature of tool + input (smart/faithful: lowercased, punctuation collapsed); a repeat is rejected ("duplicate retrieval skipped…") and forces the final step; smart mode: two retrievals in a row without new evidence force the final step.
- Observations trimmed to 8,000 chars; references de-duplicated by kind + path; out of steps → an answer listing workspace files written.
- Permissions: faithful refuses wiki.search, read_page, graph, web, anytxt; wiki/source/graph need tools.wiki, web needs tools.web, anytxt needs tools.anytxt; deep_research.run always rejected.
- Router: keyword labels only; adds a "Router hint" line and web/AnyTXT lines to the system prompt.

## Tools (topK = action.topK ?? request.topK ?? 5, clamped 1-10)
- `wiki.search {query, topK, includeContent}`: search_project (token, vector, graph); kind graph if graphRelatedTo is non-empty, else wiki; knowledgeContext from a wiki scan plus file history; observation "N result(s), M new, mode=…, tokenHits=…, vectorHits=…, graphHits=…".
- `wiki.read_page {path}`: under wiki/, no hidden segments, ≤2 MB; observation "read <path>\n" + 4,000 chars + knowledgeContext JSON (2,000); no reference.
- `source.search {query, topK}`: walk raw/sources/** (no hidden, ≤10,000 files); text extensions read directly, Office/PDF/e-book from the `.cache/<name>.txt`; whole query first, then terms of 2+ chars minus stop-words; 500-char snippet; kind source, title = file name.
- `graph.search {query, topK}`: scan wiki/**/*.md; seeds contain the query or a term (split on whitespace and , ， ; ； : ： / |) in "title path content"; results = seeds + direct [[wikilink]] neighbours (resolved by stem, title, path, wiki-relative path, lowercased, spaces → -); score 10000 seed / 5000 neighbour + link count; snippet "matched entity|direct neighbor; N related link(s)".
- `wiki.write_page {path, content, allowOverwrite=false}`: wiki/**.md, portable names, ≤2 MB, create-only unless allowed, atomic, read back, file history (baseline + agent); reference kind wiki, title from `title:` or first `# ` or stem; snippet first 12 lines/500 chars; fileChanged; "wrote <path>".
- `workspace.write_file` / `workspace.append_file {path, content}`: under agent-workspace/, not wiki/ or raw/, ≤2 MB; output {path, bytes, existedBefore, previousContent?}; fileChanged; workspace reference "Generated file written/updated by Agent (N bytes)."; advertised only with skills.
- `skill.read_file {skill?, path}`: inside an active skill's folder, ≤256 KB, UTF-8; observation "read <skill>:<path>\n" + 4,000 chars.
- `shell.exec`: local process; cannot exist on the web.
- `web.search {query, topK}`: providers firecrawl, searxng, tavily, ollama, brave, bocha, serpapi (request shapes in the survey); 30 s timeout; kind web, path = URL.
- `anytxt.search`: a local desktop service at 127.0.0.1:9920; cannot exist on the web.

Skills: roots `<project>/.llm-wiki/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills`; `<id>.md` or `<id>/SKILL.md`, ≤8 folders deep, ≤64,000 bytes, frontmatter `name` (default id) and `description` (required), non-empty body. Auto mode: `<available_skills>` index (≤48 skills, 12,000 chars). Explicit: full instructions in `<skill name location>`, 18,000 chars total. With any skills the prompt also offers skill.read_file, user.ask, workspace.*, shell.exec. Images: ≤5, png/jpeg/webp/gif, ≤7 MB base64 each.

## Providers (provider.rs)
One system string + one user message per call. OpenAI-compatible (openai, ollama `{base}/v1/chat/completions`, custom `{endpoint}/chat/completions`, azure deployments with api-version 2024-10-21), Anthropic messages (anthropic, minimax, custom with apiMode anthropic_messages; `anthropic-version: 2023-06-01`; x-api-key or Bearer for MiniMax/DashScope/Xiaomi/Kimi/Moonshot), Google generateContent. Reasoning off. Errors "LLM HTTP <status>: <body 800 chars>"; an empty reply is an error. The browser already speaks all of these in `src/lib/llm-providers.ts` / `llm-client.ts`.

## Storage
Backend session store `.llm-wiki/agent-sessions/<id>.json` (last 40 messages) is write-only for the chat panel (it always sends history). The UI's own chats are `.llm-wiki/chats/<convId>.json` via ported fs commands.

## Cannot exist on the web
shell.exec, anytxt.search, home-folder skill roots, OS paths, the desktop proxy. Size: essential chat ≈1,500-2,000 lines of TypeScript.
