# wiki-end phase 1: test evidence

This lists what was verified, with the command that ran. Nothing here is a claim without a run behind it. Dates are 2026-12-13 to 2026-12-14.

No checkpoint commits were made: the owner asked that nothing is committed without approval, so this file keeps the red/green record instead.

## User journeys
1. As the owner, I open my wiki address, sign in with my password, and use the same llm_wiki app as on the desktop.
2. As the owner, I edit a page and it is saved on my own Cloudflare account.
3. As the owner, I search the wiki and see the knowledge graph.
4. As the owner, I connect Claude over MCP, approve read or read-and-write access, and Claude can read, search and write pages.
5. As the owner, a page Claude writes appears in my open browser tab without reloading.
6. As a stranger or a hostile web page, I cannot read or change the wiki.

## Commands
| What | Command | Result (last run 2026-12-14) |
|---|---|---|
| Server tests in workerd (real SQLite Durable Object) | `npx vitest run --config vitest.worker.config.ts` | 8 files, 119 tests, all pass |
| Whole app suite, incl. upstream tests, web shims and wiki ports | `npx vitest run --exclude='**/*.real-llm.test.ts' --exclude='**/mcp-server/**'` | 155 files, 2267 tests, all pass (upstream baseline before this work: 2063) |
| Server types | `npx tsc -p web/worker/tsconfig.json` | no errors |
| Shim types | `npx tsc -p web/shim` | no errors |
| Web build | `npx vite build --mode web` | builds to `dist-web` and writes `dist-web/_headers` |

## Red then green
Every new behaviour got a failing test first, run before the code existed:
- Port guard (`web/shim/local-ports.test.ts`): red with "Cannot find module './local-ports'", then green.
- Change journal, server (`web/worker/test/changes.worker.test.ts`): 3 of 3 red before `changes.ts` existed, then green.
- Change watcher, tab (`web/shim/remote-changes.test.ts`): red with "Cannot find module", then green.
- Earlier modules (vfs, fs/project/history commands, wiki ports, auth, OAuth consent, MCP tools) followed the same order; their tests are in `web/worker/test/` and `web/worker/test/unit/`.

