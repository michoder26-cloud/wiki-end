---
name: wiki-end intro (wiki.tktf.at)
description: Documents on a night-ink desk become a web of linked pages, and a single vermilion thread marks every link and Claude.
colors:
  link: "#ff5b34"
  link-hover: "#ff7656"
  link-soft: "rgba(255, 91, 52, 0.14)"
  link-ink: "#170703"
  new-page-bed: "#2a1813"
  bg: "#0f1110"
  bg-2: "#161a18"
  bg-3: "#1d2220"
  line: "#2b312e"
  line-2: "#3a423e"
  ink: "#ecebe4"
  muted: "#a6aaa2"
  dim: "#7f837b"
  paper: "#f1eee6"
  paper-2: "#e4e0d5"
  paper-3: "#c9c5ba"
  paper-bar: "#cdc8bb"
  paper-ink: "#1b1b18"
  paper-text: "#2d2c28"
  paper-muted: "#6b6a62"
typography:
  display:
    fontFamily: "Newsreader, Iowan Old Style, Georgia, serif"
    fontSize: "clamp(2.6rem, 5.4vw, 5rem)"
    fontWeight: 400
    lineHeight: 1.02
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Newsreader, Iowan Old Style, Georgia, serif"
    fontSize: "clamp(2rem, 3.7vw, 3.3rem)"
    fontWeight: 400
    lineHeight: 1.06
    letterSpacing: "-0.02em"
  numeral:
    fontFamily: "Newsreader, Iowan Old Style, Georgia, serif"
    fontSize: "clamp(1.8rem, 3vw, 2.5rem)"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.01em"
    fontFeature: "\"lnum\", \"tnum\""
  title-serif:
    fontFamily: "Newsreader, Iowan Old Style, Georgia, serif"
    fontSize: "1.6rem"
    fontWeight: 400
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  paper-text:
    fontFamily: "Newsreader, Iowan Old Style, Georgia, serif"
    fontSize: "clamp(0.98rem, 1.25vw, 1.12rem)"
    fontWeight: 400
    lineHeight: 1.6
  title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.08rem"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.005em"
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: "\"ss01\""
  lead:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.06rem, 1.3vw, 1.2rem)"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.84rem"
    fontWeight: 400
    lineHeight: 1.6
  code:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.88rem"
    fontWeight: 400
    lineHeight: 1.75
rounded:
  sheet: "3px"
  tag: "3px"
  small: "4px"
  base: "6px"
  frame: "10px"
  pill: "14px"
spacing:
  s1: "0.25rem"
  s2: "0.5rem"
  s3: "0.75rem"
  s4: "1rem"
  s5: "1.5rem"
  s6: "2rem"
  s7: "3rem"
  s8: "4rem"
  s9: "6rem"
  gutter: "clamp(1.25rem, 4vw, 3rem)"
  section: "clamp(5rem, 11vw, 9rem)"
components:
  button-primary:
    backgroundColor: "{colors.link}"
    textColor: "{colors.link-ink}"
    typography: "{typography.title}"
    rounded: "{rounded.base}"
    padding: "0.75rem 1.25rem"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.link-hover}"
    textColor: "{colors.link-ink}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.base}"
    padding: "0.75rem 1.25rem"
    height: "48px"
  button-quiet-hover:
    backgroundColor: "{colors.bg-2}"
    textColor: "#ffffff"
  button-copy:
    backgroundColor: "{colors.bg-3}"
    textColor: "{colors.ink}"
    rounded: "{rounded.small}"
    padding: "0 0.75rem"
    height: "36px"
  button-copy-done:
    backgroundColor: "{colors.link}"
    textColor: "{colors.link-ink}"
  paper-sheet:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.sheet}"
    padding: "clamp(1.4rem, 3.2vw, 2.6rem)"
  code-block:
    backgroundColor: "{colors.bg-2}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.base}"
    padding: "1rem 5.5rem 1rem 1rem"
  screen-frame:
    backgroundColor: "{colors.bg-2}"
    rounded: "{rounded.frame}"
  tag-untried:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.tag}"
    padding: "0.3rem 0.5rem"
  top-bar:
    backgroundColor: "rgba(15, 17, 16, 0.86)"
    textColor: "{colors.muted}"
    height: "4rem"
