---
name: wiki-end intro (wiki.tktf.at)
description: A herbarium specimen sheet for a wiki Claude can read and write, in your own Cloudflare account.
colors:
  board: "#eef1ec"
  sheet: "#fbfcfa"
  label: "#ffffff"
  ink: "#1b231e"
  ink-soft: "#46524a"
  rule: "#c3ccc5"
  sheet-edge: "#d8ded9"
  plate-edge: "#cfd6d0"
  label-edge: "#a7b4ab"
  folder: "#24402f"
  folder-2: "#2f5240"
  folder-ink: "#e7efe9"
  folder-soft: "#b6c9bc"
  stamp: "#5a3ea6"
  stamp-wash: "rgba(90, 62, 166, 0.09)"
  pencil: "#6d6a63"
  tape: "rgba(226, 221, 203, 0.82)"
  code-bed: "#f3f5f2"
  chip-ok: "#c7e8d2"
  chip-wait: "#d9cdf7"
  chip-no: "#9fb3a6"
typography:
  display:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "clamp(2.1rem, 1.3rem + 2.6vw, 3.6rem)"
    fontWeight: 760
    lineHeight: 0.98
    letterSpacing: "-0.035em"
    fontVariation: "'opsz' 96"
  headline:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "clamp(1.8rem, 1.2rem + 2vw, 3rem)"
    fontWeight: 740
    lineHeight: 1.02
    letterSpacing: "-0.03em"
    fontVariation: "'opsz' 72"
  numeral:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "clamp(4rem, 2.5rem + 5vw, 7.5rem)"
    fontWeight: 800
    lineHeight: 0.8
    letterSpacing: "-0.06em"
    fontVariation: "'opsz' 96"
  title:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "clamp(1.3rem, 1rem + 0.9vw, 1.75rem)"
    fontWeight: 700
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.55
    fontVariation: "'opsz' 14"
  typed:
    fontFamily: "Courier Prime, ui-monospace, monospace"
    fontSize: "0.92rem"
    fontWeight: 400
  label:
    fontFamily: "Courier Prime, ui-monospace, monospace"
    fontSize: "0.8rem"
    fontWeight: 700
    letterSpacing: "0.06em"
  hand:
    fontFamily: "Reenie Beanie, Segoe Print, cursive"
    fontSize: "1.6rem"
    fontWeight: 400
    lineHeight: 1.3
rounded:
  none: "0px"
  chip: "2px"
  stamp: "3px"
spacing:
  step: "clamp(1rem, 0.6rem + 1.6vw, 2rem)"
  grid: "2rem"
  section-top: "clamp(3.5rem, 7vw, 7rem)"
  section-bottom: "clamp(2.5rem, 5vw, 5rem)"
  container: "88rem"
components:
  field-link-main:
    backgroundColor: "{colors.folder}"
    textColor: "{colors.folder-ink}"
    typography: "{typography.typed}"
    rounded: "{rounded.none}"
    padding: "0.7rem 0.6rem"
  field-link-main-hover:
    backgroundColor: "{colors.folder-2}"
    textColor: "{colors.label}"
  field-link:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.typed}"
    rounded: "{rounded.none}"
    padding: "0.7rem 0.6rem"
  button-plain:
    backgroundColor: "transparent"
    textColor: "{colors.folder}"
    rounded: "{rounded.stamp}"
    padding: "0.85rem 1.1rem"
  stamp:
    backgroundColor: "{colors.stamp-wash}"
    textColor: "{colors.stamp}"
    typography: "{typography.label}"
    rounded: "{rounded.stamp}"
    padding: "0.35rem 0.6rem 0.3rem"
  determination-label:
    backgroundColor: "{colors.label}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "1.4rem 1.5rem 1.5rem"
  slip:
    backgroundColor: "{colors.label}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "1rem 1.1rem"
  chip:
    backgroundColor: "transparent"
    rounded: "{rounded.chip}"
    padding: "0.2rem 0.45rem"