## Independent review (2026-12-14)
A separate reviewer (skills: scrutinize, security-review) read the code cold. No blockers. Every finding was checked against the code before fixing; one was wrong (the DO row limit is 8 MB, per Cloudflare's limits page, as DESIGN.md says). Fixed, each with a failing test first:
- Strangers could use up the 1,000 daily KV writes: `/authorize` looked the client up before checking the sign-in, client registration was unlimited, metadata documents were copied into KV. Now sign-in comes first, registration is limited (5 per network per hour, 30 per day), failed token requests are limited (30 per network per hour), and no metadata copies are kept.
- Anyone could lock the owner out by filling the total sign-in limit. Now a browser that signed in before gets a signed device cookie with its own limit, outside the total; IPv6 addresses count by /64.
- The consent page ticked write access even when the app asked only to read. Now only when asked.
- `/api/invoke` parsed big JSON in the Worker (10 ms CPU). Now the body streams to the DO, which parses and answers.
- Bodies without Content-Length were read whole before the size check. Now every body is read with a byte cap.
- The change journal could drop changes silently, missed changes with Source Watch off, and one hung check stopped all later ones. Now there is a `gap` flag with a full refresh, the watcher follows the app's open project, and checks time out after 20 s.
- The app page had no security headers. Now `_headers` (script-src 'self', frame-ancestors 'none', and more).
- `openUrl` opened any scheme. Now only http, https, mailto and tel, like Tauri.
- HTML files could not be previewed and video could not seek. Now HTML is served into a sandbox with an opaque origin, and byte ranges work.
- Smaller: path errors come back as plain strings like Rust; `since` must be a real number; the MCP handler is built once per isolate (no notice per request); the graph tool's link lookup is a map, not a list scan.

## Mutation checks (a test must fail when the code is broken on purpose)
| Mutation | Caught by |
|---|---|
| History: skip the write, wrong agent, wrong order (M1 to M3) | history.worker.test.ts |
| MCP: write without `wiki:write`, write outside `wiki/`, overwrite without `allow_overwrite`, read a hidden folder (M1 to M4) | mcp.worker.test.ts (the hidden-folder case needed an extra test, added) |
| UTF-8 BOM dropped when reading | fs-commands.worker.test.ts |
| Journal: every write marked "created" | changes.worker.test.ts |
| Journal: project filter removed | changes.worker.test.ts |
| Journal: cursor `>` changed to `>=` | changes.worker.test.ts (first survived; test "the cursor excludes the change it points at" added, now caught) |
| Tab watcher: cursor not advanced | remote-changes.test.ts |
| Tab watcher: polls while the tab is hidden | remote-changes.test.ts |
| Port guard: "own computer only" check removed | local-ports.test.ts (first survived; plain-http outside addresses added, now caught) |
| Known device no longer exempt from the total | abuse.worker.test.ts |
| Device failures counted in the total | abuse.worker.test.ts (first survived; store-level test added, now caught) |
| IPv6 not grouped by /64 | abuse.worker.test.ts |
| Failed token requests not recorded | abuse.worker.test.ts |
| Registration limit removed | abuse.worker.test.ts |
| Write access always ticked | mcp.worker.test.ts |
| Every MCP request given full scopes | mcp.worker.test.ts |
| Web flag always on (desktop would get web-only screens) | wiki-end-web.test.ts (a first, weaker mutant kept the "is it defined" check and changed nothing; the real one is caught) |
| CORS hint shown on the desktop too | wiki-end-web.test.ts |
| Sign-out leaves the page even when the server refused | wiki-end-web.test.ts |
| Sign-out leaves the page when offline | wiki-end-web.test.ts |

## Browser, end to end (local `wrangler dev`, Chrome in the app's browser pane)
- Not signed in: the app sends you to `/login`. Wrong password: 401 "Wrong password." Right password: the app opens.
- First visit creates the project "wiki" and shows its Overview.
- Edit in the raw Markdown editor: auto-save, and the server copy holds the new line (read back through `read_file`).
- Search "browser test": finds the edited page and highlights the words.
- Graph: two linked pages show as two nodes with one link.
- An MCP client script (dynamic client registration, PKCE, consent, token, `tools/call llm_wiki_write_page`) wrote a page; the open tab showed it within one 30 s check, without reloading.
- Sign-out: `/logout`, then `/api/invoke` answers 401 and `/api/session` says not signed in.
- After the port guard, the network log has no requests to `127.0.0.1:19827`.
- After the review fixes (fresh build and server): the app page carries the new CSP and the console is clean; a page with KaTeX math and a Mermaid diagram renders; Claude (over real OAuth) overwrote the page that was open on screen, and the tab showed the new text within one check, without reloading.
- HTML preview: the server answers 200, `text/html`, with `sandbox allow-scripts` and no `allow-same-origin`, and a frame of it is opaque to the app. The preview itself could not be seen in the app's built-in browser, which refuses every frame that has a `sandbox` attribute (`ERR_BLOCKED_BY_CLIENT`, before any request is made). Then checked in a real Chrome (headless, driven over its debugging port, fresh profile): the preview shows the page, its script runs with origin `null`, cannot read the cookie, and its call to `/api/session` is refused by `connect-src 'none'`.
- Web-only screens (fresh build, real Chrome and the app's browser): a Sign out button at the bottom of the side bar signs out and opens the sign-in page; afterwards `/` sends you to sign-in again. The clip-server dot and the desktop update card are gone, no update check runs, and the console shows no errors.

## Known gaps
- AI providers: 8 of 10 accept browser calls (preflight only, no real answer with a key; table in DESIGN.md). Zhipu (GLM) and MiniMax refuse, so in the web build the AI request error now adds a CORS hint. Local AI servers (Ollama, LM Studio) not tested.
- The sign-out button has English, Italian, Russian and Chinese labels (upstream has no Thai). The CORS hint is English only, like upstream's network-error message it extends.
- Export ("save as") has no download yet.
- The chat panel does not work: for every provider it calls `agent_start_turn(_stream)` (the desktop agent in Rust), and `claude_cli_*`/`codex_cli_*` for the CLI providers. None of these exist in the web build. Found 2026-12-14 while checking the README.
- Not in the web build yet: PDF/Office/e-book text extraction, vector search (`vector_*`, `embedding_fetch*`), web search and AnyTXT search (so deep research too), project archive export/import. 23 of the 65 commands the app calls have no web version.
- Not yet tried on a real Cloudflare deploy (needs the owner's approval): Deploy button, Durable Object migration, build command.

# Phase 2: desktop feature parity (2026-12-14)

Plan: `PARITY-PLAN.md`. Each piece was built test-first (red, then green), then checked with deliberate mutations: one safety rule broken at a time, confirming a test fails, then restored. Subagent work was rerun and spot-read before merging.

## Journeys
7. As the owner, I chat with my wiki in the app; the agent searches, reads and writes pages like on the desktop.
8. As the owner, I add PDF, Word, Excel, PowerPoint or e-book files and they are read and ingested.
9. As the owner, I search by meaning, search the web, and export or import whole projects.
10. As the owner, a hostile ZIP, document or redirect cannot break out of my project, crash my tab or leak my keys.

## Final runs (HEAD after the MinerU merge and review fixes)
| What | Command | Result |
|---|---|---|
| Server tests in workerd | `npx vitest run --config vitest.worker.config.ts` | 16 files, 246 tests, all pass |
| Whole app suite | `npx vitest run --exclude='**/*.real-llm.test.ts' --exclude='**/mcp-server/**'` | 175 files, 2674 tests, all pass |
| Types | `npm run typecheck`, `npx tsc -p web/worker/tsconfig.json --noEmit`, `npx tsc -p web/shim --noEmit` | no errors |
| Web build | `npx vite build --mode web` | builds |

## Pieces, with red/green and mutations
| Piece | Red | Green | Mutations caught |
|---|---|---|---|
| Browser answers for proxy, CLI, legacy-vector, MCP-path and AnyTXT commands | new tests failed | 24/24 | "not found" wording, legacy count |
| Project export/import (`web/shim/archive.ts`) | 12 failed, then 4 more for the review | 16/16 | original-name check, symlink, empty destination, index-as-file, real byte count per file and per archive, cleanup on failure |
| Web search in the server (`websearch.ts`) | 47 unit + 5 workerd failed | pass | private hosts, redirect re-check, key hiding |
| Chat agent, server tools (`web/worker/src/agent`) | failed | 49 pass | write path rules |
| Chat agent, browser loop (`web/shim/agent`) | failed | 203, then 218 after merge | — |
| Document reading (`web/shim/extract`) | 83 failed (module missing) | 83, then 90 with limits | marker order, error passing, cache-write failure, zip path safety, encrypted OOXML, MOBI DRM, real-size cap, worker fallback rule |
| Vector store and search (`vectors.ts`, `embedding.ts`) | 11 unit + 26 workerd failed | pass | page-id check, project filter (gap found and fixed), count filter, RRF on empty, key hiding, local-address refusal, cache clear on upsert |
| Chat search with vectors | 1 server + 1 loop test failed | pass | dropping vector results |
| MinerU relay (`relay.ts`, `relay-rules.ts`, `web/shim/http.ts`) | 41 workerd + 23 app failed | 41 + 65 pass | 32 mutations, all caught (allow-list, hop re-check, token drop, caps, timeout, sign-in, same-origin) |

## Independent review (2026-12-14)
A separate review (scrutinize + security-review) of 1acbefc..76a1a06 found:
- two major problems: zip bombs in import and in the document readers;
- five minor ones: a `Wiki/` capital-letter path, vector row reads, an unlimited vector topK, the web.search topK, LanceDB files on import;
- one nit.

Fixed: all but two.
- **web.search topK:** not reachable. The LLM's topK is checked as a whole number and clamped to 1–10 in `protocol.ts` before it gets there.
- **The nit:** a dead condition in `source-watch-section.tsx`, left as it is.

## Browser checks (local test server, stand-in AI, no paid calls)
- **Chat:** a turn ran wiki.search, then answered with a reference. The stand-in saw one system message, one user message and max_tokens 8192.
- **Word (.docx):** the text was shown, then cached as `.cache/<name>.txt` plus its `.txt.parser` marker. It was read again after the zip limits were added.
- **PDF:** the ingest read it through the new code. The cache holds `## Page 1` text in the desktop format.
- **MinerU relay:**
  - It refused a look-alike host, a metadata address and a wrong method (403), and GET (405).
  - It reached the real MinerU server with a fake token, which answered "user authenticate failed". The token was not echoed.

## Not verified
- Real AI provider, embedding provider, web-search key or MinerU account: no paid calls were made.
- Export download and import upload in the browser: covered by unit tests only.
- Free-plan CPU time on Cloudflare for big documents, archives and vector scans; nothing is deployed yet.

## Seen, not ours
- In dark mode, the PDF "Text" view shows near-white text on a white box (`src/components/editor/file-preview.tsx:207`). This is upstream code, unchanged here; the desktop app has the same problem.
