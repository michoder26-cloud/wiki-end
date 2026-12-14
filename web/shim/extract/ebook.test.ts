import { describe, expect, it } from "vitest"
import { EPUB_LIMITS, extractEpub, safeInlineText } from "./epub"
import { htmlToText } from "./html-text"
import { zipOf, type ZipFiles } from "./test-zip"

const EP = "/projects/w/raw/sources/My Book.epub"

const CONTAINER =
  '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'

function opf(metadata: string, items: [string, string, string][], spine: string[]) {
  return (
    '<?xml version="1.0"?><package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="id">' +
    `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier>${metadata}</metadata>` +
    `<manifest>${items.map(([id, href, mt]) => `<item id="${id}" href="${href}" media-type="${mt}"/>`).join("")}</manifest>` +
    `<spine>${spine.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`
  )
}

const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title><style>p{}</style></head><body>${body}</body></html>`

function epubOf(files: ZipFiles) {
  return zipOf({ mimetype: "application/epub+zip", "META-INF/container.xml": CONTAINER, ...files })
}

describe("EPUB (ebook.rs)", () => {
  it("writes the metadata header and one section per non-empty spine chapter", async () => {
    const bytes = await epubOf({
      "OEBPS/content.opf": opf(
        "<dc:title> Test Book </dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language><dc:publisher>ACME</dc:publisher>",
        [
          ["c1", "ch1.xhtml", "application/xhtml+xml"],
          ["c2", "ch2.xhtml", "application/xhtml+xml"],
          ["img", "cover.png", "image/png"],
          ["c3", "text/ch3.xhtml", "application/xhtml+xml"],
        ],
        ["c1", "c2", "img", "missing", "c3"],
      ),
      "OEBPS/ch1.xhtml": xhtml("<h1>Opening</h1><p>Hello <b>ebook</b>.</p><script>alert(1)</script>"),
      "OEBPS/ch2.xhtml": xhtml("<p>  </p>"),
      "OEBPS/cover.png": new Uint8Array([1, 2, 3]),
      "OEBPS/text/ch3.xhtml": xhtml("<p>Third.</p>"),
    })
    expect(await extractEpub(bytes, EP)).toBe(
      "# Test Book\n\n## Book metadata\n\n- Format: EPUB\n- Author: Test Author\n- Language: en\n- Publisher: ACME\n\n## Contents" +
        "\n\n## Chapter 1 · OEBPS/ch1.xhtml\n\n# Opening\n\nHello **ebook**." +
        "\n\n## Chapter 5 · OEBPS/text/ch3.xhtml\n\nThird.",
    )
  })

  it("falls back to the file stem for the title and omits missing fields", async () => {
    const bytes = await epubOf({
      "OEBPS/content.opf": opf("", [["c1", "a.xhtml", "application/xhtml+xml"]], ["c1"]),
      "OEBPS/a.xhtml": xhtml("<p>x</p>"),
    })
    expect(await extractEpub(bytes, EP)).toBe("# My Book\n\n## Book metadata\n\n- Format: EPUB\n\n## Contents\n\n## Chapter 1 · OEBPS/a.xhtml\n\nx")
  })

  it("keeps metadata on one line and bounded", () => {
    expect(safeInlineText(`Book\r\nTitle ${"x".repeat(600)}`, 20)).toBe("Book Title xxxxxxxx")
  })

  it("fails when no chapter has text, and on a broken container", async () => {
    const empty = await epubOf({
      "OEBPS/content.opf": opf("<dc:title>T</dc:title>", [["c1", "a.xhtml", "application/xhtml+xml"]], ["c1"]),
      "OEBPS/a.xhtml": xhtml(""),
    })
    await expect(extractEpub(empty, EP)).rejects.toBe("EPUB contains no extractable chapter text")
    const noContainer = await zipOf({ mimetype: "application/epub+zip" })
    await expect(extractEpub(noContainer, EP)).rejects.toMatch(`Failed to parse EPUB '${EP}': `)
    await expect(extractEpub(new Uint8Array(10), EP)).rejects.toMatch(/^Invalid EPUB ZIP container: /)
  })

  describe("safety limits", () => {
    const base = async (extra: ZipFiles = {}) =>
      epubOf({
        "OEBPS/content.opf": opf("", [["c1", "a.xhtml", "application/xhtml+xml"]], ["c1"]),
        "OEBPS/a.xhtml": xhtml("<p>Some text here.</p>"),
        ...extra,
      })

    it("rejects unsafe archive paths", async () => {
      // JSZip also writes the folder entry "../", which is just as unsafe.
      await expect(extractEpub(await base({ "../outside.xhtml": "<p>x</p>" }), EP)).rejects.toMatch(
        /^EPUB contains an unsafe archive path: \.\.\//,
      )
    })

    it("rejects too many entries, oversized text entries, expanded size, ratio, file size, output size", async () => {
      const bytes = await base()
      await expect(extractEpub(bytes, EP, { ...EPUB_LIMITS, maxEntries: 3 })).rejects.toMatch(
        /^EPUB contains too many archive entries \(\d+ > 3\)$/,
      )
      await expect(extractEpub(bytes, EP, { ...EPUB_LIMITS, maxChapterBytes: 50 })).rejects.toMatch(
        /^EPUB text entry '.+' exceeds the 0 MB safety limit$/,
      )
      await expect(extractEpub(bytes, EP, { ...EPUB_LIMITS, maxExpandedBytes: 100 })).rejects.toBe(
        "EPUB expanded content exceeds the 0 MB safety limit",
      )
      await expect(extractEpub(bytes, EP, { ...EPUB_LIMITS, maxFileBytes: 100 })).rejects.toBe(
        "Ebook exceeds the 0 MB extraction limit",
      )
      await expect(extractEpub(bytes, EP, { ...EPUB_LIMITS, maxOutputBytes: 100 })).rejects.toBe(
        "Extracted ebook text exceeds the 0 MB safety limit",
      )
      const bomb = await base({ "OEBPS/zeros.bin": "\0".repeat(2 * 1024 * 1024) })
      await expect(extractEpub(bomb, EP)).rejects.toBe("EPUB entry has an unsafe compression ratio: OEBPS/zeros.bin")
    })
  })
})

describe("HTML to text (html2text-style, 120 columns)", () => {
  it("renders headings, paragraphs, emphasis, code and drops script / style / head", () => {
    expect(
      htmlToText("<head><title>x</title></head><h2>Sub</h2><p>A <em>b</em> <strong>c</strong> <code>d</code></p><style>p{}</style><p>Next</p>"),
    ).toBe("## Sub\n\nA *b* **c** `d`\n\nNext")
  })

  it("renders lists, nested lists, quotes, line breaks and rules", () => {
    expect(htmlToText("<ul><li>one</li><li>two<ol><li>a</li><li>b</li></ol></li></ul><blockquote><p>q1</p><p>q2</p></blockquote><p>x<br>y</p><hr>")).toBe(
      "* one\n* two\n  1. a\n  2. b\n\n> q1\n>\n> q2\n\nx\ny\n\n" + "─".repeat(120),
    )
  })

  it("writes links as numbered references with footnotes, images as [alt]", () => {
    expect(htmlToText('<p>See <a href="https://e.x/a">the site</a> and <a href="#n1">note</a>.<img src="i.png" alt="Pic"><img src="j.png"></p>')).toBe(
      "See [the site][1] and [note][2].[Pic]\n\n[1]: https://e.x/a\n[2]: #n1",
    )
  })

  it("collapses whitespace, keeps <pre>, wraps long paragraphs at 120 columns", () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ")
    const out = htmlToText(`<p>  a \n  b  </p><pre>  keep\n   this</pre><p>${words}</p>`)
    const lines = out.split("\n")
    expect(lines.slice(0, 5)).toEqual(["a b", "", "  keep", "   this", ""])
    expect(lines.slice(5).every((l) => l.length <= 120)).toBe(true)
    expect(lines.slice(5).join(" ")).toBe(words)
    expect(lines.length).toBeGreaterThan(6)
  })

  it("renders table rows on their own lines", () => {
    expect(htmlToText("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>")).toBe("A │ B\n1 │ 2")
  })
})
