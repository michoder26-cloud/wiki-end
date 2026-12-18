# Getting wiki-end seen: off-page plan (drafts only)

Written 17 December 2026. Nothing here has been posted, submitted or signed up for. Every text below is a draft for the owner to read, change and post personally. Each place's rules were read on its own page today where the page would load; where it would not, that is said.

Two things to settle before posting anywhere:

1. **Can people try it?** Hacker News and Product Hunt both expect a visitor to try the thing. wiki-end has no public demo; you install your own copy. The Deploy to Cloudflare button is not tested yet. Posting gets far more out of a tested one-click install. Test the button first, if possible.
2. **Keep the status honest everywhere.** Each text says what works, what is built but not tried with a real key, and what is not on the web. Do not drop those lines to make a post shorter; they are what makes the post believable.

## Where to list it, in order

| # | Place | Fits? | Cost | How | Rules checked |
|---|---|---|---|---|---|
| 1 | GitHub repo description + topics | yes | free | repo settings | n/a |
| 2 | Glama MCP server list | yes | free | "Add Server" on glama.ai/mcp/servers | page loaded, but its text had no submission steps |
| 3 | punkpeye/awesome-mcp-servers | yes | free | pull request | yes |
| 4 | Official MCP Registry | unclear | free | `mcp-publisher` command line tool | yes, one open question |
| 5 | Show HN | after the Deploy button works | free | news.ycombinator.com/submit | yes |
| 6 | Reddit r/selfhosted, r/ClaudeAI, r/mcp | yes | free | a post | **no: Reddit blocked automated reading** |
| 7 | Product Hunt | later | free | personal account with posting access | yes (intro page) |
| 8 | AlternativeTo | maybe | free (paid priority review exists, skip it) | "Suggest new application" | yes |
| 9 | A note to nashsu (LLM Wiki) | yes, polite | free | an issue or discussion on nashsu/llm_wiki | n/a |
| - | awesome-selfhosted | **no** | | | yes: excluded |
| - | mcp.so | **no** | $69 and up | | yes: paid only |
| - | PulseMCP | **no, for now** | | | yes: closed |
| - | Cloudflare Community | unknown | | | **no: the site returned 403** |
| - | Cloudflare "Built with" | **no** | | | yes: a customer case-study page, no way to submit |

Why the "no" rows:

- awesome-selfhosted excludes "software that depends on a specific cloud provider", and wiki-end runs only on Cloudflare. It also requires a first release more than 4 months old (wiki-end has run since 14 December 2026), and it bans machine- or LLM-generated contributions.
- mcp.so lists only after a one-time payment (Standard Listing $69, Launch Boost $99). No spending without the owner's say, and the free places come first.
- PulseMCP's submit page says it is not accepting new servers right now (page updated 3 September 2026) and points to the Official MCP Registry.
- Cloudflare Community (community.cloudflare.com) answered 403 to every page, so its categories and rules are unknown. Open it in a browser and look for a developers or show-and-tell category before posting.

---

## 1. GitHub repo (github.com/michoder26-cloud/wiki-end)

GitHub search and Google both read the repo's "About" box. Google ranks repos for "llm wiki github" (480 searches a month in the US): nashsu/llm_wiki sits at 2 and several other repos follow, so this box matters as much as the intro page.

Description (paste into About, Description):

> LLM Wiki (nashsu) as a self-hosted web app on Cloudflare Workers, free plan. Add documents, an AI files them into linked wiki pages, and Claude reads, searches and writes them over MCP. GPL-3.0.

Website: `https://wiki.tktf.at`

Topics (GitHub allows up to 20; lowercase with hyphens):

```
llm-wiki, mcp, mcp-server, model-context-protocol, claude, knowledge-base, wiki,
self-hosted, cloudflare-workers, durable-objects, second-brain, markdown,
personal-knowledge-management, llm, rag
```

Leave out `obsidian` until someone has opened an exported wiki in Obsidian.

## 2. Glama (glama.ai/mcp/servers)

