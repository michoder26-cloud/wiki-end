---
version: 1
slug: "site-intro-index-html"
primary_target: "site-intro/index.html"
related_targets: ["site-intro/de/index.html"]
---

# wiki.tktf.at intro page

Scope: the whole intro + install page for wiki-end at wiki.tktf.at (site-intro/index.html, English; site-intro/de/index.html, German). Visitor mode: Persuade, with a Read-grade install guide.
Audience: people who already use Claude and want a wiki Claude can read and write, installed in their own Cloudflare account.
Action: install it (Deploy button, or the four commands), then connect Claude at <wiki>/mcp.
Proof on hand: real screenshots of wiki-end with demo content only; the GitHub repo; README facts. No users, numbers or testimonials exist.
Constraints: say what is proven and what is not yet tested; credit LLM Wiki / nashsu, GPL-3.0; no tracking; static files only.
Choice: the owner first picked a herbarium direction on 2026-12-17, then rejected it the same day. The shipped page is the "night desk" design below (draft C in style.css and js/main.js). The system is recorded in DESIGN.md and .impeccable/design.json.

## Direction contract (as shipped)

THESIS: Your documents become a web of knowledge. Cream paper sheets lie on a night-ink desk; a word on a sheet becomes a linked page, and one vermilion thread marks every link and Claude. Refuses the generic dev-tool landing: no gradients, no feature-card grid, no second accent.
OWN-WORLD: Night-ink ground (#0f1110) with two raised tonal steps and 1px hairlines; cream paper (#f1eee6) as the only light material, always a physical document with a soft drop shadow; vermilion (#ff5b34) only for links, Claude, the main button, focus and live states. Newsreader serif for headlines and numerals, Geist for text, Geist Mono for file names, versions, addresses and commands. Status drawn as dot shapes (filled, half, ring, bar), unproven parts named plainly with a dashed "not tried yet" tag.
STORY: The visitor sees a demo PDF page with its key words underlined in vermilion, scrolls into a pinned GSAP ScrollTrigger story where the page breaks into five linked page chips and Claude arrives over a dashed MCP line, reads one page and writes a new one, then sees the real screens, an honest status register, four numbered install steps, the free-plan limits and the credit to LLM Wiki by nashsu.
FIRST VIEWPORT: Left, the h1 "Your documents, filed into a wiki Claude can read and write." with "Claude" in italic vermilion, the lead, the fact that it runs in your own Cloudflare account, the vermilion "Install it in your account" button and a quiet GitHub button, and a mono meta line (version 0.6.13, GPL-3.0). Right, a fanned stack of three paper sheets showing hive-notes.pdf with its marked words drawing their underlines in, and a mono list of file types below.
FORM: Editorial long page on a dark desk; asymmetric two-column grids, hairline registers, one pinned scroll story (desktop only, at least 901px wide and 620px tall, no reduced motion; everyone else sees the finished graph).
Rejected: the herbarium direction (mounting board, sage folder bands, violet accession stamps, tape strips, determination labels), rejected by the owner on 2026-12-17. Do not bring it back.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
