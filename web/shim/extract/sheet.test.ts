import { describe, expect, it } from "vitest"
import { extractSpreadsheet, formatFloat, formatExcelDateTime } from "./sheet"
import { zipOf } from "./test-zip"

const XP = "/projects/w/raw/sources/book.xlsx"

interface SheetDef {
  name: string
  xml: string
}

function xlsxOf(sheets: SheetDef[], opts: { shared?: string[]; styles?: string; date1904?: boolean } = {}) {
  const files: Record<string, string> = {
    "[Content_Types].xml": "<Types/>",
    "xl/workbook.xml":
      `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      (opts.date1904 ? '<workbookPr date1904="1"/>' : "") +
      `<sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}</Relationships>`,
  }
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData>${s.xml}</sheetData></worksheet>`
  })
  if (opts.shared) files["xl/sharedStrings.xml"] = `<sst>${opts.shared.map((t) => `<si><t>${t}</t></si>`).join("")}</sst>`
  if (opts.styles) files["xl/styles.xml"] = opts.styles
  return zipOf(files)
}

describe("XLSX (calamine, fs.rs:1095-1206)", () => {
  it("one sheet: no heading, used range as a GFM table, number / bool / error / pipe rules", async () => {
    const xml =
      '<row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2" t="inlineStr"><is><t>Qty</t></is></c></row>' +
      '<row r="3"><c r="B3" t="str"><v>a|b</v></c><c r="C3"><v>42</v></c><c r="D3"><v>3.14159</v></c></row>' +
      '<row r="4"><c r="B4" t="b"><v>1</v></c><c r="C4" t="e"><v>#DIV/0!</v></c><c r="D4"><v>1.5</v></c></row>'
    const bytes = await xlsxOf([{ name: "Only", xml }], { shared: ["Name"] })
    expect(await extractSpreadsheet(bytes, XP)).toBe(
      "| Name | Qty |  |\n| --- | --- | --- |\n| a\\|b | 42 | 3.14 |\n| true | ERR:Div0 | 1.50 |\n\n",
    )
  })

  it("several sheets: a heading per non-empty sheet; dates, times and durations by number format", async () => {
    const styles =
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy/mm/dd"/><numFmt numFmtId="165" formatCode="0.00%"/>' +
      '<numFmt numFmtId="166" formatCode="&quot;day&quot; 0"/></numFmts>' +
      '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="21"/><xf numFmtId="46"/>' +
      '<xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>'
    const dates =
      '<row r="1"><c r="A1" s="1"><v>45292</v></c><c r="B1" s="2"><v>45292.5</v></c><c r="C1" s="3"><v>0.75</v></c>' +
      '<c r="D1" s="4"><v>1.5</v></c><c r="E1" s="5"><v>45292</v></c><c r="F1" s="6"><v>0.25</v></c><c r="G1" s="7"><v>7</v></c></row>'
    const bytes = await xlsxOf(
      [
        { name: "Data", xml: '<row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c></row>' },
        { name: "Empty", xml: "" },
        { name: "Dates", xml: dates },
      ],
      { styles },
    )
    expect(await extractSpreadsheet(bytes, XP)).toBe(
      "## Data\n\n| x |\n| --- |\n\n" +
        "## Dates\n\n| 2024-01-01 | 2024-01-01 12:00:00 | 18:00:00 | 36:00:00 | 2024-01-01 | 0.25 | 7 |\n" +
        "| --- | --- | --- | --- | --- | --- | --- |\n\n",
    )
  })

  it("honours the 1904 date system and rich-text shared strings", async () => {
    const styles = '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'
    const bytes = await zipOf({
      "xl/workbook.xml": '<workbook><workbookPr date1904="true"/><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="/xl/worksheets/s.xml"/></Relationships>',
      "xl/worksheets/s.xml": '<worksheet><sheetData><row><c s="1"><v>43831</v></c><c t="s"><v>0</v></c></row></sheetData></worksheet>',
      "xl/sharedStrings.xml": "<sst><si><r><t>Rich</t></r><r><t xml:space=\"preserve\"> text</t></r><rPh><t>skip</t></rPh></si></sst>",
      "xl/styles.xml": styles,
    })
    expect(await extractSpreadsheet(bytes, XP)).toBe("| 2024-01-02 | Rich text |\n| --- | --- |\n\n")
  })

  it("returns the placeholder for an empty workbook and the open error for a non-zip", async () => {
    expect(await extractSpreadsheet(await xlsxOf([{ name: "A", xml: "" }]), XP)).toBe("[Could not extract data from spreadsheet]")
    await expect(extractSpreadsheet(new Uint8Array([0, 1, 2]), XP)).rejects.toMatch(`Failed to open spreadsheet '${XP}': `)
  })
})

