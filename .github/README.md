# wiki-end

**[LLM Wiki](https://github.com/nashsu/llm_wiki) as a web app that you run in your own Cloudflare account.** You open your wiki in a browser, and Claude reads, searches and writes its pages over MCP.

LLM Wiki is a desktop app by [nashsu](https://github.com/nashsu): you add your documents, an AI turns them into a linked wiki, and the wiki keeps growing as you add more. wiki-end keeps the same screens and puts the storage on Cloudflare, so you can reach your wiki from any browser and connect Claude to it from anywhere.

Everything runs in **your** Cloudflare account and on its free plan. Nobody else's quota is used, and your wiki data stays in your account.

> **Status: early.** It runs and is tested on a local Cloudflare runtime (`wrangler dev`). It has **not yet been deployed to a real Cloudflare account**, so the install steps below are not proven yet. Please open an issue if something goes wrong.

<p align="center">
  <img src="../assets/overview.jpg" width="100%" alt="The LLM Wiki screens, which wiki-end shows in the browser">
</p>

## What you get

- **The LLM Wiki screens in your browser**, behind one password: pages, files, search, the link graph, file history.
- **Your data in your account**: one Durable Object with SQLite storage holds all wiki files.
- **A remote MCP server** at `https://<your-worker>/mcp` with OAuth sign-in. Claude can:
  - list projects and files, read pages and sources, search, and get the link graph;
  - write wiki pages, but only when you tick "write" on the sign-in page. It never overwrites a page unless asked to.
- **Live updates**: a page Claude writes appears in an open browser tab within about 30 seconds, without reloading.

## What is different from the desktop app

| Desktop feature | In wiki-end |
|---|---|
| Web Clipper (browser extension) and local API server | Not available. The About page shows them as disabled. |
| Watched local folders, scheduled import | Not supported: the browser cannot watch folders on your computer. |
| Chat and AI ingest inside the app | The browser calls your AI provider directly, so the provider must allow calls from web pages (see below). Not yet tested with a real key. |
| Export ("save as") | No download yet. |
| App updates | You update by deploying again. The desktop update check is turned off. |

**AI providers that accept calls from the browser** (preflight checked 2026-12-14, not yet with a real key): OpenAI, Anthropic, Google Gemini, DeepSeek, Moonshot (Kimi), OpenRouter, Groq and Mistral. Zhipu (GLM) and MiniMax refuse them. You don't need any provider for Claude over MCP: there, Claude itself is the AI.

## Install

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up), [Node.js](https://nodejs.org) 22 or newer, and git.

### Option 1: Deploy button (not tested yet)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/michoder26-cloud/wiki-end)

Cloudflare copies this repo into your GitHub account and builds it. When it asks for `OWNER_PASSWORD`, choose a password of at least 12 characters.

### Option 2: From your computer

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

### Try it on your computer first

```sh
cp .dev.vars.example .dev.vars    # then put a password of 12+ characters after OWNER_PASSWORD=
npm run dev:web
```

Open <http://localhost:8787>. Your local wiki is kept in the `.wrangler` folder.

## Connect Claude

Your MCP address is your wiki's address followed by `/mcp`, for example `https://wiki-end.<your-subdomain>.workers.dev/mcp`.

- **claude.ai:** Settings → Connectors → Add custom connector, then paste the address.
- **Claude Code:** `claude mcp add --transport http wiki-end https://wiki-end.<your-subdomain>.workers.dev/mcp`

Claude opens your wiki's sign-in page. Enter your password, choose read-only or read and write, and allow access. So far this has been tested with a standalone OAuth client, not yet from claude.ai.

## Free plan limits

wiki-end is built to stay within the Workers Free plan:

| Limit | Value | What it means for you |
|---|---|---|
| Durable Object rows written per day | 100,000 | Saving a file writes one row, plus one more per MiB of file. |
| Storage | 5 GB per account | Each upload is capped at 25 MiB. |
| KV writes per day | 1,000 | Used only for MCP sign-ins, never for wiki data. |

## Security

- One owner password. Wrong guesses are limited per network, and a browser you signed in with before has its own limit, so a stranger guessing passwords cannot lock you out of it.
- MCP tokens are tied to your wiki's address. Write access is a separate scope, and you can untick it.
- Uploaded files can never run code on your wiki's origin: HTML opens in a sandbox with no cookies and no access to your data.
- The app pages send a strict Content Security Policy.

More detail is in [web/design/DESIGN.md](../web/design/DESIGN.md).

## Development

```sh
npm run test:worker                                         # server tests in workerd (real SQLite Durable Object)
npx vitest run --exclude='**/*.real-llm.test.ts' --exclude='**/mcp-server/**'   # the whole app
npm run build:web                                           # build the web app into dist-web
```

- How it works: the unchanged React app runs in the browser, and `vite --mode web` swaps the `@tauri-apps/*` imports for small browser stand-ins in [web/shim](../web/shim). A Tauri command becomes `POST /api/invoke` to the Worker in [web/worker](../web/worker), which runs it inside the Durable Object.
- Design: [web/design/DESIGN.md](../web/design/DESIGN.md). Command contract: [web/design/COMMAND-SPEC.md](../web/design/COMMAND-SPEC.md). Test evidence: [web/design/TDD-EVIDENCE.md](../web/design/TDD-EVIDENCE.md).

## Credits and license

wiki-end is based on [LLM Wiki](https://github.com/nashsu/llm_wiki) by Yong Su (nashsu), and keeps its full history. The original README, which describes the desktop app, is [README.md](../README.md).

Licensed under the [GNU General Public License v3.0](../LICENSE), the same as LLM Wiki.
