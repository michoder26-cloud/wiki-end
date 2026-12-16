// The dispatcher's error contract: whatever a reader throws, the user gets a plain string.
// The RTF reader is replaced here so each kind of failure can be thrown on purpose.
import { describe, expect, it, vi } from "vitest"

vi.mock("./rtf", () => ({
  extractRtf: (bytes: Uint8Array) => {
    const how = new TextDecoder().decode(bytes)
    if (how.includes("range")) throw new RangeError("Maximum call stack size exceeded")
    if (how.includes("type")) throw new TypeError("Cannot read properties of undefined (reading 'length')")
    if (how.includes("object")) throw { code: 42 }
    if (how.includes("string")) throw "Failed to parse RTF 'a.rtf': the file does not start with {\\rtf"
    return "fine"
  },
}))

const { extractDocumentText, extractZipDocument } = await import("./index")
const bytes = (s: string) => new TextEncoder().encode(s)
const PATH = "/projects/w/raw/sources/report.rtf"
const GENERIC = "Failed to read 'report.rtf': the document is too large or damaged."

describe("extractZipDocument errors", () => {
  it("turns a RangeError from a reader (e.g. out of stack) into a plain string", async () => {
    await expect(extractZipDocument(bytes("range"), PATH)).rejects.toBe(GENERIC)
  })

  it("turns a TypeError, or any other thrown value, into the same plain string", async () => {
    await expect(extractZipDocument(bytes("type"), PATH)).rejects.toBe(GENERIC)
    await expect(extractZipDocument(bytes("object"), PATH)).rejects.toBe(GENERIC)
  })

  it("passes a reader's own (string) message on unchanged", async () => {
    await expect(extractZipDocument(bytes("string"), PATH)).rejects.toBe("Failed to parse RTF 'a.rtf': the file does not start with {\\rtf")
  })

  it("does the same through extractDocumentText, and for a '.doc' that is really RTF", async () => {
    await expect(extractDocumentText(bytes("range"), PATH)).rejects.toBe(GENERIC)
    await expect(extractDocumentText(bytes("{\\rtf range"), "/x/old.doc")).rejects.toBe("Failed to read 'old.doc': the document is too large or damaged.")
    expect(await extractDocumentText(bytes("ok"), PATH)).toBe("fine")
  })

  it("keeps the messages that come before any reader runs", async () => {
    await expect(extractZipDocument(bytes("x"), "/x/a.unknown")).rejects.toMatch(/^Text extraction for \.unknown files is not available/)
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])
    await expect(extractZipDocument(ole, "/x/secret.docx")).rejects.toBe("Encrypted or password-protected documents are not supported")
  })
})
