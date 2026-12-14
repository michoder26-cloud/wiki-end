/**
 * Module Web Worker: runs the zip-based extractors (DOCX, PPTX, XLSX, ODF,
 * EPUB) off the main thread. PDF stays on the main thread because pdf.js
 * already parses in its own worker.
 */
import { extractZipDocument } from "./index"
import { errorText } from "./zip"

interface Request {
  bytes: Uint8Array
  path: string
}

// Tells the page the script loaded: from now on a crash is the document's
// fault, and the page must not run the same job again on its own thread.
self.postMessage({ ready: true })

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const text = await extractZipDocument(event.data.bytes, event.data.path)
    self.postMessage({ ok: true, text })
  } catch (e) {
    self.postMessage({ ok: false, error: errorText(e) })
  }
}