The page loaded and shows an "Add Server" button, but its text has no submission steps, so the exact process is not known. awesome-mcp-servers (next item) requires a Glama listing link in its pull request, so this comes first. Use the GitHub description above as the listing text.

## 3. punkpeye/awesome-mcp-servers

Rules (CONTRIBUTING.md, read today):
- For servers "with a public GitHub repository"; remote-only services go to a separate list. wiki-end has a public repo, so this list fits.
- The pull request must include a link to the server's Glama listing (in the line or as a README badge). It is checked before merge.
- One server per line, alphabetical within its category, in the README's existing style.
- Markers: 📇 TypeScript/JavaScript, ☁ cloud service, 🏠 local service.

Category: `Knowledge & Memory`.

Line to paste (put the Glama badge where the other lines have theirs):

```
- [michoder26-cloud/wiki-end](https://github.com/michoder26-cloud/wiki-end) 📇 ☁ - LLM Wiki as a self-hosted web app on your own Cloudflare account (free plan). Remote MCP server with OAuth: list, read and search wiki pages and sources, get the link graph, and write pages when you allow it.
```

Pull request title: `Add wiki-end (self-hosted LLM Wiki with remote MCP server)`

Pull request text:

> Adds wiki-end to Knowledge & Memory. It is the LLM Wiki desktop app by nashsu made into a web app that each person deploys to their own Cloudflare account. The MCP endpoint is `https://<your-worker>/mcp` with OAuth; write access is a separate scope. GPL-3.0. Glama listing: <link>.

## 4. Official MCP Registry (github.com/modelcontextprotocol/registry)

What the README says: publishing is not done through a pull request; you run the `mcp-publisher` tool from your own project. The name space must be proven, for example `io.github.michoder26-cloud/wiki-end` by signing in as that GitHub user. The registry is a preview, and the README warns about possible data resets.

Open question: every wiki-end user has a different MCP address (`https://wiki-end.<you>.workers.dev/mcp`), and wiki-end is not an npm or Docker package. I could not confirm that the registry accepts a server with no fixed address and no package. Read the registry's quickstart and the server.json format before starting. If it needs one fixed URL, skip this item.

## 5. Show HN (news.ycombinator.com)

Rules (showhn.html, read today):
- Make it easy to try "ideally without barriers such as signups or emails."
- "If your work isn't ready for users to try out, please don't do a Show HN."
- "Don't post quickly-generated one-offs"; the work should be non-trivial.
- The title starts with "Show HN". Do not ask anyone to upvote or comment.

Wait until the Deploy to Cloudflare button is tested; that is the closest wiki-end gets to "try it". Link the GitHub repo, since HN readers want the code; wiki.tktf.at is the second link.

Title (under 80 characters):

```
Show HN: wiki-end, LLM Wiki as a self-hosted web app Claude can read and write
```

First comment, posted by the owner right after submitting:

> wiki-end is nashsu's LLM Wiki desktop app (GPL-3.0) moved to the web. You deploy it to your own Cloudflare account on the Workers free plan. The wiki lives in one Durable Object with SQLite storage, and Claude connects at /mcp with OAuth to list, read, search and write pages. Write access is a separate box you tick.
>
> What works today: pages, files, search, the link graph, file history, export and import, and reading PDF, Word, PowerPoint, Excel, EPUB and RTF in the browser. Claude over MCP is tested with Claude Code, not yet from claude.ai. The in-app AI filing and chat are built but not yet tried with a real API key; you don't need them if Claude is your AI. Watched folders and the web clipper are not available on the web.
>
> I run it every day on my own account. The README has the free plan limits and a status table. Bug reports are welcome on GitHub.