---

# Design System: wiki-end intro (wiki.tktf.at)

Scope: the static intro site in `site-intro/` (English `index.html`, German `de/index.html`, `404.html`). The `web/` app has its own look and is not covered here. This system replaces the "herbarium" direction, which the owner rejected on 2026-12-17.

## Overview

**Creative North Star: "Papers on a Night Desk"**

A dark, quiet desk at night. Cream paper sheets lie on it: the visitor's own documents. When a word on a sheet becomes a wiki page, a thin vermilion line runs under it, and the same vermilion thread connects the pages to each other and to Claude. The whole site is three materials and nothing else: the night-ink ground, the paper, and the vermilion link.

The type carries the editorial voice. Headlines are set in Newsreader, a book serif, at a regular weight with tight tracking, and the one word that matters (Claude, or "linked") turns italic and vermilion. Running text and interface are Geist; anything a machine would print (file names, versions, addresses, commands, step counters) is Geist Mono. Density is low: wide gutters, sections of 5 to 9rem, long hairline-ruled registers instead of cards.

The centre of the page is a pinned scroll story. One demo PDF page breaks apart, its five marked words fly out as page chips, hairline edges link them, then Claude arrives from the right on a dashed vermilion MCP line, reads one page and writes a new one. The SVG is built in its finished state; motion only travels towards it, so no-script, reduced-motion and small screens see the end result.

