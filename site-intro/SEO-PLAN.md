# SEO plan for wiki.tktf.at

Written 17 December 2026. Pages: `/` (English) and `/de/` (German). One product, one page per language.

This file is a plan. It changes nothing in `index.html` or `de/index.html`; whoever finishes those pages copies the tags below into their `<head>` and decides on the wording suggestions.

## 1. What people search for (Ubersuggest, free plan)

Ubersuggest's free plan allows 3 keyword reports a day; all 3 were used today (two suggestion lists and one keyword overview). SERP lookups came from Ubersuggest's stored results and did not count against the limit; the date of each stored SERP is given. No paid tool was used. Volume = average monthly searches. SD = Ubersuggest SEO difficulty (0 to 100). Ubersuggest gives intent as codes; I read 1 as informational and 2 as commercial, which matches its own label "Informational" for claude second brain.

### English, United States

| Keyword | Volume | SD | Intent (Ubersuggest) | Use on our page |
|---|---|---|---|---|
| llm wiki | 8,100 | 44 | informational | main topic, but see the note below |
| karpathy llm wiki | 4,400 | 37 | commercial | mention the credit chain only |
| llm wiki karpathy | 1,300 | 46 | commercial | same |
| llm wiki github | 480 | 51 | commercial | yes: we are a GitHub project |
| claude second brain | 390 | 36 | informational | yes, secondary |
| self hosted wiki | 320 | 30 | informational / commercial | yes, secondary |
| obsidian llm wiki | 170 | 46 | commercial | only as a fact (vault compatible, see section 9) |
| llm wiki skill | 170 | 37 | informational | no |
| llm wiki obsidian | 140 | 46 | commercial | same as obsidian llm wiki |
| what is llm wiki | 90 | 44 | informational | answer it in one sentence on the page |
| mcp knowledge base | 30 | 29 | informational / commercial | yes, small but exact |

Ubersuggest also listed these as related searches, with no volume shown (treat them as "exists, size unknown"): self hosted llm wiki, llm wiki web ui, hosted llm wiki, llm wiki app, mcp for llm wiki, llm wiki with claude, can claude integrate with the llm wiki, llm wiki claude code, llm wiki second brain, llm wiki knowledge base, github mcp knowledge base, best self hosted wiki, free self hosted wiki.

"claude second brain" over four months: 480 (Aug), 320 (Sep), 720 (Oct), 390 (Nov 2026).

### German, Germany

| Keyword | Volume | SD | Intent | Use on our page |
|---|---|---|---|---|
| mcp server | 14,800 | 12 | commercial | too broad as a target; use the words naturally |
| llm wiki | 2,400 | 27 | informational | main topic |
| karpathy llm wiki | 880 | 31 | commercial | credit chain only |
| was ist ein mcp server | 880 | 16 | informational | no (a glossary query, not us) |
| llm wiki karpathy | 480 | 30 | commercial | same |
| claude mcp server | 390 | 12 | commercial | yes, secondary |
| andrej karpathy llm wiki | 260 | 31 | commercial | no |

Listed without volume: wiki selbst hosten (no data at all), mcp server wiki, obsidian mcp server, mcp server memory, mcp server for documentation, claude mcp server hinzufügen, llm wiki obsidian, github llm wiki, llm wiki erstellen. German searchers use the English terms ("llm wiki", "mcp server"), so the German page should keep those words as they are and not translate them.

### Who ranks today (what Google wants to show)

