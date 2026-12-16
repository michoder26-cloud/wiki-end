$ErrorActionPreference = 'Stop'
# Word 97-2003 .doc and .docx of ONE document with tracked changes (an insertion, a
# deletion inside a paragraph, a deleted paragraph), not accepted. Writes only
# sample-tracked.doc / sample-tracked.docx; the other fixtures come from make-fixtures.ps1.
$out = $PSScriptRoot
$w = New-Object -ComObject Word.Application
$w.Visible = $false; $w.DisplayAlerts = 0
try {
  $d = $w.Documents.Add()
  $d.RemovePersonalInformation = $true
  $d.Content.Text = "Tracked changes test`rKeep this. Remove these words. Keep that.`rThis paragraph goes away.`rLast line."
  $d.TrackRevisions = $true
  # a deletion inside paragraph 2
  $p2 = $d.Paragraphs(2).Range
  $f = $p2.Duplicate; $f.Find.Execute('Remove these words. ') | Out-Null; $f.Delete() | Out-Null
  # an insertion at the end of paragraph 2 (before its paragraph mark)
  $p2 = $d.Paragraphs(2).Range
  $ins = $d.Range($p2.End - 1, $p2.End - 1); $ins.InsertAfter(' Added later.')
  # paragraph 3 deleted whole, its paragraph mark too
  $d.Paragraphs(3).Range.Delete() | Out-Null
  $d.SaveAs2("$out\sample-tracked.doc", 0)
  $d.SaveAs2("$out\sample-tracked.docx", 16)
  "revisions: $($d.Revisions.Count)"
  $d.Close(0)
} finally { $w.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($w) }
'done'