---

# Design System: wiki-end intro (wiki.tktf.at)

Scope: this file covers only the static intro site in `site-intro/` (English `index.html`, German `de/index.html`, `404.html`). The wiki-end web app under `web/` keeps the upstream LLM Wiki look and is not governed here.

## Overview

**Creative North Star: "The Herbarium Sheet"**

Every source a visitor adds is pressed, mounted, labelled and cross-referenced, and the page itself is built from the furniture of a herbarium: a cool mounting board, a near-white specimen sheet with a fading hairline grid, real screenshots held down by linen tape, a typed determination label with ruled fields, violet accession stamps, and pencil notes in the margins. Herbarium-folder green owns whole bands of the page the way a genus folder owns a shelf.

The density is that of a working collection, not a showroom. Type does the structural work: a tight, heavy grotesque for statements, a typewriter face for anything that is a record (fields, commands, labels, figures), and a pencil hand only for annotation. Nothing glows, nothing floats on gradient; depth is paper over board, measured in soft drop shadows and fractions of a degree of rotation.

Honesty is drawn, not hidden. What works is stamped; what is built but untried is a dashed ghost label with an empty "Det." field. The design rejects the dev-tool landing (dark hero, gradient headline, three feature cards).

**Key Characteristics:**
- Cool board, white sheets, deep sage folder bands, violet stamp ink as the only accent.
- Three type voices with fixed jobs: grotesque (statement), typewriter (record), pencil hand (annotation).
- Square paper edges; only stamps, chips and buttons get a 2-3px corner.
- Physical micro-gestures: tape strips, -0.6deg to 0.5deg plate rotation, -1deg to -3deg stamp tilt.
- Untested states shown as dashed ghost labels, never omitted.

## Colors

A cool, low-chroma green-grey paper world with one saturated ink.

### Primary
- **Herbarium Folder Green** (folder): owns full-width bands (the register section), the primary label field, step numerals, figures in the limits list, the theme-color and favicon ground. Hover deepens to **Folder Green, Lifted** (folder-2).

### Secondary
- **Accession Stamp Violet** (stamp): stamps, the current language link, link hover, text selection and the focus ring. Always ink on paper, with **Stamp Wash** (stamp-wash) as the faint fill under a stamp.

### Neutral
- **Mounting Board** (board): the page ground behind every sheet.
- **Specimen Sheet** (sheet): the mounted sheet and the mounted plate in "how it grows".
- **Label White** (label): determination label, install slips, skip link.
- **Herbarium Ink** (ink): body text and the heavy rule under label headings and above action/limit lists.
- **Faded Ink** (ink-soft): lede, prose, field keys, footer.
- **Pencil Grey** (pencil): hand-written notes, figcaptions, step counters in the pencil list, comments in code.
- **Ruled Line** (rule): field and list separators, step dividers, code borders.
- **Sheet Edge / Plate Edge / Label Edge** (sheet-edge, plate-edge, label-edge): 1px borders, lightest on the sheet, mid on screenshot plates, darkest on the label and slips.
- **Linen Tape** (tape): tape strips, overlaid with `img/linen.svg` and cut by `img/tape-mask.svg`.
- **Code Bed** (code-bed): background of command blocks.
- **Folder Ink / Folder Soft** (folder-ink, folder-soft): text and secondary text on folder green.
- **Register chips on folder** (chip-ok, chip-wait, chip-no): pale green for Works, pale violet dashed for not tried, muted sage for not on the web.

### Named Rules
**The One Ink Rule.** Violet is stamp ink. It marks state, version, licence, focus and the current language; it never fills a band, a button or a heading.

**The Folder Owns The Band Rule.** When green appears at scale it spans the full page width as a folder band; it is not used for floating cards.

## Typography

**Display Font:** Bricolage Grotesque (variable 200-800, optical size axis), fallback system-ui
**Record Font:** Courier Prime 400/700, fallback ui-monospace
**Annotation Font:** Reenie Beanie, fallback Segoe Print, cursive

