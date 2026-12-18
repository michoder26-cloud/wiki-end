# LLM Wiki

<p align="center">
  <img src="logo.jpg" width="128" height="128" style="border-radius: 22%;" alt="LLM Wiki Logo">
</p>

<p align="center">
  <strong>A personal knowledge base that builds itself.</strong><br>
  LLM reads your documents, builds a structured wiki, and keeps it current.
</p>

<p align="center">
  <a href="#what-is-this">What is this?</a> •
  <a href="#what-we-changed--added">Features</a> •
  <a href="#tech-stack">Tech Stack</a> •
  <a href="#installation">Installation</a> •
  <a href="#credits">Credits</a> •
  <a href="#license">License</a>
</p>

<p align="center">
  English | <a href="README_CN.md">中文</a> | <a href="README_JA.md">日本語</a> | <a href="README_KO.md">한국어</a>
</p>

---

<p align="center">
  <img src="assets/overview.jpg" width="100%" alt="Overview">
</p>

## wiki-end: this web version

**[LLM Wiki](https://github.com/nashsu/llm_wiki) as a web app that you run in your own Cloudflare account.** You open your wiki in a browser, and Claude reads, searches and writes its pages over MCP.

LLM Wiki is a desktop app by [nashsu](https://github.com/nashsu): you add your documents, an AI turns them into a linked wiki, and the wiki keeps growing as you add more. wiki-end keeps the same screens and puts the storage on Cloudflare, so you can reach your wiki from any browser and connect Claude to it from anywhere.

Everything runs in **your** Cloudflare account and on its free plan. Nobody else's quota is used, and your wiki data stays in your account.

> **Status: early, in daily use.** It runs on its author's own Cloudflare account since 2026-12-14, installed with the steps below from a computer (the Deploy button is not tried yet). Parts that need a paid service (in-app AI, embeddings, web search, MinerU) are built but not yet tried with a real key: see [What is different from the desktop app](#what-is-different-from-the-desktop-app). Please open an issue if something goes wrong.

### What you get

- **The LLM Wiki screens in your browser**, behind one password: pages, files, search, the link graph, file history.
- **Your data in your account**: one Durable Object with SQLite storage holds all wiki files.
- **A remote MCP server** at `https://<your-worker>/mcp` with OAuth sign-in. Claude can:
  - list projects and files, read pages and sources, search, and get the link graph;
  - write wiki pages, but only when you tick "write" on the sign-in page. It never overwrites a page unless asked to.
- **Live updates**: a page Claude writes appears in an open browser tab within about 30 seconds, without reloading.

### What is different from the desktop app

The screens are the same as in the desktop app. Almost every feature now works in the browser too; the table says what was tested and how (status 2026-12-14).

| Desktop feature | In wiki-end |
|---|---|
| Pages, files, keyword search, link graph, file history | Works. |
| Claude over MCP (read, search, write pages) | Works. New in wiki-end. |
| AI ingest, lint, review and dedup jobs | Works. The browser calls your AI provider directly, so the provider must allow calls from web pages (see below). Tested with a local stand-in AI, not yet with a real key. |
| Chat panel inside the app (agent with wiki tools and skills) | Works. The agent loop runs in your browser; its wiki tools (search, read, graph, write page, workspace files, skills) run on your server. Tested in the browser with a local stand-in AI, not yet with a real provider. |
| Reading PDF, Word (.docx, .doc), PowerPoint (.pptx, .ppt), Excel (.xlsx, .xls, .xlsb, .ods), OpenDocument, EPUB, MOBI and RTF files | Works. Documents are read in your browser and the text is cached like on the desktop. Word and PDF were tested in the browser. The old formats .doc, .xls, .ppt and .xlsb were tested with files saved by Office 2016: their text matches what the newer formats give. Headers, footers, footnotes and speaker notes in the old formats are not read. |
| MinerU PDF parsing (cloud) | Works through your server, because mineru.net does not accept calls from web pages. Files up to 25 MB. Checked against the real MinerU server with a fake token only, not yet with a real account. A local MinerU server works only if it allows calls from this site. |
| Meaning-based (vector) search | Works with an embedding provider you set in Settings; the vectors are kept in your Durable Object. Chat search uses it too. Not yet tested with a real embedding provider. |
| Web search and deep research | Works: the search runs on your server with your own search key. Not yet tested with a real key. |
| AnyTXT search | Not available: AnyTXT is a program on your own computer. |
| Export and import of whole projects | Works: export downloads a ZIP; import checks the ZIP for unsafe paths and oversized files. Each file can be at most 25 MB. The desktop's vector folder is left out, so rebuild vectors after importing a desktop project. |
| Claude Code or Codex CLI as the AI provider | Not available: they are programs on your computer. |
| Web Clipper (browser extension) and local API server | Not available. The About page shows them as disabled. Settings > API + MCP shows your MCP address instead. |
| Watched local folders, scheduled import | Not available: the browser cannot watch folders on your computer. |
| App updates | You update by deploying again. The desktop update check is turned off. |

**AI providers that accept calls from the browser** (preflight checked 2026-12-14, not yet with a real key): OpenAI, Anthropic, Google Gemini, DeepSeek, Moonshot (Kimi), OpenRouter, Groq and Mistral. Zhipu (GLM) and MiniMax refuse them. You don't need any provider for Claude over MCP: there, Claude itself is the AI.

### Install

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up), [Node.js](https://nodejs.org) 22 or newer, and git.

#### Option 1: Deploy button (not tested yet)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/michoder26-cloud/wiki-end)

Cloudflare copies this repo into your GitHub account and builds it. When it asks for `OWNER_PASSWORD`, choose a password of at least 12 characters.

#### Option 2: From your computer

```sh
git clone https://github.com/michoder26-cloud/wiki-end.git
cd wiki-end
npm install
npx wrangler login
npm run deploy:web
npx wrangler secret put OWNER_PASSWORD
```

`deploy:web` builds the web app and deploys the Worker. Wrangler creates the KV namespace for sign-in tokens by itself (the config leaves its ID out on purpose). Then `secret put` asks for your password (at least 12 characters).

Open the address Wrangler prints, for example `https://wiki-end.<your-subdomain>.workers.dev`, and sign in with your password.

#### Sign in with Google (optional, recommended)

Instead of a password, or next to it, you can sign in with your Google account. Only the one Google address you choose gets in. Google sign-in is free. You set it up once, in about 10 minutes:

1. Open [Google Cloud Console](https://console.cloud.google.com/) and sign in with your Google account. Create a project when it asks (any name, for example `wiki-end`).
2. Go to **Google Auth Platform** ([direct link](https://console.cloud.google.com/auth/overview)) and click **Get started**. Enter an app name (for example `My wiki`), your email as the support email and as the contact email. For **Audience** choose **External**. You can leave the app in **Testing**; under **Audience → Test users**, add your own Google address.
3. Open **Clients** and click **Create client**. Choose **Web application**. Under **Authorized redirect URIs**, add your wiki's address followed by `/login/google/callback`, for example `https://wiki-end.<your-subdomain>.workers.dev/login/google/callback`. It must match exactly. Click **Create**.
4. Google now shows the **Client ID** and the **Client secret**. Copy both right away: Google shows the full secret only this once. (If you lose it, open the client, click **Add secret** and use the new one.)
5. Save the three settings in your Worker. Each command asks for the value, so it never shows up on screen or in your shell history:

   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put OWNER_EMAIL      # the Google address that may sign in
   ```

6. Open your wiki. The sign-in page now shows **Sign in with Google**. A new redirect address can take a few minutes to start working at Google.

Google sign-in stays off until all three settings are there: without `OWNER_EMAIL`, anyone with a Google account could sign in. With Google set up, `OWNER_PASSWORD` is optional. If you keep it, the password still works as a second way in; to turn it off, run `npx wrangler secret delete OWNER_PASSWORD`. Changing `OWNER_EMAIL` or the password signs out every browser. If your Google address is on your own domain (not Gmail), you can also set `OWNER_GOOGLE_SUB` to your Google account ID, so only that exact account gets in even if the address is ever given to someone else.

#### Try it on your computer first

```sh
cp .dev.vars.example .dev.vars    # then put a password of 12+ characters after OWNER_PASSWORD=
npm run dev:web
```

Open <http://localhost:8787>. Your local wiki is kept in the `.wrangler` folder.

### Connect Claude

Your MCP address is your wiki's address followed by `/mcp`, for example `https://wiki-end.<your-subdomain>.workers.dev/mcp`.

- **claude.ai:** Settings → Connectors → Add custom connector, then paste the address.
- **Claude Code:** `claude mcp add --scope user --transport http wiki-end https://wiki-end.<your-subdomain>.workers.dev/mcp`
- **Codex:** `codex mcp add wiki-end --url https://wiki-end.<your-subdomain>.workers.dev/mcp`, then `codex mcp login wiki-end`
- **Gemini CLI:** `gemini mcp add --transport http --scope user wiki-end https://wiki-end.<your-subdomain>.workers.dev/mcp`
- **ChatGPT:** Plugins → + → Add custom MCP server, paste the address and choose OAuth (OpenAI offers this on Business, Enterprise and Edu plans).
- **VS Code (GitHub Copilot):** Command Palette → MCP: Add Server → HTTP, paste the address, name it `wiki-end`, choose Global.
- **Cursor and other MCP apps:** paste the address in their MCP settings, or add `{ "mcpServers": { "wiki-end": { "url": "https://wiki-end.<your-subdomain>.workers.dev/mcp" } } }` to their `mcp.json`.

The commands add the wiki for the whole computer, so every folder and every session uses the same wiki. On another computer, run the same line once and sign in: nothing else to set up, and the wiki is the same everywhere. Every app reads and writes the same wiki, so Claude, Codex, Gemini and the rest share one memory. The lines for apps other than Claude Code follow each app's own docs and are not tested yet. Your wiki's Settings page shows all of them with your own address filled in.

Claude opens your wiki's sign-in page. Sign in with Google or your password, choose read-only or read and write, and allow access. This is tested with Claude Code (daily, read and write), not yet from claude.ai.

### Your skills in the wiki

The wiki can also hold your skill library, so every AI app gets the same skills from one place.

1. In the wiki, open Settings → Skills → **Upload skill folder** and pick your skills folder (for Claude Code that is `~/.claude/skills`). Every skill is copied into the wiki. Browser programs, archives, fonts, media and files over 25 MB are left out. Upload again whenever your skills change.
2. Any connected app can then use four more MCP tools:
   - `llm_wiki_skills_for_task`: describe the work, get the skills it needs.
   - `llm_wiki_skills_search`: find skills by words.
   - `llm_wiki_skill_get`: read one skill's instructions and see its files.
   - `llm_wiki_skill_file`: read one file inside a skill.
   - `llm_wiki_skill_folder`: get every file of a skill at once (in parts for big skills), to copy a skill with scripts to your computer.
3. To say which skills belong to which kind of work, put a `bundles.json` in the skills folder: `{ "bundles": [ { "id": "web", "label": "Web page", "keywords": ["design", "landing"], "skills": ["frontend-design"] } ] }`. `llm_wiki_skills_for_task` returns every skill of every bundle whose keyword appears in the task.
4. Many files? Copy them from your computer with an upload key instead of the button. Make a long random key (32+ characters), set it as a Worker secret with `npx wrangler secret put SKILL_UPLOAD_TOKEN`, then send each file with `PUT /api/skill-upload?path=<skill>/<file>` and the header `Authorization: Bearer <key>`. It can only write under `.llm-wiki/skills`; ten wrong keys from one address block it for an hour. Delete the secret when you are done (`npx wrangler secret delete SKILL_UPLOAD_TOKEN`) and the route is gone.

### Free plan limits

wiki-end is built to stay within the Workers Free plan:

| Limit | Value | What it means for you |
|---|---|---|
| Durable Object rows written per day | 100,000 | Saving a file writes one row, plus one more per MiB of file. |
| Durable Object rows read per day | 5,000,000 | Meaning-based search keeps up to 32 MB of vectors in memory, so repeated searches read only a few rows. A very large wiki is read in full on each search. |
| Storage | 5 GB per account | Each upload is capped at 25 MiB. |
| KV writes per day | 1,000 | Used only for MCP sign-ins, never for wiki data. |

### Security

- One owner: either one Google account (`OWNER_EMAIL`, an address Google has verified) or one owner password, or both. Wrong guesses are limited per network, and a browser you signed in with before has its own limit, so a stranger guessing passwords cannot lock you out of it.
- Google sign-in uses the authorization code flow with PKCE, a one-time state and a nonce, kept in a short-lived signed cookie. Your wiki checks Google's answer itself (issuer, your client ID, expiry, nonce and the email) and never shows the client secret or a token in a page.
- MCP tokens are tied to your wiki's address. Write access is a separate scope, and you can untick it.
- Uploaded files can never run code on your wiki's origin: HTML opens in a sandbox with no cookies and no access to your data.
- The app pages send a strict Content Security Policy.
- Your server calls other services only for you: web search, embeddings and MinerU. It refuses home-network and private addresses, follows redirects by hand, and hides your keys in every error message. The MinerU relay forwards only to MinerU's own addresses.

More detail is in [web/design/DESIGN.md](web/design/DESIGN.md).

### Development

```sh
npm run test:worker                                         # server tests in workerd (real SQLite Durable Object)
npx vitest run --exclude='**/*.real-llm.test.ts' --exclude='**/mcp-server/**'   # the whole app
npm run build:web                                           # build the web app into dist-web
```

- How it works: the unchanged React app runs in the browser, and `vite --mode web` swaps the `@tauri-apps/*` imports for small browser stand-ins in [web/shim](web/shim). A Tauri command becomes `POST /api/invoke` to the Worker in [web/worker](web/worker), which runs it inside the Durable Object.
- Design: [web/design/DESIGN.md](web/design/DESIGN.md). Command contract: [web/design/COMMAND-SPEC.md](web/design/COMMAND-SPEC.md). Test evidence: [web/design/TDD-EVIDENCE.md](web/design/TDD-EVIDENCE.md).

### wiki-end credits and license

wiki-end is based on [LLM Wiki](https://github.com/nashsu/llm_wiki) by Yong Su (nashsu), and keeps its full history. Everything below this section is the original LLM Wiki README, about the desktop app. Its feature list describes the desktop app; the table [What is different from the desktop app](#what-is-different-from-the-desktop-app) shows what works in the web version and what does not.

Licensed under the [GNU General Public License v3.0](LICENSE), the same as LLM Wiki.

---

## Features

- **Two-Step Chain-of-Thought Ingest** — LLM analyzes first, then generates wiki pages with source traceability and incremental cache
- **Multimodal Image Ingestion** — extract embedded images from PDFs, generate factual captions with a vision LLM, surface them in image-aware search results with lightbox preview and jump-to-source
- **Multi-format Document Parsing** — ingest PDF, Office documents, EPUB/MOBI, Org mode, images, media, web clips, and batches of URLs, with built-in, cloud, or local MinerU PDF processing
- **Flexible Model Configuration** — configure models per project, route Chat and Ingest independently, and manage custom providers, headers, and streaming output
- **Source-grounded Retrieval** — use Read Sources Only mode to answer exclusively from original imported material
- **Project Management & Migration** — export and import complete project archives across devices, and rebuild the Wiki index from existing pages
- **4-Signal Knowledge Graph** — relevance model with direct links, source overlap, Adamic-Adar, and type affinity
- **Louvain Community Detection** — automatic knowledge cluster discovery with cohesion scoring
- **Graph Insights** — surprising connections and knowledge gaps with one-click Deep Research
- **Vector Semantic Search** — optional embedding-based retrieval via LanceDB, supports any OpenAI-compatible endpoint
- **Persistent Ingest Queue** — serial processing with crash recovery, cancel, retry, and progress visualization
- **Folder Import** — recursive folder import preserving directory structure, folder context as LLM classification hint
- **Source Folder Auto-Watch** — detects external changes in `raw/sources/` and keeps ingest/delete cleanup in sync
- **Deep Research** — LLM-optimized search topics, multi-query web search via Tavily, SerpApi, or SearXNG, auto-ingest results into wiki
- **Rust Backend Chat Agent** — tool-using chat runtime with wiki/source/graph/web retrieval, workspace file generation, shell approval, cancellation, and streaming tool events
- **Agent Skills** — scan and enable local `SKILL.md` folders, select skills with `/skill`, and let the Agent read skill instructions on demand
- **Generated Outputs Preview** — Agent-created Markdown, HTML, images, and other workspace files appear as outputs with preview and quick folder access
- **Mermaid Diagram Rendering** — render Mermaid code blocks directly in chat and preview, with compact syntax-error cards instead of raw parser output
- **Async Review System** — LLM flags items for human judgment, predefined actions, pre-generated search queries
- **Chrome Web Clipper** — one-click web page capture with auto-ingest into knowledge base
- **Local HTTP API + MCP Server + AI Agent Skill** — built-in `127.0.0.1:19828` JSON API and bundled MCP server for hybrid search, file read, graph traversal, and source rescan; ready-made [agent skill](https://github.com/nashsu/llm_wiki_skill) installs into Claude Code / Codex with one command (`npx skills add …`)

## What is this?

LLM Wiki is a cross-platform desktop application that turns your documents into an organized, interlinked knowledge base — automatically. Instead of traditional RAG (retrieve-and-answer from scratch every time), the LLM **incrementally builds and maintains a persistent wiki** from your sources. Knowledge is compiled once and kept current, not re-derived on every query.

This project is based on [Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) — a methodology for building personal knowledge bases using LLMs. llm_wiki is created and maintained by [nash_su](https://x.com/nash_su), who implemented the core ideas as a full desktop application with significant enhancements.

<p align="center">
  <img src="assets/llm_wiki_arch.jpg" width="100%" alt="LLM Wiki Architecture">
</p>

## Credits

The foundational methodology comes from **Andrej Karpathy**'s [llm-wiki.md](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f), which describes the pattern of using LLMs to incrementally build and maintain a personal wiki. The original document is an abstract design pattern; this project is a concrete implementation with substantial extensions.

## What We Kept from the Original

The core architecture follows Karpathy's design faithfully:

- **Three-layer architecture**: Raw Sources (immutable) → Wiki (LLM-generated) → Schema (rules & config)
- **Three core operations**: Ingest, Query, Lint
- **index.md** as the content catalog and LLM navigation entry point
- **log.md** as the chronological operation record with parseable format
- **[[wikilink]]** syntax for cross-references
- **YAML frontmatter** on every wiki page
- **Obsidian compatibility** — the wiki directory works as an Obsidian vault
- **Human curates, LLM maintains** — the fundamental role division

<p align="center">
  <img src="assets/5-obsidian_compatibility.jpg" width="100%" alt="Obsidian Compatibility">
</p>

## What We Changed & Added

### 1. From CLI to Desktop Application

The original is an abstract pattern document designed to be copy-pasted to an LLM agent. We built it into a **full cross-platform desktop application** with:
- **Three-column layout**: Knowledge Tree / File Tree (left) + Chat (center) + Preview (right)
- **Icon sidebar** for switching between Wiki, Sources, Search, Graph, Lint, Review, Deep Research, Settings
- **Custom resizable panels** — drag-to-resize left and right panels with min/max constraints
- **Activity panel** — real-time processing status showing file-by-file ingest progress
- **All state persisted** — conversations, settings, review items, project config survive restarts
- **Scenario templates** — Research, Reading, Personal Growth, Business, General — each pre-configures purpose.md and schema.md

### 2. Purpose.md — The Wiki's Soul

The original has Schema (how the wiki works) but no formal place for **why** the wiki exists. We added `purpose.md`:
- Defines goals, key questions, research scope, evolving thesis
- LLM reads it during every ingest and query for context
- LLM can suggest updates based on usage patterns
- Different from schema — schema is structural rules, purpose is directional intent

### 3. Two-Step Chain-of-Thought Ingest

The original describes a single-step ingest where the LLM reads and writes simultaneously. We split it into **two sequential LLM calls** for significantly better quality:

```
Step 1 (Analysis): LLM reads source → structured analysis
  - Key entities, concepts, arguments
  - Connections to existing wiki content
  - Contradictions & tensions with existing knowledge
  - Recommendations for wiki structure

Step 2 (Generation): LLM takes analysis → generates wiki files
  - Source summary with frontmatter (type, title, sources[])
  - Entity pages, concept pages with cross-references
  - Updated index.md, log.md, overview.md
  - Review items for human judgment
  - Search queries for Deep Research
```

Additional ingest enhancements beyond the original:
- **SHA256 incremental cache** — source file content is hashed before ingest; unchanged files are skipped automatically, saving LLM tokens and time
- **Persistent ingest queue** — serial processing prevents concurrent LLM calls; queue persisted to disk, survives app restart; failed tasks auto-retry up to 3 times
- **Folder import** — recursive folder import preserving directory structure; folder path passed to LLM as classification context (e.g., "papers > energy" helps categorize content)
- **Source folder auto-watch** — files added, edited, or deleted in `raw/sources/` outside the app are picked up automatically and reuse the same ingest/delete lifecycle as in-app actions
- **Queue visualization** — Activity Panel shows progress bar, pending/processing/failed tasks with cancel and retry buttons
- **Auto-embedding** — when vector search is enabled, new pages are automatically embedded after ingest
- **Source traceability** — every generated wiki page includes a `sources: []` field in YAML frontmatter, linking back to the raw source files that contributed to it
- **overview.md auto-update** — global summary page regenerated on every ingest to reflect the latest state of the wiki
- **Guaranteed source summary** — fallback ensures a source summary page is always created, even if the LLM omits it
- **Language-aware generation** — LLM responds in the user's configured language (English or Chinese)
- **Progressive Sources view** — large source folders render progressively while scrolling, keeping big source collections responsive

### 4. Knowledge Graph with Relevance Model

<p align="center">
  <img src="assets/3-knowledge_graph.jpg" width="100%" alt="Knowledge Graph">
</p>

The original mentions `[[wikilinks]]` for cross-references but has no graph analysis. We built a **full knowledge graph visualization and relevance engine**:

**4-Signal Relevance Model:**
| Signal | Weight | Description |
|--------|--------|-------------|
| Direct link | ×3.0 | Pages linked via `[[wikilinks]]` |
| Source overlap | ×4.0 | Pages sharing the same raw source (via frontmatter `sources[]`) |
| Adamic-Adar | ×1.5 | Pages sharing common neighbors (weighted by neighbor degree) |
| Type affinity | ×1.0 | Bonus for same page type (entity↔entity, concept↔concept) |

**Graph Visualization (sigma.js + graphology + ForceAtlas2):**
- Node colors by page type or community, sizes scaled by link count (√ scaling)
- Edge thickness and color by relevance weight (green=strong, gray=weak)
- Hover interaction: neighbors stay visible, non-neighbors dim, edges highlight with relevance score label
- Zoom controls (ZoomIn, ZoomOut, Fit-to-screen)
- Position caching prevents layout jumps when data updates
- Legend switches between type counts and community info based on coloring mode

### 5. Louvain Community Detection

Not in the original. Automatic discovery of knowledge clusters using the **Louvain algorithm** (graphology-communities-louvain):

- **Auto-clustering** — discovers which pages naturally group together based on link topology, independent of predefined page types
- **Type / Community toggle** — switch between coloring nodes by page type (entity, concept, source...) or by discovered knowledge cluster
- **Cohesion scoring** — each community scored by intra-edge density (actual edges / possible edges); low-cohesion clusters (< 0.15) flagged with warning
- **12-color palette** — distinct visual separation between clusters
- **Community legend** — shows top node label, member count, and cohesion per cluster

<p align="center">
  <img src="assets/kg_community.jpg" width="100%" alt="Louvain Community Detection">
</p>

### 6. Graph Insights — Surprising Connections & Knowledge Gaps

Not in the original. The system **automatically analyzes graph structure** to surface actionable insights:

**Surprising Connections:**
- Detects unexpected relationships: cross-community edges, cross-type links, peripheral↔hub couplings
- Composite surprise score ranks the most noteworthy connections
- Dismissable — mark connections as reviewed so they don't reappear

**Knowledge Gaps:**
- **Isolated pages** (degree ≤ 1) — pages with few or no connections to the rest of the wiki
- **Sparse communities** (cohesion < 0.15, ≥ 3 pages) — knowledge areas with weak internal cross-references
- **Bridge nodes** (connecting 3+ clusters) — critical junction pages that hold multiple knowledge areas together

**Interactive:**
- Click any insight card to **highlight** corresponding nodes and edges in the graph; click again to deselect
- Knowledge gaps and bridge nodes have a **Deep Research button** — triggers LLM-optimized research with domain-aware topics (reads overview.md + purpose.md for context)
- Research topic shown in **editable confirmation dialog** before starting — user can refine topic and search queries

<p align="center">
  <img src="assets/kg_insights.jpg" width="100%" alt="Graph Insights">
</p>

### 7. Optimized Query Retrieval Pipeline

The original describes a simple query where the LLM reads relevant pages. We built a **multi-phase retrieval pipeline** with optional vector search and budget control:

```
Phase 1: Tokenized Search
  - English: word splitting + stop word removal
  - Chinese: CJK bigram tokenization (每个 → [每个, 个…])
  - Title match bonus (+10 score)
  - Searches both wiki/ and raw/sources/

Phase 1.5: Vector Semantic Search (optional)
  - Embedding via any OpenAI-compatible /v1/embeddings endpoint
  - Stored in LanceDB (Rust backend) for fast ANN retrieval
  - Cosine similarity finds semantically related pages even without keyword overlap
  - Results merged into search: boosts existing matches + adds new discoveries

Phase 2: Graph Expansion
  - Top search results used as seed nodes
  - 4-signal relevance model finds related pages
  - 2-hop traversal with decay for deeper connections

Phase 3: Budget Control
  - Configurable context window: 4K → 1M tokens
  - Proportional allocation: 60% wiki pages, 20% chat history, 5% index, 15% system
  - Pages prioritized by combined search + graph relevance score

Phase 4: Context Assembly
  - Numbered pages with full content (not just summaries)
  - System prompt includes: purpose.md, language rules, citation format, index.md
  - LLM instructed to cite pages by number: [1], [2], etc.
```

**Vector Search** is fully optional — disabled by default, enabled in Settings with independent endpoint, API key, and model configuration. When disabled, the pipeline falls back to tokenized search + graph expansion. Benchmark: overall recall improved from 58.2% to 71.4% with vector search enabled.

### 8. Multi-Conversation Chat with Persistence

The original has a single query interface. We built **full multi-conversation support**:

- **Independent chat sessions** — create, rename, delete conversations
- **Conversation sidebar** — quick switching between topics
- **Per-conversation persistence** — each conversation saved to `.llm-wiki/chats/{id}.json`
- **Configurable history depth** — limit how many messages are sent as context (default: 10)
- **Cited references panel** — collapsible section on each response showing which wiki pages were used, grouped by type with icons
- **Reference persistence** — cited pages stored directly in message data, stable across restarts
- **Regenerate** — re-generate the last response with one click (removes last assistant + user message pair, re-sends)
- **Save to Wiki** — archive valuable answers to `wiki/queries/`, then auto-ingest to extract entities/concepts into the knowledge network

### 9. Rust Backend Chat Agent & Skills

Not in the original. Chat now runs through a Rust backend Agent runtime rather than a browser-only TypeScript loop:

- **Tool-using Agent** — can choose wiki search, source search, graph search, web search, AnyTXT, workspace file tools, approved shell commands, and skill file reads
- **Skill management** — scan project and user skill folders, enable or disable skills, and pick a skill per conversation with `/skill` completion
- **Generated workspace outputs** — files produced by Agent tools are kept under `agent-workspace/`, shown as generated outputs, and can be previewed or opened from the chat
- **User interaction forms** — skills can ask for structured user input such as single choice, multiple choice, or free text without hardcoding skill-specific UI
- **Safer execution model** — project workspace commands can continue smoothly, while external shell commands still require explicit approval

### 10. Thinking / Reasoning Display

Not in the original. For LLMs that emit `<think>` blocks (DeepSeek, QwQ, etc.):

- **Streaming thinking** — rolling 5-line display with opacity fade during generation
- **Collapsed by default** — thinking blocks hidden after completion, click to expand
- **Visual separation** — thinking content shown in distinct style, separate from the main response

### 11. Markdown Rendering: KaTeX Math & Mermaid Diagrams

Not in the original. Rich Markdown rendering across chat and preview:

- **KaTeX rendering** — inline `$...$` and block `$$...$$` formulas rendered via remark-math + rehype-katex
- **Milkdown math plugin** — preview editor renders math natively via @milkdown/plugin-math
- **Auto-detection** — bare `\begin{aligned}` and other LaTeX environments automatically wrapped with `$$` delimiters
- **Unicode fallback** — 100+ symbol mappings (α, ∑, →, ≤, etc.) for simple inline notation outside math blocks
- **Mermaid code blocks** — fenced `mermaid` diagrams render directly as flowcharts, sequence diagrams, and other Mermaid-supported visuals
- **Compact Mermaid errors** — syntax failures are captured inside a small error card instead of spilling raw parser output into the chat

### 12. Review System (Async Human-in-the-Loop)

The original suggests staying involved during ingest. We added an **asynchronous review queue**:

- LLM flags items needing human judgment during ingest
- **Predefined action types**: Create Page, Deep Research, Skip — constrained to prevent LLM hallucination of arbitrary actions
- **Search queries generated at ingest time** — LLM pre-generates optimized web search queries for each review item
- User handles reviews at their convenience — doesn't block ingest

### 13. Deep Research

<p align="center">
  <img src="assets/1-deepresearch.jpg" width="100%" alt="Deep Research">
</p>

Not in the original. When the LLM identifies knowledge gaps:

- **Web search** via Tavily, SerpApi, or SearXNG finds relevant sources with full content extraction (no truncation)
- **Provider-specific configuration** — Tavily and SerpApi use independent API keys; SerpApi supports selectable engines, while SearXNG uses a configured instance URL and search categories
- **Multiple search queries** per topic — LLM-generated at ingest time, optimized for search engines
- **LLM-optimized research topics** — when triggered from Graph Insights, LLM reads overview.md + purpose.md to generate domain-specific topics and queries (not generic keywords)
- **User confirmation dialog** — editable topic and search queries shown for review before research starts
- **LLM synthesizes** findings into a wiki research page with cross-references to existing wiki
- **Thinking display** — `<think>` blocks shown as collapsible sections during synthesis, auto-scroll to latest content
- **Auto-ingest** — research results automatically processed to extract entities/concepts into the wiki
- **Task queue** with 3 concurrent tasks
- **Research Panel** — dedicated sidebar panel with dynamic height, real-time streaming progress

### 14. Browser Extension (Web Clipper)

<p align="center">
  <img src="assets/4-chrome_extension_webclipper.jpg" width="100%" alt="Chrome Extension Web Clipper">
</p>

The original mentions Obsidian Web Clipper. We built a **dedicated Chrome Extension** (Manifest V3):

- **Mozilla Readability.js** for accurate article extraction (strips ads, nav, sidebars)
- **Turndown.js** for HTML → Markdown conversion with table support
- **Project picker** — choose which wiki to clip into (supports multi-project)
- **Local HTTP API** (port 19827, tiny_http) — Extension ↔ App communication
- **Auto-ingest** — clipped content automatically triggers the two-step ingest pipeline
- **Clip watcher** — polls every 3 seconds for new clips, processes automatically
- **Offline preview** — shows extracted content even when app is not running

### 15. Multi-format Document Support

The original focuses on text/markdown. We support structured extraction preserving document semantics:

| Format | Method |
|--------|--------|
| PDF | Built-in pdf-extract (Rust) with file caching; optional MinerU Cloud, Local API, or Pipeline parsing for complex layouts |
| DOCX | docx-rs — headings, bold/italic, lists, tables → structured Markdown |
| PPTX | ZIP + XML — slide-by-slide extraction with heading/list structure |
| XLSX/XLS/ODS | calamine — proper cell types, multi-sheet support, Markdown tables |
| EPUB/MOBI | Electronic book metadata, chapters, and body text → ingest-ready content |
| Images | Native preview (png, jpg, gif, webp, svg, etc.) |
| Video/Audio | Built-in player |
| Web clips | Readability.js + Turndown.js → clean Markdown |

> MinerU is optional. Use MinerU Cloud, an official Local API endpoint, or Local Pipeline mode for complex PDFs. Local modes keep processing on your machine, and extracted images are stored in the project-managed `wiki/media` directory. If MinerU fails, LLM Wiki falls back to the built-in parser.

### 16. File Deletion with Cascade Cleanup

The original has no deletion mechanism. We added **intelligent cascade deletion**:

- Deleting a source file removes its wiki summary page
- **3-method matching** finds related wiki pages: frontmatter `sources[]` field, source summary page name, frontmatter section references
- **Shared entity preservation** — entity/concept pages linked to multiple sources only have the deleted source removed from their `sources[]` array, not deleted entirely
- **Index cleanup** — removed pages are purged from index.md
- **Wikilink cleanup** — dead `[[wikilinks]]` to deleted pages are removed from remaining wiki pages

### 17. Configurable Context Window

Not in the original. Users can configure how much context the LLM receives:

- **Slider from 4K to 1M tokens** — adapts to different LLM capabilities
- **Proportional budget allocation** — larger windows get proportionally more wiki content
- **60/20/5/15 split** — wiki pages / chat history / index / system prompt

### 18. Cross-Platform Compatibility

The original is platform-agnostic (abstract pattern). We handle concrete cross-platform concerns:

- **Path normalization** — unified `normalizePath()` used across 22+ files, backslash → forward slash
- **Unicode-safe string handling** — char-based slicing instead of byte-based (prevents crashes on CJK filenames)
- **macOS close-to-hide** — close button hides window (app stays running in background), click dock icon to restore, Cmd+Q to quit
- **Windows/Linux close confirmation** — confirmation dialog before quitting to prevent accidental data loss
- **Tauri v2** — native desktop on macOS, Windows, Linux
- **GitHub Actions CI/CD** — automated builds for macOS (Apple Silicon), Windows (.msi), Linux (.deb / .AppImage)

### 19. Other Additions

- **i18n** — English + Chinese interface (react-i18next)
- **Settings persistence** — LLM provider, API key, model, context size, language saved via Tauri Store
- **Obsidian config** — auto-generated `.obsidian/` directory with recommended settings
- **Markdown rendering** — GFM tables with borders, proper code blocks, wikilink processing in chat and preview
- **Multi-provider LLM support** — OpenAI, Anthropic, Google, Ollama, Custom — each with provider-specific streaming and headers
- **Configurable LLM timeout** — adjust request timeouts for slow local models and long-running operations
- **Configurable Firecrawl** — optional API key and custom Base URL for hosted or self-hosted services
- **Collapsible file sidebar** — collapse Knowledge/Files navigation while preserving its state
- **Project maintenance** — ZIP export/import for migration and deterministic `wiki/index.md` rebuilding
- **dataVersion signaling** — graph and UI automatically refresh when wiki content changes

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Desktop | Tauri v2 (Rust backend) |
| Frontend | React 19 + TypeScript + Vite |
| UI | shadcn/ui + Tailwind CSS v4 |
| Editor | Milkdown (ProseMirror-based WYSIWYG) |
| Graph | sigma.js + graphology + ForceAtlas2 |
| Search | Tokenized search + graph relevance + optional vector (LanceDB) |
| Vector DB | LanceDB (Rust, embedded, optional) |
| Documents | pdf-extract + MinerU Cloud/Local + docx-rs + calamine + EPUB/MOBI extraction |
| i18n | react-i18next |
| State | Zustand |
| LLM | Streaming fetch (OpenAI, Anthropic, Google, Ollama, Custom) |
| Web Search | Tavily, SerpApi, SearXNG JSON API |

## Installation

### Pre-built Binaries

Download from [Releases](https://github.com/nashsu/llm_wiki/releases):
- **macOS**: `.dmg` (Apple Silicon)
- **Windows**: `.msi`
- **Linux**: `.deb` / `.AppImage`

### Build from Source

```bash
# Prerequisites: Node.js 20+, Rust 1.88+, protoc
#   macOS:  brew install protobuf
#   Linux:  sudo apt install protobuf-compiler
#   Windows: choco install protoc
git clone https://github.com/nashsu/llm_wiki.git
cd llm_wiki
npm install
npm --prefix mcp-server ci && npm run mcp:build   # mcp-server/dist is bundled as a Tauri resource
npm run tauri dev      # Development
npm run tauri build    # Production build
```

### Chrome Extension

1. Open `chrome://extensions`
2. Enable "Developer mode"
3. Click "Load unpacked"
4. Select the `extension/` directory
5. Clip the current page with `Alt+Shift+L` (`Command+Shift+L` on macOS). Customize it at `chrome://extensions/shortcuts`.

## Quick Start

1. Launch the app → Create a new project (choose a template)
2. Go to **Settings** → Configure your LLM provider (API key + model)
3. Optional: configure **Web Search** providers and source folder auto-watch in Settings
4. Go to **Sources** → Import documents (PDF, DOCX, MD, etc.)
5. Watch the **Activity Panel** — LLM automatically builds wiki pages
6. Use **Chat** to query your knowledge base
7. Browse the **Knowledge Graph** to see connections
8. Check **Review** for items needing your attention
9. Run **Lint** periodically to maintain wiki health

## Local HTTP API + MCP Server + AI Agent Skill

LLM Wiki ships a built-in local HTTP API at `http://127.0.0.1:19828` (token-protected, `127.0.0.1`-only) so external tools — including AI agents like **Claude Code**, **Codex**, or any HTTP-capable script — can query your wiki:

- `GET /api/v1/health` — server status (no auth)
- `GET /api/v1/projects` — list projects
- `GET /api/v1/projects/{id}/files` / `files/content` — read files and content
- `GET /api/v1/projects/{id}/reviews?status=unresolved` — export Review tab items for wiki maintenance (`status`: `unresolved`, `resolved`, or `all`; optional `type` and `limit`)
- `PATCH /api/v1/projects/{id}/reviews/{reviewId}` — update one Review item (JSON body `{ "resolved": true, "action": "label" }`; `resolved` defaults to true, pass false to reopen)
- `POST /api/v1/projects/{id}/reviews/resolve` — bulk-resolve Review items (JSON body `{ "ids": [...], "action": "label" }`), returns `{ resolved, notFound, count }`; the Review tab's Refresh button re-reads the result from disk
- `POST /api/v1/projects/{id}/search` — **hybrid** retrieval (keyword + vector) returning `mode`, `tokenHits`, `vectorHits`, per-result `vectorScore`
- `POST /api/v1/projects/{id}/chat` — backend Agent chat endpoint for wiki/source/web/AnyTXT retrieval. JSON requests remain non-streaming by default; send `"stream": true` or `Accept: text/event-stream` for SSE events (`meta`, incremental `agent`, then `done`, `cancelled`, or `error`). The terminal `done` frame contains the complete aggregate response, so clients should not render both message deltas and the final message as separate answers. `mode: "deep"` broadens evidence collection, while the full Deep Research workspace remains available in the desktop UI
- `GET /api/v1/projects/{id}/graph` — wikilinks graph; supports `q`, `nodeType`, `limit` (max 1000), `offset`, and `edgeScope=page|filtered`, and returns `totalCount` / `hasMore` for large projects
- `POST /api/v1/projects/{id}/sources/rescan` — trigger a backend rescan
- `POST /api/v1/projects/{id}/pages/embed` — index one externally created or updated `wiki/*.md` page without rebuilding the whole vector database

Enable the API, generate a token, and choose whether local unauthenticated access is allowed in **Settings → API + MCP**.

For MCP-compatible clients, LLM Wiki also includes a local MCP server in `mcp-server/`. After building it with `npm run mcp:build`, **Settings → API + MCP** shows a copyable MCP client configuration with the correct local path for your machine. The MCP tools call the same API surface, so agent clients can list projects, read files, export unresolved Review items, run hybrid search, inspect the graph, trigger source rescans, and call the same Rust backend Agent chat endpoint without custom HTTP glue code.

### Plug your AI agent in with one command

A ready-made **agent skill** for LLM Wiki lives in its own repo. Install it into Claude Code / Codex / any skills-compatible runtime:

```bash
npx skills add https://github.com/nashsu/llm_wiki_skill.git --skill llm-wiki
```

After install, the agent can answer prompts like "what does my LLM Wiki say about X", "search my 知识库 for Y", "show the neighborhood of node Z in my wiki graph", and "rescan my wiki sources" by talking to your locally-running app — read-only by default, citing wiki page paths so you can verify in-app.

- **Skill repo**: <https://github.com/nashsu/llm_wiki_skill>
- **Trigger discipline**: it intentionally does **not** trigger on generic "search my notes" / "check my Obsidian / Notion / Logseq" — only when you explicitly name LLM Wiki / `my wiki` / `知识库`.

## Project Structure

```
my-wiki/
├── purpose.md              # Goals, key questions, research scope
├── schema.md               # Wiki structure rules, page types
├── raw/
│   ├── sources/            # Uploaded documents (immutable)
│   └── assets/             # Local images
├── wiki/
│   ├── index.md            # Content catalog
│   ├── log.md              # Operation history
│   ├── overview.md         # Global summary (auto-updated)
│   ├── entities/           # People, organizations, products
│   ├── concepts/           # Theories, methods, techniques
│   ├── sources/            # Source summaries
│   ├── queries/            # Saved chat answers + research
│   ├── synthesis/          # Cross-source analysis
│   └── comparisons/        # Side-by-side comparisons
├── .obsidian/              # Obsidian vault config (auto-generated)
└── .llm-wiki/              # App config, chat history, review items
```

## Star History

<a href="https://www.star-history.com/?repos=nashsu%2Fllm_wiki&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=nashsu/llm_wiki&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=nashsu/llm_wiki&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=nashsu/llm_wiki&type=date&legend=top-left" />
 </picture>
</a>

## License

This project is licensed under the **GNU General Public License v3.0** — see [LICENSE](LICENSE) for details.
