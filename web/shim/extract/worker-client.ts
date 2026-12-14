/**
 * Runs the zip-based extractors in a module Web Worker when the page can
 * start one, and inline otherwise (Node tests, or a worker that fails to load).
 */
import { extractZipDocument } from "./index"

interface Reply {
  ready?: boolean
  ok?: boolean
  text?: string
  error?: string
}

/** A document that takes longer than this is stopped (a zip bomb, or a huge sheet). */
export const EXTRACT_TIMEOUT_MS = 120_000

export function extractZipInWorker(bytes: Uint8Array, path: string, opts: { timeoutMs?: number } = {}): Promise<string> {
  if (typeof Worker === "undefined") return extractZipDocument(bytes, path)
  let worker: Worker
  try {
    worker = new Worker(new URL("./extract.worker.ts", import.meta.url), { type: "module" })
  } catch {
    return extractZipDocument(bytes, path)
  }
  return new Promise<string>((resolve, reject) => {
    let started = false
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.terminate()
      fn()
    }
    const timer = setTimeout(
      () => finish(() => reject(`Text extraction timed out for '${path}'`)),
      opts.timeoutMs ?? EXTRACT_TIMEOUT_MS,
    )
    worker.onmessage = (event: MessageEvent<Reply>) => {
      if (event.data.ready) {
        started = true
        return
      }
      finish(() => (event.data.ok ? resolve(event.data.text ?? "") : reject(event.data.error ?? `Text extraction failed for '${path}'`)))
    }
    worker.onerror = (event) => {
      event.preventDefault()
      // Only a worker that never loaded falls back to the page; one that
      // crashed while working (out of memory, a zip bomb) would crash the page too.
      if (!started) finish(() => extractZipDocument(bytes, path).then(resolve, reject))
      else finish(() => reject(`Text extraction stopped for '${path}': the document is too large or damaged`))
    }
    // Copied, not transferred: the inline fallback above still needs the bytes.
    worker.postMessage({ bytes, path })
  })
}
