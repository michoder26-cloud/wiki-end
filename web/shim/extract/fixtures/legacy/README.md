# Legacy Office test files

Real files saved by Microsoft Office (Word, Excel and PowerPoint 2016) on 2026-12-16
with `make-fixtures.ps1` (Windows, Office installed). The script sets
"remove personal information", so the author fields are empty; the files were checked
for user and account names before they were added.

| File | Saved as | Content |
|---|---|---|
| sample.doc | Word 97-2003 (BIFF/FIB, format 0) | 3 paragraphs (English, numbers, Thai "สวัสดี") and a 2×2 table (Word puts the table in place of the 4th paragraph) |
| sample.xls | Excel 97-2003 (BIFF8, format 56) | sheets "Prices" (text, numbers, a date formula, a time, TRUE, #DIV/0!, a SUM) and "Notes" |
| sample.xlsb | Excel binary workbook (BIFF12, format 50) | the same workbook as sample.xls |
| sample.ppt | PowerPoint 97-2003 (format 1) | 2 slides: a title slide with a Thai subtitle, a title + two bullet points |
| sample.docx, sample.xlsx, sample.pptx | the same documents in the modern formats | test oracles: a legacy reader must give the same text as the existing modern reader for the same document |
