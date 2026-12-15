import { describe, expect, it } from "vitest"
import { shortGraphLabel } from "./graph-label"

describe("shortGraphLabel", () => {
  it("keeps a short label as it is", () => {
    expect(shortGraphLabel("web-end")).toBe("web-end")
    expect(shortGraphLabel("หมอตรวจเว็บ และ Shop")).toBe("หมอตรวจเว็บ และ Shop")
  })

  it("drops a trailing part in brackets", () => {
    expect(shortGraphLabel("skinca.eu (ร้านสกินแคร์เกาหลีบน Shopify)")).toBe("skinca.eu")
    expect(shortGraphLabel("ds-end (เครื่องมือ dropshipping ของเจ้าของ)")).toBe("ds-end")
  })

  it("keeps only the part before a dash", () => {
    expect(shortGraphLabel("web-end MCP — ครู ไม่ใช่กล่องเครื่องมือ")).toBe("web-end MCP")
    expect(shortGraphLabel("Shop link (we-shop.js) — ปุ่มซื้อของจริงบนหน้าที่ AI เขียน")).toBe("Shop link")
  })

  it("keeps the dash part when the name before it is too short to stand alone", () => {
    // "web-end — open questions" must not become a second node called just "web-end"
    const out = shortGraphLabel("web-end — เรื่องที่ยังไม่ได้ทดสอบหรือยังทำไม่ได้")
    expect(out.startsWith("web-end — เรื่อง")).toBe(true)
    expect(out.endsWith("…")).toBe(true)
  })

  it("ignores a dash inside brackets", () => {
    expect(shortGraphLabel("wiki-end (wiki นี้เอง — LLM Wiki แบบเว็บ)")).toBe("wiki-end")
  })

  it("drops a bracket in the middle too", () => {
    expect(shortGraphLabel("หมอตรวจเว็บ (Site doctor) และ Shop")).toBe("หมอตรวจเว็บ และ Shop")
  })

  it("does not cut inside a hyphenated name", () => {
    expect(shortGraphLabel("wiki-end")).toBe("wiki-end")
    expect(shortGraphLabel("Static Next.js site - ZIP")).toBe("Static Next.js site")
  })

  it("keeps the whole label when the bracket is all there is", () => {
    expect(shortGraphLabel("(draft)")).toBe("(draft)")
    expect(shortGraphLabel("— notes")).toBe("— notes")
  })

  it("shortens a long label at a word end and adds an ellipsis", () => {
    const out = shortGraphLabel("วิธีแก้ธีม Shopify ที่ใช้งานจริงและวิธีทดสอบหน้าในร้านจริง")
    expect(out.endsWith("…")).toBe(true)
    expect(Array.from(new (Intl as unknown as { Segmenter: new (l: string, o: object) => { segment(t: string): Iterable<unknown> } }).Segmenter("th", { granularity: "grapheme" }).segment(out)).length).toBeLessThanOrEqual(23)
    expect("วิธีแก้ธีม Shopify ที่ใช้งานจริงและวิธีทดสอบหน้าในร้านจริง".startsWith(out.slice(0, -1).trimEnd())).toBe(true)
  })

  it("never splits a Thai letter from its vowel or tone mark", () => {
    const out = shortGraphLabel("การตัดสินใจของเจ้าของและบทเรียนจากการทำ web-end")
    const body = out.replace(/…$/, "")
    // a cut that leaves a combining mark at the start of the rest would show a broken letter
    const rest = "การตัดสินใจของเจ้าของและบทเรียนจากการทำ web-end".slice(body.length)
    expect(/^[ัิ-ฺ็-๎]/.test(rest)).toBe(false)
  })

  it("does not end a cut label in half a hyphenated word", () => {
    expect(shortGraphLabel("หมอตรวจเว็บ (Site doctor) และ fit-moved")).toBe("หมอตรวจเว็บ และ…")
  })

  it("cuts one very long word by letters", () => {
    const out = shortGraphLabel("a".repeat(60))
    expect(out).toBe("a".repeat(22) + "…")
  })

  it("handles empty and spaces", () => {
    expect(shortGraphLabel("")).toBe("")
    expect(shortGraphLabel("   ")).toBe("")
    expect(shortGraphLabel("  web-end  ")).toBe("web-end")
  })
})