**Key Characteristics:**
- Night-ink ground (#0f1110) with two tonal steps for raised beds; no light mode.
- Cream paper sheets as the only light surface, always shown as physical documents (fanned, slightly rotated, soft drop shadow).
- One accent, vermilion, meaning "link, Claude, act". Everything else is ink, muted grey or hairline.
- Newsreader serif for display and numerals, Geist for reading, Geist Mono for machine text.
- Hairline rules (1px) build every structure: registers, lists, install steps, the top bar edge.
- A pinned GSAP ScrollTrigger story as the one big motion moment; the rest moves little.

## Colors

A near-black green-grey night, warm cream paper, and one hot vermilion.

### Primary
- **Vermilion Thread** (link): the link colour and the only accent. Text-link underlines, the italic hero word ("Claude"), the primary button, focus rings, text selection, the active story step, the "Copied" state, install step numerals, the marked words on the paper sheets, the mark's middle node, and every MCP line and pulse in the story stage.
- **Warm Vermilion** (link-hover): the primary button's hover only.
- **Ember Ink** (link-ink): the near-black text that sits on a vermilion fill (6.4:1).
- **Vermilion Wash** (link-soft) and **Ember Bed** (new-page-bed): low tints for the page Claude writes in the stage. Use only where the vermilion line already arrives.

### Neutral
- **Night Ink** (bg): page ground, top bar (at 86% with blur), Claude's node in the stage.
- **Raised Ink** (bg-2): code blocks, screenshot frames, quiet-button and language-switch hover.
- **Chip Ink** (bg-3): page chips and source node in the stage, the copy button.
- **Hairline** (line) and **Strong Hairline** (line-2): every divider, border and graph edge; line-2 for register tops, button outlines and resting graph edges.
- **Lamp White** (ink): headlines and primary text (15.9:1 on bg).
- **Muted** (muted): body copy under headlines, nav links, meta lines (8.0:1).
- **Dim** (dim): story steps not in play (4.9:1; still readable, dimmed by colour, not opacity).
- **Paper** (paper), **Paper Under** (paper-2), **Paper Deep** (paper-3): the three sheets of the hero stack, front to back.
- **Paper Bar** (paper-bar): the grey text bars of the demo page in the stage.
- **Paper Ink** (paper-ink), **Paper Text** (paper-text), **Paper Muted** (paper-muted): title, body and running-header text on paper (14.9, 12.1 and 4.7:1).

### Named Rules
**The One Thread Rule.** Vermilion means a connection or an action: a link, Claude, the main button, focus, a live state. It never decorates a surface, a heading background or a divider. If removing it would not lose a link or an action, it should not be vermilion.

**The Two Materials Rule.** Light only appears as paper. There are no white cards or light bands; if something needs to be light, it is a paper sheet and looks like a document.

## Typography

**Display Font:** Newsreader (with Iowan Old Style, Georgia)
**Body Font:** Geist (with ui-sans-serif, system-ui)
**Label/Mono Font:** Geist Mono (with ui-monospace, SFMono-Regular, Menlo, Consolas)

**Character:** a book serif speaking in a calm editorial voice over a precise grotesk, with mono for everything a computer would say. All four files are self-hosted (`site-intro/fonts/`), variable weight, `font-display: swap`; Newsreader regular and Geist are preloaded.

### Hierarchy
- **Display** (display): the hero h1 only, max 14ch (15ch in German, manual hyphens), `text-wrap: balance`. One italic vermilion word.
- **Headline** (headline): section h2s, balanced, max around 13 to 18ch in the story column. The credit title uses the same face at clamp(1.6rem, 2.6vw, 2.2rem).
- **Numeral** (numeral): free-plan figures in the limits list, lining tabular figures. Install step numbers use Newsreader at 2rem in vermilion.
- **Title serif** (title-serif): install step headings.
- **Paper text** (paper-text): text set on the paper sheets, so documents read as print; sheet titles in Newsreader 500.
- **Title** (title): h3s in the story steps and status register, button labels.
- **Body** (body) and **Lead** (lead): reading text, measures of 30 to 40rem; lead under the hero h1.
- **Label** (label): versions, file names, footer, top-bar wordmark (mono 500), the language switch (0.8rem mono 500).
- **Code** (code): install commands, wrapped, never clipped.

### Named Rules
**The Machine Speaks Mono Rule.** File names, versions, addresses, commands, counters and the wordmark are Geist Mono; human sentences are never mono.

**The One Italic Word Rule.** A display line gets at most one italic word, and it is vermilion because it is the thing that connects (Claude, linked).

## Layout

A single centred column, max 78rem, with a fluid gutter (`gutter`). Sections are separated by a 1px top hairline and generous block padding (`section`). Inside, most sections use an asymmetric two-column grid (0.8fr / 1.2fr, or 1.05fr / 0.95fr for the hero) with a 2 to 6rem fluid gap; head copy sits left, the material sits right. The install heading is sticky (top 6.5rem) beside its steps.

The hero fills the first viewport (100svh minus the 4rem bar) with the paper stack on the right. The story section pins for 230% of scroll on screens wider than 900px and taller than 620px; below that it is a normal section showing the finished graph. The screens section overlaps two framed screenshots (graph 84% wide, page 46% wide hung off the bottom left).

Breakpoints: 1100px (status register to 2 columns), 900px (all grids to one column, story unpinned, screenshots stack with a -12% overlap), 640px (nav reduced to Install and GitHub, register and limits to one column, full-width buttons, larger stage text), 480px (GitHub link leaves the bar), 360px (tighter bar). All tap targets are at least 44px tall.

## Elevation & Depth

Mostly flat and tonal: the ground steps up through bg-2 and bg-3, and structure comes from hairlines, not shadows. Shadows exist only to make paper and screens feel like objects lying on the desk.

### Shadow Vocabulary
- **Paper on desk** (`box-shadow: 0 30px 60px -30px rgba(0,0,0,0.7), 0 2px 6px rgba(0,0,0,0.25)`): hero paper sheets.
- **Screen on desk** (`box-shadow: 0 40px 80px -40px rgba(0,0,0,0.8)`): the screenshot frames.
- **Stage paper shadow** (black at 30% opacity, offset 6px / 10px): the demo page inside the SVG stage.

### Named Rules
**The Objects Only Rule.** Only paper and screenshots cast shadows. Text, buttons, registers and code blocks stay flat on the ground.

## Shapes

Small, quiet radii. Paper corners are nearly square (3px), interface controls 4 to 6px, screenshot frames 10px, page chips in the stage fully rounded pills (14px). The hero sheets are fanned: the back sheets are offset up and right and rotated 1.4deg and 3deg. Status is drawn as geometry, not icons: a filled circle (works), a half-filled circle (built, untried), an empty ring (not tried), a short flat bar (not on the web). The mark is three small circles joined by two lines, the middle one vermilion.

## Components

### Buttons
- **Shape:** gently rounded (6px), 48px tall, Geist 500.
- **Primary:** vermilion fill with ember-ink text; hover warms to #ff7656. One per view: the install action.
- **Quiet:** transparent with a strong-hairline border and lamp-white text; hover lifts to raised ink and a muted border.
- **Press:** every button scales to 0.97 on `:active` (160ms, ease-out-quint).
- **Copy:** small chip-ink button pinned top right inside each code block; turns vermilion and reads "Copied" for 1.6s.

### Paper Sheet (signature)
A cream document on the desk: 3px corners, paper shadow, Newsreader text, an optional mono running header with the file name and page count. Key words carry a 2px vermilion underline that draws in from the left on load. Shown as a fanned stack of three in the hero.

### Story Stage (signature)
An SVG built by `js/main.js` in its finished state: page chips (bg-3 pills with a line-2 stroke and serif labels), hairline curved edges, the source file node, Claude as a night-ink box with a vermilion stroke, dashed vermilion MCP lines (3 / 5 dash), a vermilion pulse, and the new page on an ember bed. The three story steps beside it are numbered by mono counters in rings; the active step fills vermilion, the others dim to `dim`.

### Status Register
A four-column ruled register (Works / Built, not tried / Not tried / Not on the web) under a strong hairline, columns split by hairlines, items separated by hairlines. The shape dot is the only status signal besides the heading; "Works" items are lamp white, the rest muted.

### Install Steps and Code Blocks
Numbered steps on hairlines, each with a vermilion Newsreader numeral, a serif title and muted text. Code blocks are raised-ink beds with a hairline border, mono 0.88rem, wrapping long lines. A dashed-outline mono tag ("not tried yet") marks anything unproven.

### Screen Frame
A raised-ink frame with 10px corners, a 34px top bar holding three muted dots and the mono address, and the screenshot inside; the screenshot scales to 1.025 on hover with fine pointers.

### Navigation
Sticky top bar, 4rem, night ink at 86% with blur; a hairline appears once the page scrolls. Mono wordmark left, muted Geist links right with a vermilion underline that grows from the left on hover, then an EN / DE switch in mono after a hairline divider; the current language is underlined in vermilion.

## Do's and Don'ts

### Do:
- **Do** keep vermilion (#ff5b34) for links, Claude, the main action, focus and live states only (The One Thread Rule).
- **Do** show light content as paper documents with the paper shadow, never as white cards.
- **Do** build structure from 1px hairlines (#2b312e, #3a423e) and tonal steps of the night ground.
- **Do** set file names, versions, addresses and commands in Geist Mono, and headlines in Newsreader at weight 400 with negative tracking.
- **Do** build animated graphics in their finished state and let motion travel towards it, with a reduced-motion and small-screen path that shows the end result.
- **Do** mark unproven features in plain words and a dashed "not tried yet" tag or a ring dot, never hide them.

### Don't:
- **Don't** add a second accent colour or gradients; the site is ground, paper and one vermilion.
- **Don't** put shadows on text, buttons, registers or code blocks (The Objects Only Rule).
- **Don't** use icon fonts or glyph icons for status; use the drawn dot shapes.
- **Don't** put small mono labels above section headings; mono running headers belong only inside depicted documents.
- **Don't** bring back the herbarium look (mounting board, sage folder bands, violet stamps, tape strips); the owner rejected it on 2026-12-17.