- **llm wiki, US** (stored 2026-11-07): 1 Karpathy's gist, 2 an AI Overview, 3 llm-wiki.net, 4 a Towards AI article, 5 github.com/nashsu/llm_wiki, then Reddit, Medium, YouTube and how-to blogs. Mostly explainers and guides; one product repo.
- **llm wiki, DE** (2026-11-10): AI Overview first, then the Karpathy gist, codecentric.de and florian-gahn.de articles, llm-wiki.net, a video block, nashsu/llm_wiki at 7, Reddit, datacamp.com/de.
- **llm wiki github, US** (2026-11-22): 1 Karpathy gist, 2 nashsu/llm_wiki, then other GitHub repos (praneybehl, atomicstrata, microsoft/llmwiki, nvk, ussumant). Here Google wants repositories, so our GitHub repo is the page that can rank, not wiki.tktf.at.
- **self hosted wiki, US** (2026-12-01): AI Overview, r/selfhosted thread, Wiki.js, Self-Hosted Show wiki, Stack Exchange, "best tools" lists, DokuWiki, LeafWiki on GitHub. Lists and product homepages.
- **claude second brain, US** (2026-11-30): AI Overview, r/ClaudeCowork thread, video block, a GitHub starter kit, tutorials on nextwork.ai, Substack, Medium, LinkedIn, every.to, mindstudio.ai. How-to content.
- **obsidian mcp server, US** (2026-11-20): Obsidian plugin pages, GitHub MCP servers, Reddit, the Obsidian forum, Docker Hub, PulseMCP's list.
- **claude mcp server, DE** (2026-11-19): AI Overview, code.claude.com/docs/de/mcp, "best MCP servers" lists, Claude support docs, GitHub lists, claudemcp.org directory.
- **mcp knowledge base**: Ubersuggest had no stored SERP.

### What this means

1. "llm wiki" is the one term with real volume in both languages, but almost every result is about Karpathy's idea or nashsu's desktop app. Our page can honestly be "the web version of LLM Wiki", and that is how it should present itself. It will not outrank the gist or nashsu's repo, and should not try.
2. Product homepages do rank for "self hosted wiki" (Wiki.js, DokuWiki, LeafWiki), so a clear product page fits that query. It is a crowded list query; expect slow progress.
3. "claude second brain", "mcp knowledge base" and "claude mcp server" are small, low-difficulty and close to what wiki-end does. These are the realistic first wins, together with long-tail phrases like "self hosted llm wiki" and "llm wiki web ui".
4. Many results come from Reddit, GitHub and directories. Off-page listings (see VISIBILITY.md) matter more here than on-page tuning.

## 2. Keyword clusters (one page per language, no cannibalization)

| Cluster | Primary | Supporting | Target page |
|---|---|---|---|
| A. LLM Wiki as a web app | llm wiki (8,100 US / 2,400 DE) | self hosted llm wiki, llm wiki web ui, llm wiki app, hosted llm wiki, what is llm wiki | `/` and `/de/` |
| B. Claude memory / second brain | claude second brain (390) | llm wiki with claude, can claude integrate with the llm wiki, llm wiki second brain, llm wiki claude code | `/` (DE: claude mcp server, 390) |
| C. MCP knowledge base | mcp knowledge base (30) | mcp for llm wiki, github mcp knowledge base, mcp server wiki, mcp server memory, obsidian mcp server | `/` and `/de/` |
| D. Self-hosted wiki | self hosted wiki (320) | free self hosted wiki, best self hosted wiki (list query: comes from lists, not our page) | `/` |
| E. Repository | llm wiki github (480) | karpathy llm wiki github | the GitHub repo (description + topics, see VISIBILITY.md) |
| Not ours | karpathy llm wiki (4,400), was ist ein mcp server (880), figma/jira/... mcp server | | do not target; Karpathy is named only as credit |

One page carries A to D. That is fine for a single product page as long as the H1 is about A and the sections answer B, C and D in plain words.

## 3. Search intent and what the page must answer

Someone who searches these terms wants to know, in this order: what it is, whether Claude can use it, where the data lives, whether it costs money, what works and what does not, and how to install it. The current section order (how it works, screens, status, install, limits, credit) already covers this. The missing piece is a short, quotable "what is wiki-end" sentence near the top and a visible Q&A block (section 7).

## 4. Title, description, H1 and H2

### English `/`

- `<title>` (54 chars): `wiki-end: LLM Wiki as a self-hosted web app for Claude`
- Alternative if "MCP" must be in the title (60 chars): `wiki-end: self-hosted LLM Wiki with an MCP server for Claude`
- Meta description (150 chars): `LLM Wiki by nashsu as a web app in your own Cloudflare account, on the free plan. Claude reads, searches and writes your wiki pages over MCP. GPL-3.0.`

Current title is 61 chars and leaves out "LLM Wiki" and "self-hosted"; the current description is about 230 chars, so Google cuts it.