**Character:** A dense, slightly quirky grotesque speaks plainly; the typewriter files everything that is a fact; the pencil only ever comments in the margin.

### Hierarchy
- **Display** (760, clamp 2.1-3.6rem, 0.98, -0.035em, opsz 96): the one h1, inside the determination label. Balanced wrap.
- **Headline** (740, clamp 1.8-3rem, 1.02, -0.03em, opsz 72): section h2, max 22ch.
- **Numeral** (800, clamp 4-7.5rem, 0.8, -0.06em): install step numbers in folder green.
- **Title** (700, clamp 1.3-1.75rem, -0.02em): step h3.
- **Body** (400, 1.0625rem, 1.55, opsz 14): prose at max 62ch; lede at 34ch.
- **Typed** (Courier Prime 400, 0.92rem): label fields, field links (0.98rem), top bar, footer, code (0.88rem in blocks).
- **Label** (Courier Prime 700, 0.74-0.85rem, 0.06-0.14em, uppercase): stamps, chips, slip headings, register caption.
- **Hand** (Reenie Beanie, 1.45-2.1rem, 1.3): sheet note, figcaptions, pencil list counters.

### Named Rules
**The Three Voices Rule.** Grotesque states, typewriter records, pencil annotates. A typed fact is never set in the grotesque, and the pencil hand never carries a heading, an action or essential information.

**The Uppercase Is Typed Rule.** Uppercase appears only in the typewriter face on stamps, chips and slip headings. Grotesque headings stay sentence case.

## Layout

One centred column, max 88rem, with side gutters of `step` (clamp 1-2rem). Sections pad clamp(3.5rem, 7vw, 7rem) top and clamp(2.5rem, 5vw, 5rem) bottom.

The first viewport is a single mounting sheet (min-height min(52rem, 100svh - 4.5rem)) on a two-column grid, 1.55fr specimen to minmax(19rem, 1fr) label column: the taped screenshot spans the left, the pencil note and stamp sit top right, the determination label anchors bottom right. A 2rem hairline grid sits on the sheet and fades out by 70% of its height.

Below it: a two-column text-and-mounted-plate split (1fr / 1.35fr), a full-bleed folder-green register table, the install sequence as a numeral column (clamp 4.5-8rem) beside content with paired slips (auto-fit, min 22rem), an auto-fit ruled limits row (min 15rem), and a credit split (1.4fr / 1fr).

Breakpoints: at 960px every split collapses to one column and the sheet reorders to note, label, specimen (the hook reads before the picture). At 640px secondary nav links hide, the register table becomes stacked rows, step numerals sit above their content, and label padding and field type tighten.

## Elevation & Depth

Depth is paper on board: soft, long, low-opacity drop shadows tinted with ink green, never hard offsets, never glow. Rotation by fractions of a degree and tape strips give the physical feel; nothing lifts on hover.

### Shadow Vocabulary
- **Mounted sheet** (`box-shadow: 0 1px 0 #fff inset, 0 18px 40px -24px rgba(27,35,30,0.35), 0 2px 6px -2px rgba(27,35,30,0.12)`): the first-viewport sheet.
- **Mounted plate** (`box-shadow: 0 18px 40px -26px rgba(27,35,30,0.35)`): secondary mounted sheets.
- **Screenshot plate** (`box-shadow: 0 10px 24px -18px rgba(27,35,30,0.5)`): a screenshot taped to a sheet.
- **Label card** (`box-shadow: 0 1px 0 rgba(255,255,255,0.9) inset, 0 6px 14px -10px rgba(27,35,30,0.45)`): the determination label.
- **Tape** (`box-shadow: 0 1px 2px rgba(0,0,0,0.08)`): tape strips.

### Named Rules
**The Paper Never Floats Rule.** Shadows describe paper resting on board. They are static, and state changes use colour, never elevation.

## Shapes

