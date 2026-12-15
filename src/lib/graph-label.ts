// Short names for the graph picture. Whole page titles (often "Thai name (English name) — note")
// pile up and cover each other; the graph shows this short form and the full title on hover.

const MAX_GRAPHEMES = 22
const DASH = /\s[—–-]\s/
const TRAILING_BRACKET = /\s*\([^()]*\)\s*$/

// Intl.Segmenter keeps Thai letters with their vowel and tone marks and knows Thai word ends.
// The project's TypeScript lib is ES2020, so it is typed here; old browsers fall back to
// whole code points and spaces.
type Segments = { segment(text: string): Iterable<{ segment: string }> }
type SegmenterClass = new (locale: string, options: { granularity: "grapheme" | "word" }) => Segments
const Segmenter = (Intl as unknown as { Segmenter?: SegmenterClass }).Segmenter

const graphemes: Segments = Segmenter
  ? new Segmenter("th", { granularity: "grapheme" })
  : { segment: (text) => Array.from(text, (segment) => ({ segment })) }
const words: Segments = Segmenter
  ? new Segmenter("th", { granularity: "word" })
  : { segment: (text) => text.split(/(\s+)/).filter(Boolean).map((segment) => ({ segment })) }

function graphemeCount(text: string): number {
  let n = 0
  for (const _ of graphemes.segment(text)) n++
  return n
}

function cut(text: string, max: number): string {
  if (graphemeCount(text) <= max) return text
  let out = ""
  let used = 0
  for (const { segment } of words.segment(text)) {
    const size = graphemeCount(segment)
    if (used + size > max) break
    out += segment
    used += size
  }
  if (!out.trim()) {
    // One word longer than the limit: cut it by whole letters.
    out = ""
    used = 0
    for (const { segment } of graphemes.segment(text)) {
      if (used === max) break
      out += segment
      used++
    }
  }
  return out.trimEnd() + "…"
}

export function shortGraphLabel(label: string): string {
  const full = label.trim()
  if (!full) return ""
  let short = full.split(DASH)[0].trim()
  short = short.replace(TRAILING_BRACKET, "").trim()
  if (!short) short = full
  return cut(short, MAX_GRAPHEMES)
}
