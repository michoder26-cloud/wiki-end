# Desktop document extraction: the contract to port (research 2026-12-14)

Source: a read-only code survey of `src-tauri/src/commands/{fs.rs,ebook.rs,extract_images.rs}` and the TS callers. Line numbers refer to upstream v0.6.13.

## Where things run upstream
- All text extraction is Rust, inside `read_file` and `preprocess_file`.
- MinerU (cloud and local) and vision captioning are TypeScript and already run in the browser.
- Image extraction is two Rust commands that write files: `extract_and_save_pdf_images_cmd`, `extract_and_save_office_images_cmd`. In the web build they fail today; `extractAndSaveSourceImages` catches that and returns `[]` (`src/lib/extract-source-images.ts:209-215`), so ingest goes on without images.

## read_file order (fs.rs:66-130)
1. Cache: `<dir>/.cache/<filename>.txt` if its mtime is at least the source's. For Office files the sidecar `<dir>/.cache/<filename>.txt.parser` must hold exactly `anydoc-0.1.6-v1`. (Ported: `web/worker/src/commands/fs.ts`.)
2. `pdf` → PDF text (below).
3. `org` → org_to_markdown (ported).
4. Office (doc docx docm ppt pps pot pptx pptm ppsx ppsm xls xlsx xlsm xlsb odt ods odp rtf) → AnyDoc `to_markdown`, falling back to the compat parsers (only doc, docx, pptx, xls, xlsx, odt, ods, odp). Errors: `Document exceeds the AnyDoc safety limit ...`, `Encrypted or password-protected documents are not supported`, `no compatibility parser is available for .{ext}`, `AnyDoc failed to extract .{ext}: {e1}; compatibility parser failed: {e2}`. AnyDoc's own output format could not be read (crate source not available).
5. epub, mobi → ebook.rs.
6. Images → `[Image: {name} ({KB:.1} KB)]`; media → `[Media: {name} ({MB:.1} MB)]`; pages/numbers/key → `[Document: {name} — text extraction not supported for .{ext} format]`; anything else → UTF-8 text.

## preprocess_file {path} → string (fs.rs:133-161)
- pdf (text only), org, Office, e-book: run the extractor and write `<parent>/.cache/<filename>.txt`. For Office: delete `.txt.parser`, write the text, then write `anydoc-0.1.6-v1` to `.txt.parser`.
- Other extensions: return `"no preprocessing needed"`, write nothing.
- Callers: `src/lib/source-preprocess.ts:51-74` (pool, failures non-fatal) from `source-lifecycle.ts:284`.

## Formats
- **PDF** (PDFium): per page `## Page {n}\n\n` + raw page text + `\n`, pages joined with `\n\n`; empty pages keep their heading. Password → `PDF is password-protected and cannot be read: '{path}'`; open failure → `Failed to open PDF '{path}': {e}`; a page failure fails the file: `Page {n} text extraction failed in '{path}': {e}`. With extractImages (default true; ingest passes false) and the file directly in `<project>/raw/sources/`, images go to `<project>/wiki/media/<fileStem>/img-{N}.png` and `![](<abs dir>/img-{N}.png)` lines follow each page's text.
- **DOCX** compat: heading style → `#`×(first digit, default 1); numbered → `- text`; else paragraph; runs `***t***` / `**t**` / `*t*`; tables → GFM (row 1 header, `| --- |`, `\|` escaped, rows padded). Fallback XML scanner (`ListParagraph` = list; `w:b`/`w:i` unless val 0/false); empty → `[Could not extract structured text from DOCX]`.
- **DOC**: office_oxide markdown, else plain text, else `[Document: no extractable text found in .doc file]`.
- **PPTX**: `ppt/slides/slideN.xml` sorted by N; `## Slide {k}\n\n`; first `<a:p>` → `**title**\n\n`, the rest `- para\n`, then `\n`; empty → `[Could not extract text from PPTX]`.
- **XLS/XLSX/ODS** (calamine): `## {sheet}\n\n` only with more than one sheet; used range as GFM table; integer floats `42`, other floats `{:.2}`, bools `true/false`, errors `ERR:{Debug}`, dates `YYYY-MM-DD`, `YYYY-MM-DD HH:MM:SS[.mmm]`, serial < 1 `HH:MM:SS`, durations `HH:MM:SS` (hours may pass 24); empty → `[Could not extract data from spreadsheet]`.
- **ODT/ODP**: strip tags of `content.xml` (`>` → space), decode entities, join non-empty trimmed lines with `\n\n`; empty → `[Could not extract text from this file]`.
- **EPUB**: limits 100 MB file, 10,000 entries, 512 MB expanded, ratio 200 for entries over 1 MB, 16 MB per chapter, 32 MB output, 10,000 chapters; unsafe zip paths rejected. Header `# {title}\n\n## Book metadata\n\n- Format: EPUB\n- Author: …\n- Language: …\n- Publisher: …\n\n## Contents` (only present fields; caps title 500, author/publisher 1,000, language 100; title falls back to the file stem). Per spine chapter `\n\n## Chapter {i} · {path≤240}\n\n{text}` via html2text at 120 columns; empty chapters skipped; none → `EPUB contains no extractable chapter text`.
- **MOBI**: DRM → `Encrypted/DRM-protected MOBI files are not supported`; text over 32 MB rejected; language as the Rust enum name (`English`); whole body after the header as `\n\n{text}`.

## Image extraction
- PDF: raster image objects only, skip under 100×100, at most 500, skip a full-page image (≥90% width and height) only when the page also has ≥80 non-space text chars; all re-encoded to PNG; files `img-{N}.png` numbered across the document.
- Office (TS calls it for pptx and docx only): entries under `ppt/media/`, `word/media/`, `xl/media/`; keep png/jpg/jpeg/gif/webp/bmp; 100×100 filter; original bytes saved as `img-{N}.{ext}`; `page` = slide number from `ppt/slides/_rels/slideN.xml.rels`, null for DOCX.
- Args `{sourcePath, destDir, relTo}`; `destDir = <project>/wiki/media/<sourceSummarySlug>`, `relTo = <project>/wiki`. Returns `SavedImage[]` = `{index, mimeType, page|null, width, height, relPath ("media/<slug>/img-N.png"), absPath, sha256}`.

## Porting notes
- The Worker's 10 ms cannot parse documents; the DO has no canvas. Plan: run extractors in the browser (a Web Worker), get bytes via `read_file_as_base64` or `/api/file`, write the cache with `write_file`, then return the text. The VFS keeps mtimes strictly increasing, so the cache check stays valid.
- Libraries: pdfjs-dist (already a dependency) for PDF text and images; JSZip (already a dependency) + DOMParser for DOCX/PPTX/ODT/ODP/EPUB ports of the compat parsers; SheetJS for spreadsheets; MOBI and legacy .doc/.ppt/.rtf need a port or a niche library.
- Text will not match PDFium or AnyDoc byte for byte; the format rules above are the target.
