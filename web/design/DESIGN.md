# wiki-end: phase 1 design

Status: draft, updated 2026-12-14 to match the code. Facts are from developers.cloudflare.com and were checked on 2026-12-14; the research notes are linked in the PR.

## What phase 1 delivers
One owner deploys wiki-end into their own Cloudflare account. After that, the owner can:
- open the unchanged llm_wiki screens in a browser, behind a password;
- keep wiki projects stored in their own account;
- connect Claude (claude.ai connector or Claude Code) to `https://<worker>/mcp` with OAuth, and read, search and write pages from there.

## Hard limits that shape the design (Workers Free)
| Limit | Value | What we do |
|---|---|---|
| Worker CPU per request | 10 ms | The Worker only routes. All work happens inside the Durable Object, and Markdown is rendered in the browser |
| DO rows written / day | 100,000 | No FTS index in phase 1. A file write costs one entry row plus one chunk row per MiB |
| DO storage | 5 GB per account, 1 GB per object (assumed) | Each upload is capped at 25 MiB. Usage is shown in the UI |
| DO max row | 8 MB | File bytes are stored in 1 MiB chunks |
| KV writes / day | 1,000 | KV is used only for OAuth (`OAUTH_KV`) |
| R2 | needs a billing checkout | Not used |

## Shape
```
browser (llm_wiki React UI)
  @tauri-apps/* aliased to web/shim/*  (vite --mode web)
  invoke(cmd,args) → POST /api/invoke  (session cookie)
  convertFileSrc(p) → GET /api/file?path=
        │
Worker (web/worker/src/index.ts), one Worker
  OAuthProvider
    apiRoute /mcp → createMcpHandler (tools: web/worker/src/mcp.ts)
    defaultHandler →
      /login, /logout, /authorize (owner password form, MCP consent)
      /api/*  (cookie session) → WikiStore DO RPC
  everything else → static assets (the SPA), served without the Worker
  (run_worker_first lists only the routes above). The app shell holds no
  data; every byte of wiki data needs the session or an OAuth token.
        │
Durable Object WikiStore (one per deployment, getByName("wiki"))
  SQLite: entries, chunks, history, meta, login_attempts
  commands/*.ts  — ports of the Rust commands, pure TS over a Vfs interface
```