describe("number and date formatting", () => {
  it("formats floats like Rust: integers plain, others {:.2} with round-half-even on exact ties", () => {
    expect(formatFloat(42)).toBe("42")
    expect(formatFloat(-0)).toBe("0")
    expect(formatFloat(1e17)).toBe("100000000000000000")
    expect(formatFloat(2.675)).toBe("2.67") // 2.67499999... in binary
    expect(formatFloat(0.125)).toBe("0.12")
    expect(formatFloat(0.375)).toBe("0.38")
    expect(formatFloat(-1.625)).toBe("-1.62")
    expect(formatFloat(1e21)).toBe("1000000000000000000000.00")
  })

  it("formats Excel date serials", () => {
    expect(formatExcelDateTime(45292.25, "datetime", false)).toBe("2024-01-01 06:00:00")
    expect(formatExcelDateTime(45292.0000001, "datetime", false)).toBe("2024-01-01 00:00:00.009")
    expect(formatExcelDateTime(0.5, "datetime", false)).toBe("12:00:00")
    expect(formatExcelDateTime(-0.25, "duration", false)).toBe("-06:00:00")
    expect(formatExcelDateTime(2.0000001, "duration", false)).toBe("48:00:00.009")
    expect(formatExcelDateTime(1, "datetime", false)).toBe("1900-01-01")
  })
})

describe("ODS (calamine)", () => {
  const OP = "/projects/w/raw/sources/calc.ods"

  function odsOf(tables: string) {
    return zipOf({
      mimetype: "application/vnd.oasis.opendocument.spreadsheet",
      "content.xml": `<office:document-content><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`,
    })
  }

  it("reads typed cells, repeated rows / columns, and trims the used range", async () => {
    const t =
      '<table:table table:name="Sheet1">' +
      '<table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>' +
      "<table:table-row><table:table-cell/>" +
      '<table:table-cell office:value-type="string"><text:p>A<text:s text:c="2"/>B</text:p><text:p>line 2</text:p></table:table-cell>' +
      '<table:table-cell office:value-type="float" office:value="2.5"><text:p>2.5</text:p></table:table-cell>' +
      '<table:table-cell office:value-type="boolean" office:boolean-value="true"/>' +
      '<table:table-cell table:number-columns-repeated="1020"/></table:table-row>' +
      '<table:table-row><table:table-cell/><table:table-cell office:value-type="date" office:date-value="2024-01-01"/>' +
      '<table:table-cell office:value-type="percentage" office:value="0.5"/>' +
      '<table:table-cell office:value-type="float" office:value="3" table:number-columns-repeated="2"/></table:table-row>' +
      '<table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>' +
      "</table:table>"
    expect(await extractSpreadsheet(await odsOf(t), OP)).toBe(
      "| A  B\nline 2 | 2.50 | true |  |\n| --- | --- | --- | --- |\n| 2024-01-01 | 0.50 | 3 | 3 |\n\n",
    )
  })

  it("adds sheet headings when there is more than one table", async () => {
    const one = (name: string, v: string) =>
      `<table:table table:name="${name}"><table:table-row><table:table-cell office:value-type="string"><text:p>${v}</text:p></table:table-cell></table:table-row></table:table>`
    expect(await extractSpreadsheet(await odsOf(one("A", "x") + one("B", "y")), OP)).toBe(
      "## A\n\n| x |\n| --- |\n\n## B\n\n| y |\n| --- |\n\n",
    )
  })
})
