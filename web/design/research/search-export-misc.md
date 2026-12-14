# Vector search, embeddings, web search, AnyTXT, archives, small commands (research 2026-12-14)

Source: a read-only survey of `src-tauri/src/commands/{vectorstore.rs,page_embedding.rs,search.rs,external_search.rs,project_maintenance.rs,claude_cli.rs,codex_cli.rs}`, `src-tauri/src/{lib.rs,proxy.rs}`, `src-tauri/src/agent/tools.rs` and the TS callers. Line numbers refer to upstream v0.6.13.

## How a missing command fails today
The Worker answers `{ok:false, error:"The command '<cmd>' is not available in the web version of wiki-end."}` (store.ts). Only `set_close_behavior`, `open_project_folder`, `open_path_in_project` are answered in the browser. There is no outbound proxy; browser fetch is subject to CORS.

## Vector store (vectorstore.rs)
- LanceDB at `<project>/.llm-wiki/lancedb`, table `wiki_chunks_v2`, one row per chunk: `chunk_id = "${page_id}#${chunk_index}"` (built server-side), `page_id`, `chunk_index` u32, `chunk_text`, `heading_path`, `vector` f32[dim]. Dimension set by the first batch; mixed dims in one batch → `Chunk #N has embedding dim X but batch dim is Y`; another dim later fails (re-index all drops first). No ANN index (flat scan). Score `1/(1+_distance)` (LanceDB default L2); only ranks and the max-plus-tail formula use scores, so cosine on unit vectors ranks the same.
- page_id: not empty, ≤256 chars, no control chars, `\`, `'`, `"`, nor U+00AD, U+061C, U+200B–200F, U+2028–202E, U+2060–206F, U+FEFF, U+FFF9–FFFB, U+E0000–E007F. Errors `Invalid page_id: empty or too long`, `Invalid page_id: contains disallowed character {c:?}: {id}`. Ids look like `concepts/foo`.
- Commands (top-level args camelCase, chunk objects snake_case):
  - `vector_upsert_chunks {projectPath, pageId, chunks: [{chunk_index, chunk_text, heading_path, embedding}]}` → null. Empty chunks: no-op (does not clear). Else atomically replace the page's rows. Side effect: delete `.llm-wiki/embedding-revisions/<sha256(page_id)>.revision`.
  - `vector_search_chunks {projectPath, queryEmbedding, topK}` → `[{chunk_id, page_id, chunk_index, chunk_text, heading_path, score}]`, nearest first; `[]` without table.
  - `vector_delete_page {projectPath, pageId}` → null (validates id). `vector_count_chunks {projectPath}` → number. `vector_clear_chunks {projectPath}` → drop table.
  - `vector_optimize_chunks`, `vector_drop_legacy` → null no-ops on the web; `vector_legacy_row_count` → 0.
- Chunking is TypeScript (`src/lib/text-chunker.ts`, `src/lib/embedding.ts`): embedded text = title + headingPath + chunk text. `embedAllPages` with clearExisting embeds everything first, then clears, then upserts page by page.
- Search ranking (search.rs, production path through `search_project`): Rust embeds the query (`fetch_embedding_with_retry`, failures skip vectors quietly); asks `max(topK*3, 30)` chunks with `topK = max(limit, 10)`; page score = `top + min(0.3·Σrest, max(0, 1−top))`; vector-only pages are added (title from content, snippet `heading: first 160 chars…`, `vectorScore`); RRF fusion `Σ 1/(60+rank)` only when vectorHits > 0; graph blending keeps 15–30% of slots; mode keyword | vector | hybrid. The worker port `web/worker/src/wiki/search.ts` has these branches removed (vectorHits always 0); the rust oracle lists `materialize_vector_only_results`, `build_vector_snippet`, `vector_page_id`.
- Today on the web: counts show 0, ingest/deep research/page delete fail quietly, Re-index all shows an error; edge bug: with no content pages the reindex stays "running 0/0" (upstream bug at embedding.ts:631).
- Free-plan cost: one row write per chunk; a 2,000-page wiki ≈ 10k writes per full re-index. Vector as Float32 BLOB.

