/**
 * Loads pdf.js once, with its own worker, the same way the file preview does
 * (src/components/editor/file-preview.tsx). Browser only.
 */
import type { PdfjsModule } from "./pdf"

let pending: Promise<PdfjsModule> | null = null

export function loadPdfjs(): Promise<PdfjsModule> {
  if (!pending) {
    pending = (async () => {
      const [mod, workerUrl] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
      ])
      mod.GlobalWorkerOptions.workerSrc = workerUrl.default
      return mod as unknown as PdfjsModule
    })()
    pending.catch(() => {
      pending = null
    })
  }
  return pending
}
