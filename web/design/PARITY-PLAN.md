# wiki-end: plan for full LLM Wiki parity (2026-12-14)

The owner's goal: every LLM Wiki desktop feature in the web build, self-hosted on the owner's own Cloudflare account. Research notes: `research/agent.md`, `research/extraction.md`, `research/search-export-misc.md`, `research/cloudflare-limits.md`.

## Where things run, and why
- **The browser does the heavy, CPU-bound and AI work.** The Worker has 10 ms CPU per request; whether a Durable Object on the free plan gets 30 s or 10 ms is not settled by the docs (`research/cloudflare-limits.md`). The browser has no such limit and already calls the AI provider for ingest. So the chat agent loop, document parsing (PDF, Office, e-book) and ZIP building run in the browser, in `web/shim`, registered as browser-side commands (`CLIENT_COMMANDS` in `web/shim/core.ts`), so the upstream UI code stays unchanged.
- **The Durable Object does file scans and storage.** Tools that read many files (graph search, source search, knowledge context, skills listing, vector search) run where the files are, as new `/api/invoke` commands, one round trip each.
- **The Durable Object makes outbound calls that the browser cannot make because of CORS**: embeddings and web search, as on the desktop (Rust proxies them). Network waiting is not CPU time. These calls need the owner's API keys in the request, which go only to the owner's own Worker. Requests to private or local addresses are impossible from Cloudflare (`global_fetch_strictly_public`); the docs say so to the owner.
- **Chat events** stay in the tab: the browser agent emits `agent-event` on the shim's local event bus, exactly the payloads the chat panel already listens for.

## Order (each step: research done → failing tests → code → tests, mutation checks → browser check)
1. **Small parity pieces.** Browser no-ops `set_proxy_env`, `vector_optimize_chunks`, `vector_drop_legacy` (null), `vector_legacy_row_count` (0). `claude_cli_detect`/`codex_cli_detect` answer `{installed:false, error:"…not possible in the web version…"}`; their spawn commands reject with a clear message. `mcp_server_entry_path` rejects with a message naming the remote `<origin>/mcp` address.
2. **Web search** (`web_search`, DO outbound fetch, 7 providers). Unlocks the provider Test button, deep research, and the chat's `web.search` tool.
3. **Chat agent** (`agent_start_turn_stream`, `agent_start_turn`, `agent_cancel_turn`, `agent_list_skills`): loop in the browser (port of runtime.rs: prompts verbatim, budgets, JSON action parser, de-duplication, forced final, user.ask sanitiser, cancel). LLM calls through the existing browser client (`streamChat`, reasoning off). Tools through a new DO command `agent_tool` (wiki.search via search_project, wiki.read_page, source.search, graph.search, wiki.write_page with file history, workspace.write_file/append_file, skill.read_file). `web.search` through step 2. `shell.exec` and `anytxt.search` are always refused with a clear observation. Skills from `<project>/.llm-wiki/skills` only.
4. **Document reading** (PDF, DOCX, DOC, PPTX, XLSX/XLS/ODS, ODT/ODP, EPUB, MOBI, RTF): extractors in the browser, wrapping `read_file` and `preprocess_file`: server first (cache hit), else download bytes, extract, write `.cache/<name>.txt` (and the `.txt.parser` marker for Office), return the text. Image extraction commands `extract_and_save_pdf_images_cmd` / `extract_and_save_office_images_cmd` in the browser too. Output follows the Rust formats in `research/extraction.md`.
5. **Vector search**: `embedding_fetch(_batch)` in the DO (outbound), vector store in DO SQLite (`vector_chunks`, Float32 BLOB, cosine), `vector_upsert/search/delete/count/clear`, then the vector branches of `search_project` (query embedding, max-plus-tail page score, vector-only results, RRF, mode).
6. **Project export and import**: ZIP built and read in the browser; export downloads the file; import reads the uploaded ZIP and writes the files, with the Rust safety checks.
7. **AnyTXT**: browser-direct call to the owner's local AnyTXT (it is a program on the owner's computer); clear message when the browser blocks it.
8. **Review and release**: independent review subagent (scrutinize + security-review), full test suites, mutation checks, browser end-to-end, README table and docs updated, then ask the owner before pushing.

