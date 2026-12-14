import { describe, expect, it } from "vitest"
import { extractDocx } from "./docx"
import { extractOdfText } from "./odf"
import { extractPptx } from "./pptx"
import { docxOf, slideXml, zipOf } from "./test-zip"

const P = "/projects/w/raw/sources/doc.docx"

const para = (text: string, pPr = "", rPr = "") =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`

describe("DOCX (docx-rs compat path, fs.rs:689-819)", () => {
  it("renders headings by the first digit of the style, numbered paragraphs as list items, the rest as paragraphs", async () => {
    const bytes = await docxOf(
      para("Title here", '<w:pStyle w:val="Heading2"/>') +
        para("Plain heading", '<w:pStyle w:val="heading"/>') +
        para("Body text.") +
        para("Item one", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>') +
        para("Item two", '<w:pStyle w:val="ListParagraph"/>') +
        para("   ") +
        para("After."),
    )
    expect(await extractDocx(bytes, P)).toBe(
      "## Title here\n\n# Plain heading\n\nBody text.\n\n- Item one\nItem two\n\nAfter.\n\n",
    )
  })

  it("wraps each text run in bold / italic markers, ignoring w:val false/0", async () => {
    const body =
      "<w:p>" +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r>' +
      "<w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r>" +
      '<w:r><w:rPr><w:b/><w:i w:val="1"/></w:rPr><w:t>both</w:t></w:r>' +
      '<w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/></w:rPr><w:t> plain</w:t></w:r>' +
      "</w:p>"
    expect(await extractDocx(await docxOf(body), P)).toBe("**bold** and *italic****both*** plain\n\n")
  })

  it("decodes XML entities and keeps text inside hyperlinks", async () => {
    const body = '<w:p><w:r><w:t>A &amp; B &lt;c&gt; &#233;</w:t></w:r><w:hyperlink r:id="x"><w:r><w:t> link</w:t></w:r></w:hyperlink></w:p>'
    expect(await extractDocx(await docxOf(body), P)).toBe("A & B <c> é link\n\n")
  })

  it("renders tables as GFM: first row header, pipes escaped, short rows padded", async () => {
    const cell = (t: string) => `<w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${t}</w:t></w:r></w:p></w:tc>`
    const body =
      para("Before") +
      `<w:tbl><w:tr>${cell("Name")}${cell("Value")}${cell("Note")}</w:tr><w:tr>${cell(" a|b ")}${cell("2")}</w:tr></w:tbl>` +
      para("After")
    expect(await extractDocx(await docxOf(body), P)).toBe(
      "Before\n\n| Name | Value | Note |\n| --- | --- | --- |\n| a\\|b | 2 |  |\n\nAfter\n\n",
    )
  })

  it("returns the placeholder for a document without text", async () => {
    expect(await extractDocx(await docxOf("<w:p/>"), P)).toBe("[Could not extract structured text from DOCX]")
  })

  it("fails with the DOCX parse error for a zip without word/document.xml or a non-zip", async () => {
    await expect(extractDocx(await zipOf({ "a.txt": "x" }), P)).rejects.toMatch(`Failed to parse DOCX '${P}': `)
    await expect(extractDocx(new TextEncoder().encode("not a zip"), P)).rejects.toMatch(`Failed to parse DOCX '${P}': `)
  })
})

describe("PPTX (fs.rs:1024-1092)", () => {
  const PP = "/projects/w/raw/sources/deck.pptx"

  it("sorts slides by number, numbers them by position, title then bullets", async () => {
    const bytes = await zipOf(
      {
        "ppt/presentation.xml": "<p:presentation/>",
        "ppt/slides/slide10.xml": slideXml(["Ten"]),
        "ppt/slides/slide2.xml": slideXml(["Two title", "Point A", "Point &amp; B"]),
        "ppt/slides/_rels/slide2.xml.rels": "<Relationships/>",
        "ppt/slides/slide1.xml": slideXml(["One"]),
      },
    )
    expect(await extractPptx(bytes, PP)).toBe(
      "## Slide 1\n\n**One**\n\n\n## Slide 2\n\n**Two title**\n\n- Point A\n- Point & B\n\n## Slide 3\n\n**Ten**\n\n\n",
    )
  })

  it("keeps the heading of a slide without text", async () => {
    const bytes = await zipOf({ "ppt/slides/slide1.xml": slideXml([]), "ppt/slides/slide2.xml": slideXml(["x"]) })
    expect(await extractPptx(bytes, PP)).toBe("## Slide 1\n\n\n## Slide 2\n\n**x**\n\n\n")
  })

  it("returns the placeholder when there are no slides", async () => {
    expect(await extractPptx(await zipOf({ "ppt/presentation.xml": "<x/>" }), PP)).toBe("[Could not extract text from PPTX]")
  })

  it("fails with the zip error for a non-zip", async () => {
    await expect(extractPptx(new Uint8Array([1, 2, 3]), PP)).rejects.toMatch(`Failed to read ZIP archive '${PP}': `)
  })
})

describe("ODT / ODP (fs.rs:1209-1240)", () => {
  const OP = "/projects/w/raw/sources/a.odt"

  it("strips tags, turns '>' into a space, joins non-empty trimmed lines with blank lines", async () => {
    const content =
      '<?xml version="1.0"?>\n<office:document-content><office:body><office:text>\n' +
      "<text:h>Heading</text:h>\n<text:p>One &amp; two</text:p>\n\n   \n<text:p>Line<text:line-break/>joined</text:p>\n" +
      "</office:text></office:body></office:document-content>"
    const bytes = await zipOf({ mimetype: "application/vnd.oasis.opendocument.text", "content.xml": content })
    expect(await extractOdfText(bytes, OP)).toBe("Heading\n\nOne & two\n\nLine joined")
  })

  it("returns the placeholder for empty content, errors without content.xml", async () => {
    expect(await extractOdfText(await zipOf({ "content.xml": "<a><b/></a>" }), OP)).toBe("[Could not extract text from this file]")
    await expect(extractOdfText(await zipOf({ "x.xml": "<a/>" }), OP)).rejects.toBe("No content.xml found")
  })
})
