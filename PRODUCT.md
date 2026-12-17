# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

The wiki-end app: the existing LLM Wiki React app built with `vite --mode web`, served by a Cloudflare Worker (web/worker).
The intro page wiki.tktf.at: plain static HTML/CSS in `site-intro/`, served by its own small Cloudflare Worker (static assets only) on the owner's account, bound to wiki.tktf.at. Separate from the tktf.at site and from the wiki-end app. Confirmed by the owner 2026-12-17.

## Users

People who already use Claude (claude.ai, Claude Code) and want a long-term knowledge store that Claude can read and write. They are comfortable following a step-by-step install guide in their own Cloudflare account. Worldwide; the intro page is in English and German (owner choice 2026-12-17).

## Product Purpose

wiki-end is LLM Wiki (desktop app by nashsu, GPL-3.0) as a web app. Each user runs it in their own Cloudflare account on the free plan. You add documents, an AI turns them into a linked wiki of Markdown pages, and Claude connects over MCP to read, search and write pages. Success: a visitor installs their own copy and connects Claude to it.

## Positioning

- Self-hosted in the visitor's own Cloudflare account: their data and quota, nobody else's. wiki.tktf.at hosts nothing but the intro.
- Claude itself is the AI over MCP, so no AI key is needed for that path.
- Same screens as the LLM Wiki desktop app, reachable from any browser.

## Operating Context

Install paths: the Deploy to Cloudflare button (not yet tested), or from a computer with git, Node 22+ and `npx wrangler` (proven on the owner's account since 2026-12-14). Sign-in with Google (owner's live setup) or an owner password. Claude connects at `<wiki>/mcp` with OAuth; write access is a separate tick box.

## Capabilities and Constraints

- Works: pages, files, search, link graph, history; MCP read/search/write; reading PDF, Word, PowerPoint, Excel (incl. old .doc/.xls/.ppt/.xlsb), OpenDocument, EPUB, MOBI, RTF; export/import.
- Built but not yet tried with real paid services: in-app AI ingest and chat, embeddings, web search, MinerU.
- Not available on the web: AnyTXT, Claude Code/Codex as provider, web clipper, watched folders.
- Free plan limits apply (see README "Free plan limits").

## Brand Commitments

- Product name "wiki-end" (lowercase). Credit LLM Wiki and nashsu clearly; GPL-3.0.
- Public code: github.com/michoder26-cloud/wiki-end.
- The owner rejects template- or AI-looking design; it must feel hand-made.

## Evidence on Hand

- The owner's own running wiki-end (60+ pages, Claude writes to it daily) — its content is private; screenshots must use demo content only.
- No users, testimonials, numbers or press. Do not invent any.

## Product Principles

1. Say plainly what is proven and what is not yet tested.
2. The visitor's own account, data and quota; never ours.
3. Credit the original project.
4. Fewest steps possible for the reader.