## embedding_fetch / embedding_fetch_batch (search.rs)
- `embedding_fetch {text, cfg, maxRetries?=3}` → f32[]; `embedding_fetch_batch {texts (1..64), cfg}` → f32[][]. cfg: `enabled, endpoint, apiKey, model, outputDimensionality?, extraHeaders?, maxChunkChars?, overlapChunkChars?` (TS also sends concurrency, batchSize).
- POST, 8 s timeout. Headers: Content-Type JSON; `Origin: http://localhost` for local/private hosts; `Authorization: Bearer` or Google `x-goog-api-key` (none if key empty); extra headers only valid tokens and not authorization/content-type/host/content-length/origin/x-goog-api-key.
- Variants: OpenAI-compatible (endpoint as is; `{model, input}`; `data[0].embedding`); Google (endpoint contains generativelanguage.googleapis.com or `:embedcontent`; URL normalised to `:embedContent`; `{model:"models/<m>", content:{parts:[{text}]}, output_dimensionality?}`; `embedding.values`); Volcengine/Doubao (`/embeddings` appended); Doubao vision (`/embeddings/multimodal`, `{model, encoding_format:"float", input:[{type:"text",text}]}`, `data.embedding`).
- Validation: finite, non-empty; batch `data[]` length = inputs, sorted by `index`, no duplicates/out of range/mixed dims.
- Oversize retry (single only): HTTP 413 or body mentioning too long / maximum context / max_tokens / max tokens / context length / token limit / exceeds / input length → halve the text (char boundary) up to maxRetries while >64 bytes; final `Endpoint rejected input even at N chars. Lower Settings -> Embedding -> Max Chunk Chars. <msg>`.
- Errors: `Embedding API HTTP {status}: {200 chars}` (batch: `Embedding batch API HTTP …`), `Embedding request failed: …`, `Embedding response parse failed: …`, `Embedding response missing vector`, `Embedding batch must contain between 1 and 64 inputs`, `This embedding provider does not use the OpenAI-compatible batch format`.
- A server-side fetch avoids CORS but cannot reach the owner's localhost servers (LM Studio, Ollama).

## web_search (external_search.rs, tools.rs)
- `{query, config (resolved), maxResults?=10}` → `[{title, url, snippet, source (host without www., else "web")}]`; empty urls dropped; empty query → []. Errors `Web search provider is not configured.`, `Web search provider '<x>' is not supported by the Rust Agent yet`.
- Config `{provider, apiKey, ollamaUrl?, searXngUrl?, searXngCategories?, serpApiEngine?, providerConfigs?}`; count clamped 1–20 (Bocha 1–50); 30 s timeout.
- Providers: Tavily `POST https://api.tavily.com/search {api_key, query, max_results, search_depth:"advanced", include_answer:false}` → results[]; SerpApi `GET https://serpapi.com/search?engine=&q=&api_key=&num=` → first of organic/news/images/video(s)/shopping_results; SearXNG `GET <url>/search?q=&format=json&categories=` (https:// added, /search appended); Ollama `POST {ollamaUrl or https://ollama.com}/api/web_search` Bearer `{query, max_results}`; Brave `GET https://api.search.brave.com/res/v1/web/search?q=&count=` header X-Subscription-Token → web.results[] (message as error); Bocha `POST https://api.bocha.cn/v1/web-search` Bearer `{query, freshness:"noLimit", summary:true, count}` → data.webPages.value[] (code != 200 error); Firecrawl `POST {base or https://api.firecrawl.dev}/v2/search` optional Bearer `{query, limit}` → data|results (nested web/results/items), success:false error.
- Item normalisation: title `title|metadata.title|"Untitled"`; url `url|link|metadata.sourceURL|metadata.url|original|thumbnail`; snippet `snippet|content|description|metadata.description|summary|markdown`. Errors `<Provider> search failed (<status>): <300 chars>`, `<Provider> returned invalid JSON: …`. Query encoded with spaces as `+`.
- Callers: settings Test button, deep research.

## anytxt_search
AnyTXT Searcher is a local desktop indexer (JSON-RPC at http://127.0.0.1:9920); results are local file:// paths. A Worker can never reach it; a browser would need CORS and private-network permission. Off by default.

## export_project_archive / import_project_archive (project_maintenance.rs)
- ZIP (Deflated), project-relative `/` paths, explicit `dir/` entries; includes everything incl. `.llm-wiki/`; excludes only symlinks.
- Export `{projectPath, destination}` → null; destination must be outside the project.
- Import `{archivePath, destination}` → destination path; rejects >100,000 entries, symlinks, unsafe paths (`Unsafe archive path: …`), >4 GiB expanded, missing `wiki/index.md` (`Archive is not an LLM Wiki project (wiki/index.md is missing)`), non-empty destination (`Import destination must be empty`).
- UI: export uses `save({defaultPath: "<name>.llmwiki.zip"})` (web returns an /uploads path, nothing downloads yet); import uses `open()` (uploads to /uploads, 25 MB per file) then a folder prompt, then openProject.

## Small desktop-only commands
- `set_proxy_env {config}` → summary string ("disabled"); web: no-op.
- `set_close_behavior`: already a browser no-op.
- `mcp_server_entry_path`: finds the bundled stdio MCP server; web replacement is the remote `/mcp` address.
- `claude_cli_*`, `codex_cli_*`: run local binaries; cannot exist on the web. detect returns `{installed, version, path, error}` and never rejects.