(Change "I run it every day" if that is not how the owner wants to say it. PRODUCT.md says the owner's own wiki has 60+ pages and Claude writes to it daily.)

## 6. Reddit: r/selfhosted, r/ClaudeAI, r/mcp

Reddit refused every automated request, including old.reddit.com and the rules.json pages. The rules of these subreddits are **not checked**. Before posting, open each subreddit in a browser, read the Rules in the sidebar and look for: a set day for self-promotion, a required flair, a rule about AI-built projects, and whether links to your own project are allowed. Post in one subreddit at a time, a few days apart, and answer comments.

Note: r/selfhosted readers may object that a Cloudflare-only app is not "self-hosted" in the run-it-on-your-own-server sense. Say it in the post yourself, as below.

### r/selfhosted

Title:

```
wiki-end: LLM Wiki as a web app you deploy to your own Cloudflare account (free plan), with an MCP server for Claude
```

Text:

> Fair warning first: this is "self-hosted" in your own Cloudflare account, not on your own hardware. It is a Cloudflare Worker plus one Durable Object, on the Workers free plan. Nothing runs on my side; the site at wiki.tktf.at is only an intro page.
>
> It is nashsu's LLM Wiki desktop app (GPL-3.0) made into a web app: you add documents, an AI files them into linked Markdown pages, and you get pages, files, search, a link graph and file history in the browser. Claude can connect over MCP to read, search and write pages.
>
> Status: running daily on my own account since 14 December. The install from a computer (git, Node 22, `npx wrangler`) is proven; the Deploy button is not tried yet. The in-app AI features are built but not tried with a real key. Free plan limits are in the README.
>
> Code: https://github.com/michoder26-cloud/wiki-end

### r/ClaudeAI

Title:

```
I made a wiki Claude can read and write over MCP, hosted in your own Cloudflare account
```

Text:

> wiki-end is the LLM Wiki desktop app by nashsu, turned into a web app. You deploy it to your own Cloudflare account (free plan). Then you add it to Claude as a custom connector at https://wiki-end.<you>.workers.dev/mcp, or with `claude mcp add --scope user --transport http wiki-end https://wiki-end.<you>.workers.dev/mcp`.
>
> Claude can list projects and files, read pages and sources, search, get the link graph, and write pages if you tick "write" when signing in. A page Claude writes shows up in an open browser tab within about 30 seconds.
>
> Tested with Claude Code. I have not tried it from claude.ai yet; if you do, please tell me how it went.
>
> GPL-3.0, code and install steps: https://github.com/michoder26-cloud/wiki-end

### r/mcp

Title:

```
wiki-end: remote MCP server (OAuth, read/search/write) for a self-hosted LLM Wiki on Cloudflare Workers
```

Text:

> A remote MCP server you deploy yourself: a Cloudflare Worker with one Durable Object (SQLite) holding the wiki files. OAuth sign-in; MCP tokens are tied to your wiki's address, and write access is its own scope that you can untick. Tools cover listing projects and files, reading pages and sources, search, the link graph and writing pages. It never overwrites a page unless asked to.
>
> The wiki itself is nashsu's LLM Wiki app (GPL-3.0) running in the browser. Free plan limits and a feature status table are in the README: https://github.com/michoder26-cloud/wiki-end

## 7. Product Hunt

Rules (help article "How to post a product", read today): a personal account is needed ("Company accounts can't post products"), new accounts must first get posting access, and no hunter is needed. You can save a draft. The full launch guide was not read.

Do this last, after HN and Reddit have shown which questions people ask, and after the Deploy button works.

Name: `wiki-end`

Tagline (Product Hunt limits taglines; check the current limit in the form):

```
LLM Wiki in your own Cloudflare account, for Claude
```

Description:

> wiki-end is the LLM Wiki desktop app by nashsu as a web app. You install it in your own Cloudflare account on the free plan. Add PDFs, Word files or slides, an AI files them into linked wiki pages, and Claude reads, searches and writes those pages over MCP. Your data stays in your account. Free software, GPL-3.0.

First comment: reuse the HN comment above.

Pictures: `og.png` and the two real screenshots (`img/wiki-graph.webp`, `img/wiki-page.webp`). Demo content only.

## 8. AlternativeTo

Rules (FAQ, read today): sign in and verify your email, then use "Suggest new application". They "decline a lot of submissions"; among the declined kinds are "other basic tools built on an LLM", clone scripts and repackaged apps. Open source, self-hosted web apps are accepted. English only. No links, emails or addresses in the description (links go in their own fields). A paid priority review exists and does not buy approval; skip it.

Risk: "repackaged apps" could be read to cover a web port of another app. Say plainly that it is a port with new parts (the web server, storage and the MCP server).

Description:

> wiki-end runs the LLM Wiki app in the browser. Each user deploys it to their own Cloudflare account on the free plan. Documents (PDF, Word, PowerPoint, Excel, EPUB, RTF) are filed into linked Markdown wiki pages with search, a link graph and file history. A built-in MCP server lets Claude read, search and write pages. Port of the LLM Wiki desktop app by nashsu, with a new web server, storage and MCP server. GPL-3.0.

Platforms: Self-Hosted, Web. License: Open Source. Alternative to: the LLM Wiki desktop app if it is listed there; do not claim to replace Notion or Obsidian.

## 9. A note to nashsu

Not a listing, but the most natural link: people who find nashsu/llm_wiki (rank 5 for "llm wiki" in the US, 7 in Germany) may want a web version. Open a GitHub Discussion if the repo has them, otherwise an issue, and ask; do not expect a link.

Title: `A web version of LLM Wiki (wiki-end), with thanks`

Text:

> Hi, thank you for LLM Wiki. I made a web version, wiki-end, that people deploy to their own Cloudflare account; Claude connects to it over MCP. It keeps your screens and credits you and the project in the README and on its page, under GPL-3.0 like the original: https://github.com/michoder26-cloud/wiki-end
>
> If you think it could help some of your users, a mention somewhere would be kind, but no pressure at all. And if anything in how I credit the project should change, please tell me.

---

## Google Search Console (the owner does this; needs the owner's Google account)

1. Open search.google.com/search-console.
2. If tktf.at is already there as a **Domain** property (it says "Domain" and shows `tktf.at` without https), wiki.tktf.at is already covered; skip to step 4.
3. Otherwise click "Add property":
   - Best: "Domain", type `tktf.at`, and add the TXT record Google shows in the Cloudflare dashboard (DNS, Add record, Type TXT, Name `@`). This covers all subdomains.
   - Or: "URL prefix", type `https://wiki.tktf.at/`, and verify with the DNS record or an HTML file. The HTML file would go into `site-intro/` and needs a deploy.
4. Left menu "Sitemaps": enter `https://wiki.tktf.at/sitemap.xml`, Submit. It should show "Success" and 2 pages after a while.
5. "URL inspection" at the top: paste `https://wiki.tktf.at/`, then "Request indexing". Do the same for `https://wiki.tktf.at/de/`.
6. After about a week: "Pages" report, both URLs under "Indexed". Then "Performance" for the queries in SEO-PLAN.md section 10.

## Bing Webmaster Tools (also feeds ChatGPT search and Copilot)

1. Open bing.com/webmasters and sign in (a Microsoft, Google or Facebook account works).
2. Choose "Import from Google Search Console" if step 3 above is done; it copies the verified site and sitemaps. Otherwise "Add site" with `https://wiki.tktf.at/` and verify with a DNS record in Cloudflare.
3. "Sitemaps": submit `https://wiki.tktf.at/sitemap.xml` if it was not imported.
4. "URL Inspection": check `https://wiki.tktf.at/` and `https://wiki.tktf.at/de/`; use "Request indexing" if offered.
5. Optional: IndexNow, which tells Bing about changes right away. Not needed for two pages.

## Before any post: checklist

- [ ] `*.md` is added to `site-intro/.assetsignore` (SEO-PLAN.md section 8), so this file and SEO-PLAN.md are not public.
- [ ] Deploy button tested, or every text keeps "not tried yet".
- [ ] Status lines in each text match the current README.
- [ ] Subreddit rules read in a browser.
- [ ] og.png shows when the link is pasted into a chat.