## Cannot exist on the web (closest equivalent instead)
- Claude Code / Codex CLI providers: local programs. Equivalent: Claude over MCP.
- shell.exec in chat skills: no local shell. Equivalent: the agent writes files to `agent-workspace/`.
- Web Clipper extension, local API server, watched local folders: local machine features. Equivalent for clipping: later, the extension could post to the Worker (not in this plan).
- Embeddings or AI servers on the owner's own computer: reachable only from the browser, and only if they allow it.

## Rules for every step
- Upstream files stay unchanged unless there is no other way; web-only code lives in `web/`.
- Tests first; each new safeguard gets a mutation check; skills used are named in the report.
- Nothing is pushed or deployed without the owner's OK.

## Progress (2026-12-14)
Commands the app calls that had no web answer (found by scanning every `invoke("…")` in `src/`, 68 commands in all, plus one multi-line call), and who handles each:

| Command(s) | Where | Status |
|---|---|---|
| set_proxy_env, vector_optimize_chunks, vector_drop_legacy, vector_legacy_row_count, claude_cli_*, codex_cli_*, mcp_server_entry_path | browser (`web/shim/core.ts`) | done (28cd6d1) |
| export_project_archive, import_project_archive | browser (`web/shim/archive.ts`) | done (3e24bfb) |
| anytxt_search | browser: clear message, AnyTXT is a program on the owner's computer | done (e7a05d4) |
| web_search | server (`web/worker/src/websearch.ts`) | done (96f987e, merged 98b32e4); not yet tried against a real search service |
| agent_start_turn_stream, agent_start_turn, agent_cancel_turn | browser (`web/shim/agent/`) | done (merged 601ba33); a real chat turn checked in the browser with a local stand-in AI (search, then answer with a reference) |
| agent_list_skills (+ agent_load_skills, agent_tool) | server (`web/worker/src/agent/`) | done (d4b6555, merged 117929f) |
| read_file / preprocess_file for PDF, Office, e-book; extract_and_save_pdf_images_cmd, extract_and_save_office_images_cmd | browser (`web/shim/extract/`, wired in core.ts cac5924) | done (merged 2cd1d43); legacy .doc/.xls/.xlsb/.ppt/.pps/.pot too (cfb.ts + doc/xls/xlsb/ppt.ts, f8fd08d), tested against Office 2016 files |
| vector_upsert_chunks, vector_search_chunks, vector_delete_page, vector_count_chunks, vector_clear_chunks, embedding_fetch, embedding_fetch_batch (+ vector branches of search_project) | server (`web/worker/src/vectors.ts`, `embedding.ts`) | done (merged); chat wiki.search uses it too (d2afedd) |
| Desktop-only settings screens | hidden or replaced on the web (c38b88d); MinerU cloud in the server still to do | done, browser-checked |
| MinerU cloud PDF parsing (src/lib/mineru.ts through the http shim) | server relay `POST /api/relay` (`web/worker/src/relay.ts`, allow-list `relay-rules.ts`) | done (ad63ebc); tested against a fake MinerU only, never the real service (no key, calls cost money); the settings note still says Cloud does not work |

Still open after the current branches:
- (done, ad63ebc) MinerU cloud through the server: mineru.net refuses browser calls (checked 2026-12-14: preflight from another origin gets 403 with no CORS header). The Worker now relays exactly the MinerU addresses; the browser still unpacks the ZIP. Settings note updated (8475d8c). Open: a try with a real MinerU token.
- (done) Chat panel "open generated output directory" button hidden on the web.
- (done) Independent review fixes: zip bombs in import and document readers, `Wiki/` write path, vector cache and topK cap, LanceDB folder skipped on import. See TDD-EVIDENCE.md, phase 2.
- (done, f8fd08d) Legacy binary .doc, .xls, .xlsb, .ppt/.pps/.pot are read in the browser. Not read: headers, footers, footnotes, speaker notes, Excel 95 and Word 95 files.
- Not tested with real paid services (AI, embeddings, web search key, MinerU account) (the app itself is deployed to the owner's Cloudflare since 2026-12-14).
