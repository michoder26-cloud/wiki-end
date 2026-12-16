$ErrorActionPreference = 'Stop'
$out = $PSScriptRoot
$thai = [string]::new([char[]](0x0E2A,0x0E27,0x0E31,0x0E2A,0x0E14,0x0E35)) # sawatdi
# ---- Word .doc (Word 97-2003 = 0)
$w = New-Object -ComObject Word.Application
$w.Visible = $false; $w.DisplayAlerts = 0
try {
  $d = $w.Documents.Add()
  $d.RemovePersonalInformation = $true
  $r = $d.Content
  $r.Text = "Legacy Word test`rSecond paragraph with numbers 42 and 3.5`r$thai wiki-end`rCafe price: 7 EUR"
  $d.Tables.Add($d.Paragraphs(4).Range, 2, 2) | Out-Null
  $t = $d.Tables(1); $t.Cell(1,1).Range.Text = 'Name'; $t.Cell(1,2).Range.Text = 'Qty'; $t.Cell(2,1).Range.Text = 'Apple'; $t.Cell(2,2).Range.Text = '3'
  $d.SaveAs2("$out\sample.doc", 0)
  $d.SaveAs2("$out\sample.docx", 16)
  $d.Close(0)
} finally { $w.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($w) }
# ---- Excel .xls (56) and .xlsb (50)
$x = New-Object -ComObject Excel.Application
$x.Visible = $false; $x.DisplayAlerts = $false
try {
  $b = $x.Workbooks.Add()
  $b.RemovePersonalInformation = $true
  while ($b.Worksheets.Count -lt 2) { [void]$b.Worksheets.Add() }
  $s = $b.Worksheets(1); $s.Name = 'Prices'
  $s.Cells(1,1).Value2 = 'Item'; $s.Cells(1,2).Value2 = 'Price'; $s.Cells(1,3).Value2 = 'Date'; $s.Cells(1,4).Value2 = 'Paid'
  $s.Cells(2,1).Value2 = 'Apple'; $s.Cells(2,2).Value2 = 42; $s.Cells(2,3).Formula = '=DATE(2026,12,16)'; $s.Cells(2,4).Value2 = $true
  $s.Cells(3,1).Value2 = $thai; $s.Cells(3,2).Value2 = 3.14159; $s.Cells(3,3).Value2 = 0.5; $s.Cells(3,3).NumberFormat = 'hh:mm:ss'; $s.Cells(3,4).Formula = '=1/0'
  $s.Cells(4,1).Value2 = 'Total'; $s.Cells(4,2).Formula = '=SUM(B2:B3)'
  $s2 = $b.Worksheets(2); $s2.Name = 'Notes'; $s2.Cells(1,1).Value2 = 'Second sheet'; $s2.Cells(2,2).Value2 = 100000
  $b.SaveAs("$out\sample.xls", 56)
  $b.SaveAs("$out\sample.xlsb", 50)
  $b.SaveAs("$out\sample.xlsx", 51)
  $b.Close($false)
} finally { $x.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($x) }
# ---- PowerPoint .ppt (1 = ppSaveAsPresentation)
$p = New-Object -ComObject PowerPoint.Application
try {
  $pr = $p.Presentations.Add(0)
  $pr.RemovePersonalInformation = -1
  $s1 = $pr.Slides.Add(1, 1)  # title slide
  $s1.Shapes(1).TextFrame.TextRange.Text = 'Legacy slides test'
  $s1.Shapes(2).TextFrame.TextRange.Text = "Subtitle $thai"
  $s2 = $pr.Slides.Add(2, 2)  # title + text
  $s2.Shapes(1).TextFrame.TextRange.Text = 'Second slide'
  $s2.Shapes(2).TextFrame.TextRange.Text = "First point`rSecond point 42"
  $pr.SaveAs("$out\sample.ppt", 1)
  $pr.SaveAs("$out\sample.pptx", 24)
  $pr.Close()
} finally { $p.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($p) }
'done'