Paper is square: sheets, plates, labels, slips, code blocks and field links have no radius. Small stamped or punched objects get the faintest corner: chips and inline code 2px, stamps and buttons 3px. Borders are 1px hairlines for paper edges and rules, 1.5-2px for inked objects (stamps, chips, buttons, ghost labels). Dashed borders mean "not yet determined". Tape strips have a torn, zig-zag silhouette from `img/tape-mask.svg`.

## Components

### Field links (primary actions)
Actions are typed rows of the determination label, not buttons.
- **Shape:** square, a 3-column grid (6.5rem key, value, 1rem inline SVG arrow), ruled bottom edge; the list opens with an ink rule.
- **Main:** folder green ground, folder-ink text, folder-soft key; underlined bold value.
- **Hover:** main deepens to folder-2 with white text; plain rows get a 6% folder wash and folder text. 160ms ease. Active nudges down 1px.

### Buttons
- **Plain:** transparent, folder text, 1.5px folder border, 3px radius, Bricolage 650 1rem, padding 0.85rem 1.1rem. Hover adds a 7% folder wash; active scales to 0.97 (120ms, cubic-bezier(0.23, 1, 0.32, 1)). Used for the Deploy to Cloudflare action inside its slip.

### Stamps
- Courier Prime 700 uppercase, violet ink, 2px violet border, 3px radius, stamp-wash fill, rotated -3deg, roughened by the inline SVG `#ink` turbulence filter. Carry version and licence, and one "Free plan" stamp pinned to the label's top right.
- **Motion:** the label stamp is the page's one authored moment: it lands at 450ms delay over 520ms (scale 1.18 to 1, blur 2px to 0), only under `prefers-reduced-motion: no-preference`.

### Chips and ghost labels
- **Chip:** typed uppercase, 1.5px currentColor border, 2px radius, rotated -1.5deg. On folder: chip-ok (Works), chip-no (Not on the web). In slips: violet, dashed, unrotated (proven / not tried yet).
- **Ghost label:** dashed chip-wait border, two typed lines, a state and an empty "Det. ______" field, rotated -1deg. Marks built-but-untested parts.

### Determination label
White card, label-edge border, label-card shadow. Holds the h1, lede, a two-column ruled field list (Locality, Collector, Det., Cost) in the typewriter face, then the field links.

### Install slips and command blocks
- **Slip:** white, label-edge border, no radius, typed uppercase heading with its chip right-aligned.
- **Command block:** code-bed ground, rule border, Courier 0.88rem at 1.6 line height, horizontal scroll with a thin folder-soft scrollbar; comments in pencil.

### Navigation
Typed top bar (0.9rem): grotesque wordmark (750, -0.02em) left; Install, GitHub and EN / DE right. Links underline on hover; the current language is violet, bold, underlined. Install and GitHub hide below 640px.

### Pencil list
Numbered steps whose counters are hand-written numerals in pencil grey (2.1rem), bold grotesque lead-in, faded body.

## Do's and Don'ts

### Do:
- **Do** mount every screenshot as a specimen: plate-edge border, screenshot-plate shadow, a rotation between -0.6deg and 0.5deg, and two or three linen tape strips.
- **Do** set facts, commands, fields and figures in Courier Prime; keep statements in Bricolage Grotesque.
- **Do** show untested features as dashed ghost labels with an empty "Det." field, next to stamped Works chips.
- **Do** keep violet to stamp-sized marks, focus (2px outline, 3px offset) and selection.
- **Do** gate any entrance motion behind `prefers-reduced-motion: no-preference`; keep state transitions at 160ms ease.

### Don't:
- **Don't** use a dark hero, gradient headline, or a row of three feature cards.
- **Don't** round paper: sheets, labels, slips and plates stay square.
- **Don't** use hard offset shadows or glows; depth is soft paper-on-board only.
- **Don't** fill buttons, headings or bands with violet.
- **Don't** set headings, actions or essential information in the pencil hand.
