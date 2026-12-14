import { describe, expect, it } from "vitest"
import { zipOf } from "./test-zip"
import { attr, decodeEntities, decodeXmlEntitiesCompat, findAll, parseXml, textContent } from "./xml"
import { isUnsafeZipName, openZip, readCentralDirectory, resolveZipPath } from "./zip"

describe("XML scanner", () => {
  it("builds a tree with attributes, entities, CDATA, and ignores comments / PIs / doctype", () => {
    const root = parseXml('<?xml version="1.0"?><!DOCTYPE x><a k="1 &amp; 2" j=\'q>r\'><!-- c --><b>x &lt; y</b><![CDATA[<raw>]]><c/></a>')
    const a = findAll(root, "a")[0]
    expect(a.attrs).toEqual({ k: "1 & 2", j: "q>r" })
    expect(textContent(a)).toBe("x < y<raw>")
    expect(findAll(root, "c")).toHaveLength(1)
  })

  it("matches local names and attributes across prefixes", () => {
    const root = parseXml('<w:p><w:pStyle w:val="Heading1"/></w:p>')
    const style = findAll(root, "pStyle")[0]
    expect(attr(style, "val")).toBe("Heading1")
  })

  it("closes unbalanced tags by name and survives a bare '<' and unterminated input", () => {
    const root = parseXml("<a><b>one</a> 1 < 2 <c>tail")
    expect(textContent(root)).toBe("one 1 < 2 tail")
  })

  it("HTML mode: void elements, raw script/style text, case-insensitive names, named entities", () => {
    const root = parseXml("<P>a<BR>b&nbsp;&eacute;&hellip;<script>if (a < b) {}</script><img src=x.png alt=Pic></p>", { html: true })
    const p = findAll(root, "p")[0]
    expect(p.children.map((c) => (typeof c === "string" ? c : c.name))).toEqual(["a", "br", "b\u00a0é…", "script", "img"])
    expect(textContent(findAll(root, "script")[0])).toBe("if (a < b) {}")
    expect(findAll(root, "img")[0].attrs).toEqual({ src: "x.png", alt: "Pic" })
  })

  it("does not overflow the stack on very deep nesting", () => {
    const deep = "<d>".repeat(50_000) + "x" + "</d>".repeat(50_000)
    expect(textContent(parseXml(deep))).toBe("x")
  })

  it("decodes numeric references and leaves unknown ones", () => {
    expect(decodeEntities("&#65;&#x42;&bogus;&#xD800;")).toBe("AB&bogus;&#xD800;")
    expect(decodeEntities("&eacute;")).toBe("&eacute;")
    expect(decodeEntities("&eacute;", true)).toBe("é")
  })

  it("keeps the Rust compat decoder's quirks (only 7 entities, &amp; first)", () => {
    expect(decodeXmlEntitiesCompat("&amp;lt; &#10;&#13;&#233;")).toBe("< \n&#233;")
  })
})

describe("zip helpers", () => {
  it("reads entries in archive order with sizes", async () => {
    const bytes = await zipOf({ "b.txt": "bbbb", "a/c.txt": "c".repeat(1000) })
    const entries = readCentralDirectory(bytes)
    expect(entries.map((e) => [e.name, e.uncompressedSize])).toEqual([["b.txt", 4], ["a/", 0], ["a/c.txt", 1000]])
    expect(entries[2].compressedSize).toBeLessThan(1000)
    const zip = await openZip(bytes)
    expect(await zip.readText("a/c.txt")).toHaveLength(1000)
    expect(await zip.readText("missing")).toBeNull()
  })

  it("rejects non-zip data with a message", async () => {
    await expect(openZip(new TextEncoder().encode("hello"))).rejects.toMatch(/EOCD/)
  })

  it("flags unsafe entry names like the zip crate's enclosed_name", () => {
    for (const bad of ["../x", "a/../../x", "/abs", "\\abs", "C:/x", "a\0b"]) expect(isUnsafeZipName(bad)).toBe(true)
    for (const ok of ["a/b.xhtml", "a/../b", "./a", "OEBPS/chapter.xhtml"]) expect(isUnsafeZipName(ok)).toBe(false)
  })

  it("resolves relative hrefs", () => {
    expect(resolveZipPath("OEBPS/content.opf", "text/ch1.xhtml#x")).toBe("OEBPS/text/ch1.xhtml")
    expect(resolveZipPath("ppt/slides/_rels/slide1.xml.rels", "../media/image1.png")).toBe("ppt/slides/media/image1.png")
    expect(resolveZipPath("xl/workbook.xml", "/xl/worksheets/sheet1.xml")).toBe("xl/worksheets/sheet1.xml")
    expect(resolveZipPath("content.opf", "a.xhtml")).toBe("a.xhtml")
  })
})