H1 suggestion (keep the designer's line if it reads better, but get "LLM Wiki" into the H1 or the sentence right under it): `LLM Wiki in your browser, in your own Cloudflare account.` A plain lead paragraph right below it, written to be quoted: "wiki-end is the LLM Wiki desktop app by nashsu, made into a web app. You install it in your own Cloudflare account on the free plan; Claude reads, searches and writes its pages over MCP."

H2 suggestions (only where a search term fits naturally):

| Now | Suggestion |
|---|---|
| How one file becomes linked pages. | keep |
| The screens you know from LLM Wiki, in any browser. | keep (has "LLM Wiki") |
| What works today, and what nobody has tried yet. | keep; add a short H3 "Claude over MCP" inside it if it is not there |
| Install it in your own Cloudflare account. | `Install your own self-hosted wiki on Cloudflare` |
| What the free plan covers. | `What the Cloudflare free plan covers` |
| Built on LLM Wiki by nashsu. | keep, and add one line: LLM Wiki follows Andrej Karpathy's LLM Wiki pattern (this is stated in the README; link the gist) |
| (new) | `Questions` with the Q&A from section 7 |

### German `/de/`

- `<title>` (56 chars): `wiki-end: LLM Wiki als Web-App mit MCP-Server für Claude`
- Meta description (147 chars): `LLM Wiki von nashsu als Web-App in deinem eigenen Cloudflare-Konto, im kostenlosen Tarif. Claude liest, durchsucht und schreibt dein Wiki über MCP.`

The current German title is about 97 chars. H1 idea: `LLM Wiki im Browser, in deinem eigenen Cloudflare-Konto.` Keep "LLM Wiki", "MCP-Server" and "Claude" in English form; do not write "Sprachmodell-Wiki". H2 for install: `Dein eigenes Wiki auf Cloudflare installieren`. Add `Fragen` with the German Q&A.

## 5. Canonical and hreflang

Every page names itself as canonical and lists all three alternates, including itself. Same block on both pages except the canonical line. The current pages have `en` and `de` but no `x-default`; add it.

English `/`:

```html
<link rel="canonical" href="https://wiki.tktf.at/">
<link rel="alternate" hreflang="en" href="https://wiki.tktf.at/">
<link rel="alternate" hreflang="de" href="https://wiki.tktf.at/de/">
<link rel="alternate" hreflang="x-default" href="https://wiki.tktf.at/">
```

German `/de/`:

```html
<link rel="canonical" href="https://wiki.tktf.at/de/">
<link rel="alternate" hreflang="en" href="https://wiki.tktf.at/">
<link rel="alternate" hreflang="de" href="https://wiki.tktf.at/de/">
<link rel="alternate" hreflang="x-default" href="https://wiki.tktf.at/">
```

Rules: always the trailing slash (`/de/`, never `/de`); `https://` only; `<html lang="en">` and `<html lang="de">`. The same set is in `sitemap.xml`. Both places agree, which is allowed. Use plain `en` and `de` without a region: the pages are for all English and all German speakers.

Check after deploy: `https://wiki.tktf.at/de` (no slash) should redirect to `/de/`. Cloudflare static assets normally do this, but it was not tested.

## 6. Open Graph and Twitter / X

Share image: `og.png`, 1200x630, made from the real demo screenshot (`drafts/c/img/wiki-graph.webp`) with the name and one line. 179 KB. It must be served at `https://wiki.tktf.at/og.png` (it sits in the site root next to `index.html`).

English:

```html
<meta property="og:type" content="website">
<meta property="og:site_name" content="wiki-end">
<meta property="og:url" content="https://wiki.tktf.at/">
<meta property="og:title" content="wiki-end: LLM Wiki as a self-hosted web app for Claude">
<meta property="og:description" content="LLM Wiki as a web app in your own Cloudflare account. Claude reads, searches and writes your pages over MCP.">
<meta property="og:locale" content="en_US">
<meta property="og:locale:alternate" content="de_DE">
<meta property="og:image" content="https://wiki.tktf.at/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="wiki-end next to the link graph of a demo wiki about alpine plants">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="wiki-end: LLM Wiki as a self-hosted web app for Claude">
<meta name="twitter:description" content="LLM Wiki as a web app in your own Cloudflare account. Claude reads, searches and writes your pages over MCP.">
<meta name="twitter:image" content="https://wiki.tktf.at/og.png">
<meta name="twitter:image:alt" content="wiki-end next to the link graph of a demo wiki about alpine plants">
```

German (same image; the text on it is English, which is fine for a product name and one line, or make an `og-de.png` later with the German line):

```html
<meta property="og:type" content="website">
<meta property="og:site_name" content="wiki-end">
<meta property="og:url" content="https://wiki.tktf.at/de/">
<meta property="og:title" content="wiki-end: LLM Wiki als Web-App mit MCP-Server für Claude">
<meta property="og:description" content="LLM Wiki als Web-App in deinem eigenen Cloudflare-Konto. Claude liest, durchsucht und schreibt deine Seiten über MCP.">
<meta property="og:locale" content="de_DE">
<meta property="og:locale:alternate" content="en_US">
<meta property="og:image" content="https://wiki.tktf.at/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="wiki-end neben dem Linkgraphen eines Demo-Wikis über Alpenpflanzen">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="wiki-end: LLM Wiki als Web-App mit MCP-Server für Claude">
<meta name="twitter:description" content="LLM Wiki als Web-App in deinem eigenen Cloudflare-Konto. Claude liest, durchsucht und schreibt deine Seiten über MCP.">
<meta name="twitter:image" content="https://wiki.tktf.at/og.png">
<meta name="twitter:image:alt" content="wiki-end neben dem Linkgraphen eines Demo-Wikis über Alpenpflanzen">
```

The current pages point `og:image` at `img/wiki-graph.webp`. Some share previews (older Facebook, LinkedIn, some chat apps) do not show WebP; a PNG is safer.

## 7. Structured data (JSON-LD)

Put each block in a `<script type="application/ld+json">` in the `<head>`. The CSP in `_headers` (`script-src 'self'`) does not block it: a JSON-LD block is data, the browser never runs it. It must be written into the HTML file itself, not added by JavaScript.

Notes:
- `codeRepository` belongs to `SoftwareSourceCode`, not to `SoftwareApplication`, so the repo is a second node that points to the app with `targetProduct`. The app also links the repo with `sameAs`.
- `offers` has `price` "0" with `priceCurrency` (Google wants the currency whenever a price is given). It says the software is free; it says nothing about Cloudflare's own plans.
- No `aggregateRating` or `review`: there are none, and we never invent them. Without one of those Google shows no software rich result. The markup is still worth having, because it states the facts (name, version, license, origin) in a form search engines and AI tools read easily.
- `applicationCategory` "ReferenceApplication" is one of the category values Google lists for apps, as far as I know; I did not re-read Google's page today, so check it in the Rich Results Test after deploy.
- No author or publisher node: the owner has not chosen a public name for that. Add an `author` later if wanted.
- Update `softwareVersion` and `dateModified` with every release.

### English `/`

```json
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": "https://wiki.tktf.at/#website",
      "url": "https://wiki.tktf.at/",
      "name": "wiki-end",
      "inLanguage": ["en", "de"]
    },
    {
      "@type": "WebPage",
      "@id": "https://wiki.tktf.at/#webpage",
      "url": "https://wiki.tktf.at/",
      "name": "wiki-end: LLM Wiki as a self-hosted web app for Claude",
      "description": "LLM Wiki by nashsu as a web app in your own Cloudflare account, on the free plan. Claude reads, searches and writes your wiki pages over MCP. GPL-3.0.",
      "inLanguage": "en",
      "isPartOf": { "@id": "https://wiki.tktf.at/#website" },
      "about": { "@id": "https://wiki.tktf.at/#software" },
      "primaryImageOfPage": {
        "@type": "ImageObject",
        "url": "https://wiki.tktf.at/og.png",
        "width": 1200,
        "height": 630
      },
      "dateModified": "2026-12-17"
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://wiki.tktf.at/#software",
      "name": "wiki-end",
      "description": "The LLM Wiki desktop app by nashsu, made into a web app that each person installs in their own Cloudflare account on the free plan. You add documents, an AI files them into linked wiki pages, and Claude reads, searches and writes pages over MCP.",
      "url": "https://wiki.tktf.at/",
      "image": "https://wiki.tktf.at/og.png",
      "screenshot": "https://wiki.tktf.at/img/wiki-graph.webp",
      "applicationCategory": "ReferenceApplication",
      "applicationSubCategory": "Self-hosted wiki and knowledge base with an MCP server",
      "operatingSystem": "Web (Cloudflare Workers)",
      "softwareVersion": "0.6.13",
      "license": "https://www.gnu.org/licenses/gpl-3.0.html",
      "isAccessibleForFree": true,
      "inLanguage": "en",
      "offers": {
        "@type": "Offer",
        "price": "0",
        "priceCurrency": "USD"
      },
      "isBasedOn": {
        "@type": "SoftwareApplication",
        "name": "LLM Wiki",
        "url": "https://github.com/nashsu/llm_wiki",
        "author": { "@type": "Person", "name": "nashsu", "url": "https://github.com/nashsu" }
      },
      "sameAs": ["https://github.com/michoder26-cloud/wiki-end"]
    },
    {
      "@type": "SoftwareSourceCode",
      "@id": "https://wiki.tktf.at/#code",
      "name": "wiki-end source code",
      "codeRepository": "https://github.com/michoder26-cloud/wiki-end",
      "license": "https://www.gnu.org/licenses/gpl-3.0.html",
      "programmingLanguage": "TypeScript",
      "runtimePlatform": "Cloudflare Workers",
      "targetProduct": { "@id": "https://wiki.tktf.at/#software" }
    }
  ]
}
```

### German `/de/`

```json
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": "https://wiki.tktf.at/#website",
      "url": "https://wiki.tktf.at/",
      "name": "wiki-end",
      "inLanguage": [
        "en",
        "de"
      ]
    },
    {
      "@type": "WebPage",
      "@id": "https://wiki.tktf.at/de/#webpage",
      "url": "https://wiki.tktf.at/de/",
      "name": "wiki-end: LLM Wiki als Web-App mit MCP-Server für Claude",
      "description": "LLM Wiki von nashsu als Web-App in deinem eigenen Cloudflare-Konto, im kostenlosen Tarif. Claude liest, durchsucht und schreibt dein Wiki über MCP.",
      "inLanguage": "de",
      "isPartOf": {
        "@id": "https://wiki.tktf.at/#website"
      },
      "about": {
        "@id": "https://wiki.tktf.at/de/#software"
      },
      "primaryImageOfPage": {
        "@type": "ImageObject",
        "url": "https://wiki.tktf.at/og.png",
        "width": 1200,
        "height": 630
      },
      "dateModified": "2026-12-17"
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://wiki.tktf.at/de/#software",
      "name": "wiki-end",
      "description": "Die Desktop-App LLM Wiki von nashsu als Web-App, die jede Person in ihrem eigenen Cloudflare-Konto im kostenlosen Tarif installiert. Du fügst Dokumente hinzu, eine KI ordnet sie in verlinkte Wiki-Seiten, und Claude liest, durchsucht und schreibt die Seiten über MCP.",
      "url": "https://wiki.tktf.at/de/",
      "image": "https://wiki.tktf.at/og.png",
      "screenshot": "https://wiki.tktf.at/img/wiki-graph.webp",
      "applicationCategory": "ReferenceApplication",
      "applicationSubCategory": "Selbst gehostetes Wiki und Wissensdatenbank mit MCP-Server",
      "operatingSystem": "Web (Cloudflare Workers)",
      "softwareVersion": "0.6.13",
      "license": "https://www.gnu.org/licenses/gpl-3.0.html",
      "isAccessibleForFree": true,
      "inLanguage": "de",
      "offers": {
        "@type": "Offer",
        "price": "0",
        "priceCurrency": "USD"
      },
      "isBasedOn": {
        "@type": "SoftwareApplication",
        "name": "LLM Wiki",
        "url": "https://github.com/nashsu/llm_wiki",
        "author": {
          "@type": "Person",
          "name": "nashsu",
          "url": "https://github.com/nashsu"
        }
      },
      "sameAs": [
        "https://github.com/michoder26-cloud/wiki-end"
      ]
    },
    {
      "@type": "SoftwareSourceCode",
      "@id": "https://wiki.tktf.at/de/#code",
      "name": "Quellcode von wiki-end",
      "codeRepository": "https://github.com/michoder26-cloud/wiki-end",
      "license": "https://www.gnu.org/licenses/gpl-3.0.html",
      "programmingLanguage": "TypeScript",
      "runtimePlatform": "Cloudflare Workers",
      "targetProduct": {
        "@id": "https://wiki.tktf.at/de/#software"
      }
    }
  ]
}
```

### FAQPage: only if the Q&A is visible on the page

Google stopped showing FAQ rich results for all sites on 7 May 2026, so this markup brings no special Google result. Add it only if the page gets a visible "Questions" / "Fragen" section with exactly this text; markup for text that is not on the page breaks Google's rules. Its value is that it hands the same plain answers to other search and AI tools. If the page does not show the Q&A, leave this out.

Every answer below comes from README.md, PRODUCT.md or BRIEF-COMMON.md. Before publishing, check the "not yet tried" parts against the README; they change as things get tested.

English:

```json
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "@id": "https://wiki.tktf.at/#faq",
  "inLanguage": "en",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "What is wiki-end?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "wiki-end is the LLM Wiki desktop app by nashsu, made into a web app. You install it in your own Cloudflare account. You add documents, an AI files them into linked wiki pages, and Claude reads, searches and writes those pages over MCP."
      }
    },
    {
      "@type": "Question",
      "name": "Does wiki-end cost anything?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "The code is free software under GPL-3.0, and wiki-end is built to stay within the Cloudflare Workers Free plan: 100,000 rows written and 5,000,000 rows read per day, 5 GB of storage and 25 MiB per upload."
      }
    },
    {
      "@type": "Question",
      "name": "Do I need an AI API key?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Not for Claude over MCP: there, Claude itself is the AI. The AI filing and chat inside the app use your own provider key; that part is built but not yet tried with a real key."
      }
    },
    {
      "@type": "Question",
      "name": "Where is my data stored?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "In your own Cloudflare account, in one Durable Object with SQLite storage. wiki.tktf.at only hosts this intro page; no wiki or data runs on it."
      }
    },
    {
      "@type": "Question",
      "name": "How do I connect Claude to my wiki?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Add https://wiki-end.<you>.workers.dev/mcp as a custom connector in claude.ai (Settings, Connectors), or run: claude mcp add --scope user --transport http wiki-end https://wiki-end.<you>.workers.dev/mcp. Write access is a separate box you tick. Tested with Claude Code; not yet tried from claude.ai."
      }
    },
    {
      "@type": "Question",
      "name": "What does the web version leave out?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Watched folders, the web clipper, AnyTXT search, and Claude Code or Codex as the in-app AI. Almost every other desktop feature works in the browser; the status table on this page says which ones were tested."
      }
    }
  ]
}
```

German:

```json
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "@id": "https://wiki.tktf.at/de/#faq",
  "inLanguage": "de",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "Was ist wiki-end?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "wiki-end ist die Desktop-App LLM Wiki von nashsu als Web-App. Du installierst sie in deinem eigenen Cloudflare-Konto. Du fügst Dokumente hinzu, eine KI ordnet sie in verlinkte Wiki-Seiten, und Claude liest, durchsucht und schreibt diese Seiten über MCP."
      }
    },
    {
      "@type": "Question",
      "name": "Kostet wiki-end etwas?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Der Code ist freie Software unter GPL-3.0, und wiki-end ist so gebaut, dass es im kostenlosen Workers-Tarif von Cloudflare bleibt: 100.000 geschriebene und 5.000.000 gelesene Zeilen pro Tag, 5 GB Speicher und 25 MiB pro Upload."
      }
    },
    {
      "@type": "Question",
      "name": "Brauche ich einen KI-API-Schlüssel?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Nicht für Claude über MCP: Dort ist Claude selbst die KI. Das Einordnen und der Chat in der App nutzen deinen eigenen Anbieter-Schlüssel; dieser Teil ist gebaut, aber noch nicht mit einem echten Schlüssel ausprobiert."
      }
    },
    {
      "@type": "Question",
      "name": "Wo liegen meine Daten?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "In deinem eigenen Cloudflare-Konto, in einem Durable Object mit SQLite-Speicher. Auf wiki.tktf.at liegt nur diese Seite; dort läuft kein Wiki und es liegen keine Daten."
      }
    },
    {
      "@type": "Question",
      "name": "Wie verbinde ich Claude mit meinem Wiki?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Füge https://wiki-end.<du>.workers.dev/mcp in claude.ai als eigenen Connector hinzu (Einstellungen, Connectors), oder führe aus: claude mcp add --scope user --transport http wiki-end https://wiki-end.<du>.workers.dev/mcp. Schreibzugriff ist ein eigenes Kästchen, das du ankreuzt. Getestet mit Claude Code, von claude.ai aus noch nicht."
      }
    },
    {
      "@type": "Question",
      "name": "Was fehlt in der Web-Version?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Überwachte Ordner, der Web Clipper, die AnyTXT-Suche und Claude Code oder Codex als KI in der App. Fast alle anderen Funktionen der Desktop-App laufen im Browser; die Statustabelle auf dieser Seite sagt, welche getestet sind."
      }
    }
  ]
}
```

## 8. Technical checks

| Item | Status | Action |
|---|---|---|
| robots.txt | written | allows everyone, names Googlebot, Bingbot, OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot; points to the sitemap |
| sitemap.xml | written | `/` and `/de/` with hreflang alternates, lastmod 2026-12-17; change lastmod only when page content changes |
| llms.txt | written | optional. Google says it neither helps nor hurts in Google Search; other AI tools may read it. Keep it in step with the README |
| og.png | written | 1200x630, from the real screenshot |
| Canonical, hreflang | partly | add `x-default` and the full set to both pages |
| Files served by mistake | **fix before deploy** | `wrangler.jsonc` serves the whole `site-intro/` folder (`"directory": "."`). The existing `.assetsignore` already leaves out `wrangler.jsonc`, `.assetsignore`, `.wrangler` and `drafts`, but not Markdown files, so `SEO-PLAN.md` and `VISIBILITY.md` would go public at wiki.tktf.at/SEO-PLAN.md. Add one line `*.md` to `.assetsignore`. `llms.txt`, `robots.txt`, `sitemap.xml` and `og.png` must stay served. |
| 404 | ok | `not_found_handling: "404-page"` returns a real 404 status |
| HTTPS, HSTS, CSP | ok | already set in `_headers` |
| Content in plain HTML | ok | the page is static HTML; crawlers that do not run JavaScript see the text |
| Speed | not measured | measure after deploy with local Lighthouse (see owner's notes); the GSAP scripts are deferred |
| IndexNow (Bing) | optional | Bing Webmaster Tools can do this; not needed for two pages |

## 9. AI search (Google AI Overviews, ChatGPT, Perplexity, Claude)

Every SERP above except "llm wiki github" shows an AI Overview. Google says the way into AI answers is ordinary SEO, so the plan is the same as above, plus:

1. A quotable first paragraph: what wiki-end is, in two sentences, under the H1.
2. Facts with their status: the "works / built, not tried / not on the web" table is the most citable part of the page. Keep it as an HTML table or list, not as pictures.
3. Credit with links: nashsu's repo and Karpathy's gist. AI answers about "llm wiki" lean on those two sources, and a clear link to both tells them how wiki-end relates.
4. The same facts in several places people and AI tools read: the GitHub README (already), MCP directories, Reddit and Hacker News posts (VISIBILITY.md). The SERPs show Reddit, GitHub and directory pages ranking for almost every query.
5. Crawler access: `OAI-SearchBot` (ChatGPT search), `Claude-SearchBot` (Claude search) and `PerplexityBot` are allowed in robots.txt. Training crawlers (`GPTBot`, `ClaudeBot`, `Google-Extended`) are not blocked either; that is the owner's choice and has no effect on search.

About Obsidian: the README of the desktop app says its wiki folder works as an Obsidian vault. That was not checked for wiki-end, where files sit in a Durable Object; export gives a ZIP. Do not say "Obsidian-like" or "works with Obsidian" on the page until someone has opened an exported ZIP in Obsidian.

## 10. How we will know it worked

| Check | When | Where |
|---|---|---|
| Both pages indexed | 1 to 2 weeks after submitting the sitemap | Search Console, Pages report and URL Inspection |
| Impressions for "llm wiki" plus a modifier, "mcp knowledge base", "claude second brain", "self hosted llm wiki" | 4 to 8 weeks | Search Console, Performance, Queries |
| German page shown in Germany/Austria, English elsewhere | 4 weeks | Search Console, Performance, filter by page and country |
| No hreflang errors | after the first crawl | URL Inspection of `/de/` |
| Share preview shows og.png | right after deploy | paste the URL into a chat app, or use the LinkedIn Post Inspector |

If after 8 weeks the pages are indexed but show no impressions for these terms, the page wording is not the problem; the site has no links yet. Then VISIBILITY.md is the lever, not more on-page changes.