## Paths
- Every path is virtual and POSIX-absolute. Projects live under `/projects/<name>`, and temporary uploads under `/uploads/<id>/<name>`.
- Normalising a path:
  - `\` becomes `/`, and repeated slashes collapse.
  - The path must start with `/`.
  - These are rejected: `.` or `..` segments, control characters, and any path longer than 1024 characters.
  - The first segment must be `projects` or `uploads`.
- Names keep their case, and sorting is byte order, the same as the Rust code.

## Storage schema (DO SQLite)
- `entries(path PK, parent, name, is_dir, size, mtime, md5, chunks)`, with an index on `parent`.
- `chunks(path, idx, data BLOB, PK(path, idx))`, 1 MiB each.
- `meta(key PK, value)`. It holds the session secret, which is random and generated on first start, so the deployer never has to make one.
- `login_failures(ip, at)`: failed sign-ins per key, in 15-minute windows. The key is a hash of the network (an IPv4 address, or an IPv6 /64), so raw addresses are not stored, or `d:<id>` for a known device.
  - Limits: 10 per key, and 100 in total from addresses.
  - A known device (a browser holding a valid `__Host-wiki_device` cookie, set after a correct sign-in, signed with the DO secret, 400 days) is not counted in or blocked by the total. Strangers filling the total cannot lock the owner's own browser out.
- `rate_events(kind, key, at)`: limits on OAuth endpoints anyone can call, because each call can cost one of the 1,000 KV writes a day.
  - `/oauth/register`: 5 per network per hour and 30 in total per day.
  - `/oauth/token`: a network with 30 failed requests in an hour is refused for the rest of that hour.
- `external_changes(seq, project, rel, kind, at)`: pages written over MCP, so an open browser tab can show them (see Browser shims). Only the newest 500 rows are kept; one row per MCP write. A cursor older than the oldest kept row gets `gap: true`, and the tab refreshes everything.
- File history follows the Rust layout exactly (JSON files under `.llm-wiki/history/`), so it works the same as the desktop app.

## Auth
- `OWNER_PASSWORD` is a secret. The Deploy button asks for it through `.dev.vars.example`, with a description in package.json.
  - Passwords under 12 characters are refused, and the owner sees a setup page explaining that.
- **Browser:** `POST /login` checks the password in constant time and sets `__Host-wiki_session` (`HttpOnly; Secure; SameSite=Strict; Path=/`, 30 days), an HMAC-signed expiry.
  - The HMAC key is derived from the session secret and the password, so changing `OWNER_PASSWORD` signs every browser out.
  - Every state-changing request (`/login`, `/logout`, `/authorize` POST, `/api/invoke`, `PUT /api/file`) needs `Origin` to equal the site (CSRF).
  - A refused cross-site request is logged (`Refused cross-site request` with origin, expected origin and path), so a wrong origin is visible in `wrangler tail` instead of a silent 403.
  - `Referrer-Policy: same-origin` on our pages: with `no-referrer`, Chrome sends `Origin: null` on the sign-in form and the origin check refuses it.
  - `/api/file` downloads carry `nosniff` and a CSP with `sandbox`, so no file can run code on this origin.
    - Images, PDF, video and audio are shown inline. Byte ranges (206) are supported, so `<video>` plays in Safari.
    - HTML gets `sandbox allow-scripts` without `allow-same-origin`, plus `connect-src 'none'` and `frame-ancestors 'self'`. The app's preview iframe can run the page's own scripts, but the page has an opaque origin: no cookies, no API, no access to the app.
    - Everything else downloads as an attachment.
  - Request bodies are read as streams with a byte cap (16 KiB for the sign-in form, 25 MiB for uploads, 36 MiB for `/api/invoke`), so a body without `Content-Length` is never buffered whole.
  - `/api/invoke` bodies go to the DO as a stream. The DO parses the JSON and writes the answer, so large base64 files stay within the Worker's 10 ms.
- **MCP:** OAuthProvider (1.x) handles DCR, CIMD, PKCE and tokens in `OAUTH_KV`.
  - Tokens are bound to `<origin>/mcp`. Each owner has their own address, so the provider is built per request origin (cached), as the library's migration guide describes.
  - `/authorize` signs the owner in with the same password, then shows the library's consent flow (browser-bound one-time handle, client name escaped, redirect host shown, local-app warning).
  - `/authorize` checks the sign-in before it looks the client up, because a lookup can fetch a metadata URL and write to KV.
  - `clientIdMetadataDocumentFallback: false`: no "last good" copy of client metadata documents is kept in KV.
  - Scopes: `wiki:read` (always) and `wiki:write`. `wiki:write` is ticked on the consent page only when the app asked for it, and the owner can untick it. Each tool checks the granted scopes itself.
  - One MCP handler per isolate. It makes a fresh server per request, with that request's scopes passed as `authInfo`.

## Browser shims (web/shim)
- These are aliased only when Vite runs with `--mode web`. The desktop build is untouched.
- `plugin-store` uses `localStorage`, so LLM keys never leave the browser.
- The other shims are the ones listed in COMMAND-SPEC.md section 5.
- On first boot with no `lastProject`, the shim makes sure `/projects/wiki` exists and opens it.
- `local-ports.ts` refuses requests to the desktop app's own local servers (`127.0.0.1` / `localhost` / `[::1]` on ports 19827 clipper and 19828 local API) before they are made. In a browser they only fail, and they would send project names to whatever listens on those ports. Other local addresses (for example Ollama) still work.
- `remote-changes.ts` and `remote-changes-app.ts` replace the desktop file watcher for changes made outside the tab.
  - They follow the open project in the app's store, so this works whether or not Source Watch is on.
  - They ask `get_external_changes` every 30 s while the tab is visible, and right away when it comes back or gets focus. A hidden tab makes no requests.
  - A check that gets no answer in 20 s is given up, so it cannot block later checks.
  - On changes, they reload the file tree and reread the open page, with the app's own functions. A gap reloads both.
- `opener.ts` opens only `http`, `https`, `mailto` and `tel` links, as Tauri's `opener:default` does. Anything else is refused with a plain error string.
- The web build writes `_headers` for the static app: `script-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`. `connect-src` and `img-src` stay open, because the app calls whichever LLM provider the owner picks.

## MCP tools (phase 1)
These follow the upstream mcp-server names so the instructions stay familiar:

| Tool | Notes |
|---|---|
| `llm_wiki_status` | server version, projects, granted access |
| `llm_wiki_projects` | projects under `/projects`; `current` is `/projects/wiki` if it exists, else the first |
| `llm_wiki_files` | hidden folders never listed |
| `llm_wiki_read_file` | only `wiki/`, `raw/sources/`, `purpose.md`, `schema.md`; 2 MB cap |
| `llm_wiki_search` | port of search.rs (keyword part) |
| `llm_wiki_graph` | pages as nodes, `[[wikilinks]]` as edges |
| `llm_wiki_write_page` | needs `wiki:write`; only `.md` under `wiki/`; refuses to overwrite unless `allow_overwrite`; reads the bytes back before reporting success; recorded in file history as `agent / mcp.write_page` |

Left out: `llm_wiki_set_project` (each call names its project instead; the server keeps no MCP session), `llm_wiki_reviews`, `llm_wiki_chat` and `llm_wiki_embed_page` (they need the desktop app or a server-side LLM), `llm_wiki_rescan_sources` (the web build has no watched folders).

## Tests
- Command logic is tested in workerd with Cloudflare's Vitest integration, against a real SQLite DO.
- Every rule in COMMAND-SPEC.md gets a test.
- Worker routes get HTTP tests for auth, CSRF, the rate limit, path escapes and size limits.
- The full OAuth flow (register, sign in, consent, PKCE token, MCP calls) runs end to end in the tests.
- Safety checks are mutation-tested: each one is broken on purpose once to prove a test fails.
- Upstream's 2,063 tests must keep passing.

## AI providers from the browser (checked 2026-12-14)

The web build calls the AI provider straight from the browser, so the provider must allow cross-origin calls (CORS). A preflight (`OPTIONS`, no key, no content) from an outside origin gave:

| Provider | Endpoint checked | Works from the browser |
|---|---|---|
| OpenAI | api.openai.com/v1/chat/completions | yes |
| Anthropic | api.anthropic.com/v1/messages (with `anthropic-dangerous-direct-browser-access`) | yes |
| Google Gemini | generativelanguage.googleapis.com/v1beta | yes |
| DeepSeek | api.deepseek.com/v1 | yes |
| Moonshot (Kimi) | api.moonshot.ai/v1 | yes |
| OpenRouter | openrouter.ai/api/v1 | yes |
| Groq | api.groq.com/openai/v1 | yes |
| Mistral | api.mistral.ai/v1 | yes |
| Zhipu (GLM) | open.bigmodel.cn/api/paas/v4 | no: no allow-origin |
| MiniMax | api.minimax.io/anthropic/v1/messages | no: `x-api-key` and `anthropic-version` not allowed |

Only the preflight was checked, not a real answer with a key. Providers change this without notice. When a request fails this way the browser reports a plain network error, so in the web build the AI request error (ingest, lint, review, dedup) adds a CORS hint (`networkErrorHint` in `src/lib/wiki-end-web.ts`). Local servers (Ollama, LM Studio) on the owner's computer must allow the wiki's origin, and the browser's private-network rules may still block them; not tested.

