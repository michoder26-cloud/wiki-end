// Zip-bomb limits for the document extractors, and the worker client's
// fallback and timeout rules. (Review finding 2, 2026-12-14.)
import JSZip from "jszip"
import { afterEach, describe, expect, it, vi } from "vitest"
import { extractZipInWorker } from "./worker-client"
import { openZip } from "./zip"

async function zipOf(entries: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [n, c] of Object.entries(entries)) zip.file(n, c)
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
}

/** Patches both headers of `name` so the ZIP claims `claimed` expanded bytes. */
function lieAboutSize(bytes: Uint8Array, name: string, claimed: number): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const target = new TextEncoder().encode(name)
  let patched = 0
  for (let i = 0; i + 46 < bytes.length; i++) {
    const sig = view.getUint32(i, true)
    const local = sig === 0x04034b50
    if (!local && sig !== 0x02014b50) continue
    const nameAt = i + (local ? 30 : 46)
    if (view.getUint16(i + (local ? 26 : 28), true) !== target.length) continue
    if (!target.every((b, k) => bytes[nameAt + k] === b)) continue
    view.setUint32(i + (local ? 22 : 24), claimed, true)
    patched++
  }
  if (patched !== 2) throw new Error(`patched ${patched}`)
  return bytes
}

describe("openZip size limits (counted while inflating)", () => {
  it("refuses an entry that expands past the per-entry limit, even when it lies about its size", async () => {
    const honest = await zipOf({ "word/document.xml": "x".repeat(5000) })
    const lying = lieAboutSize(await zipOf({ "word/document.xml": "x".repeat(5000) }), "word/document.xml", 10)
    for (const bytes of [honest, lying]) {
      const zip = await openZip(bytes, { maxEntryBytes: 1000 })
      await expect(zip.readBytes("word/document.xml")).rejects.toBe(
        "Zip entry 'word/document.xml' expands past the 0 MB safety limit",
      )
    }
  })

  it("refuses once the whole document has expanded past the archive limit", async () => {
    const zip = await openZip(await zipOf({ "a.xml": "a".repeat(800), "b.xml": "b".repeat(800) }), { maxTotalBytes: 1000 })
    expect((await zip.readBytes("a.xml"))?.length).toBe(800)
    await expect(zip.readText("b.xml")).rejects.toBe("Zip document expands past the 0 MB safety limit")
  })

  it("still returns null for a missing entry and normal bytes under the limits", async () => {
    const zip = await openZip(await zipOf({ "a.xml": "hello" }))
    expect(await zip.readBytes("missing.xml")).toBeNull()
    expect(await zip.readText("a.xml")).toBe("hello")
  })
})

type Handler = ((e: unknown) => void) | null
class FakeWorker {
  static script: (w: FakeWorker, data: unknown) => void = () => {}
  onmessage: Handler = null
  onerror: Handler = null
  terminated = false
  postMessage(data: unknown) {
    queueMicrotask(() => FakeWorker.script(this, data))
  }
  terminate() {
    this.terminated = true
  }
  reply(data: unknown) {
    this.onmessage?.({ data })
  }
  fail() {
    this.onerror?.({ preventDefault() {} })
  }
}

describe("extractZipInWorker", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  const docx = () =>
    zipOf({
      "[Content_Types].xml": "<Types/>",
      "word/document.xml":
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>inline</w:t></w:r></w:p></w:body></w:document>',
    })

  it("falls back to the page only when the worker failed before it started", async () => {
    vi.stubGlobal("Worker", FakeWorker)
    FakeWorker.script = (w) => w.fail()
    await expect(extractZipInWorker(await docx(), "/p/raw/sources/a.docx")).resolves.toContain("inline")
  })

  it("does not rerun a job on the page after the worker started and then crashed (e.g. out of memory)", async () => {
    vi.stubGlobal("Worker", FakeWorker)
    FakeWorker.script = (w) => {
      w.reply({ ready: true })
      w.fail()
    }
    await expect(extractZipInWorker(await docx(), "/p/raw/sources/a.docx")).rejects.toBe(
      "Text extraction stopped for '/p/raw/sources/a.docx': the document is too large or damaged",
    )
  })

  it("gives up after the time limit and stops the worker", async () => {
    vi.stubGlobal("Worker", FakeWorker)
    let worker: FakeWorker | undefined
    FakeWorker.script = (w) => {
      worker = w
      w.reply({ ready: true })
    }
    const p = extractZipInWorker(await docx(), "/p/raw/sources/a.docx", { timeoutMs: 20 })
    await expect(p).rejects.toBe("Text extraction timed out for '/p/raw/sources/a.docx'")
    expect(worker?.terminated).toBe(true)
  })

  it("passes the worker's answer through", async () => {
    vi.stubGlobal("Worker", FakeWorker)
    FakeWorker.script = (w) => {
      w.reply({ ready: true })
      w.reply({ ok: true, text: "from worker" })
    }
    await expect(extractZipInWorker(await docx(), "/p/raw/sources/a.docx")).resolves.toBe("from worker")
  })
})
