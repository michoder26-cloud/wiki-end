/**
 * Runs the zip-based extractors in a module Web Worker when the page can
 * start one, and inline otherwise (Node tests, or a worker that fails to load).
 */
import { extractZipDocument } from "./index"

interface Reply {
  ok: boolean
  text?: string
  error?: string
}

export function extractZipInWorker(bytes: Uint8Array, path: string): Promise<string> {
  if (typeof Worker === "undefined") return extractZipDocument(bytes, path)
  let worker: Worker
  try {
    worker = new Worker(new URL("./extract.worker.ts", import.meta.url), { type: "module" })
  } catch {
    return extractZipDocument(bytes, path)
  }
  return new Promise<string>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<Reply>) => {
      worker.terminate()
      if (event.data.ok) resolve(event.data.text ?? "")
      else reject(event.data.error ?? `Text extraction failed for '${path}'`)
    }
    worker.onerror = (event) => {
      // The worker script could not load or crashed: do the work here instead.
      event.preventDefault()
      worker.terminate()
      extractZipDocument(bytes, path).then(resolve, reject)
    }
    // Copied, not transferred: the inline fallback above still needs the bytes.
    worker.postMessage({ bytes, path })
  })
}
