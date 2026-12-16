import { createHash } from "node:crypto"
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs"
import { describe, expect, it } from "vitest"
import { createExtractCommands, isExtractable, type InvokeNext } from "./commands"
import type { PdfjsModule } from "./pdf"
import { makePdf } from "./test-pdf"
import { docxOf, pngHeader, zipOf } from "./test-zip"

const lib = pdfjs as unknown as PdfjsModule
const PROJECT = "/projects/w"
const SOURCES = `${PROJECT}/raw/sources`

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"))
const text = (s: string) => Buffer.from(s, "base64").toString("utf8")

const notAvailable = (path: string) => {
  const name = path.split("/").pop()!
  const ext = name.split(".").pop()!
  return `Text extraction for .${ext} files is not available in the web version yet. Add a text or Markdown version of '${name}' instead.`
}

interface Call {
  cmd: string
  args: Record<string, unknown>
}

/** A stand-in for the Worker: files by path, every call logged. */
function fakeServer(files: Record<string, Uint8Array | string>, overrides: Partial<Record<string, (args: Record<string, unknown>) => unknown>> = {}) {
  const store = new Map<string, Uint8Array>()
  for (const [p, v] of Object.entries(files)) store.set(p, typeof v === "string" ? new TextEncoder().encode(v) : v)
  const calls: Call[] = []
  const next: InvokeNext = async (cmd, args) => {
    calls.push({ cmd, args })
    const override = overrides[cmd]
    if (override) return override(args)
    const path = String(args.path ?? "")
    switch (cmd) {
      case "read_file":
      case "preprocess_file":
        if (/\.(pdf|docx?|pptx|xlsx|odt|epub|xlsb|pages)$/.test(path)) throw notAvailable(path)
        return new TextDecoder().decode(store.get(path))
      case "read_file_as_base64": {
        const bytes = store.get(path)
        if (!bytes) throw `Failed to read '${path}': No such file or directory (os error 2)`
        return { base64: b64(bytes), mimeType: "application/octet-stream" }
      }
      case "write_file_base64":
        store.set(path, unb64(String(args.base64)))
        return null
      case "delete_file":
        if (!store.delete(path)) throw `Failed to delete file '${path}': No such file or directory (os error 2)`
        return null
      default:
        throw `'${cmd}' is not supported in the web version`
    }
  }
  const writes = () => calls.filter((c) => c.cmd === "write_file_base64" || c.cmd === "delete_file").map((c) => [c.cmd, c.args.path])
  return { next, calls, store, writes }
}

const cmds = createExtractCommands({ loadPdfjs: async () => lib, runInWorker: false })

describe("isExtractable", () => {
  it("covers the formats the browser can read", () => {
    for (const p of ["a.pdf", "a.DOCX", "a.docm", "a.pptx", "a.ppsx", "a.xlsx", "a.xlsm", "a.ods", "a.odt", "a.odp", "a.epub", "a.rtf", "a.mobi", "a.doc", "a.xls", "a.xlsb", "a.ppt", "a.pps", "a.pot"]) {
      expect(isExtractable(`/x/${p}`)).toBe(true)
    }
    for (const p of ["a.md", "a.txt", "a.org", "a.png", "a.pages", "a.key", "noext"]) expect(isExtractable(`/x/${p}`)).toBe(false)
  })
})

describe("read_file", () => {
  it("passes non-extractable paths straight to the server", async () => {
    const s = fakeServer({ "/x/a.md": "hello" })
    expect(await cmds.read_file({ path: "/x/a.md" }, s.next)).toBe("hello")
    expect(s.calls).toEqual([{ cmd: "read_file", args: { path: "/x/a.md" } }])
  })

  it("returns the server's text when its cache answers", async () => {
    const s = fakeServer({}, { read_file: () => "from cache" })
    expect(await cmds.read_file({ path: `${SOURCES}/a.docx`, extractImages: false }, s.next)).toBe("from cache")
    expect(s.calls.map((c) => c.cmd)).toEqual(["read_file"])
  })

  it("passes any other server error through unchanged", async () => {
    const s = fakeServer({}, { read_file: () => Promise.reject("read_file requires an absolute path; got relative path 'a.pdf'") })
    await expect(cmds.read_file({ path: "a.pdf" }, s.next)).rejects.toBe("read_file requires an absolute path; got relative path 'a.pdf'")
    expect(s.calls.map((c) => c.cmd)).toEqual(["read_file"])
  })

  it("extracts an Office file, then writes cache text and the AnyDoc marker in Rust order", async () => {
    const path = `${SOURCES}/notes.docx`
    const s = fakeServer({
      [path]: await docxOf('<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Notes</w:t></w:r></w:p>'),
      [`${SOURCES}/.cache/notes.docx.txt.parser`]: "old-format",
    })
    expect(await cmds.read_file({ path, extractImages: false }, s.next)).toBe("# Notes\n\n")
    expect(s.writes()).toEqual([
      ["delete_file", `${SOURCES}/.cache/notes.docx.txt.parser`],
      ["write_file_base64", `${SOURCES}/.cache/notes.docx.txt`],
      ["write_file_base64", `${SOURCES}/.cache/notes.docx.txt.parser`],
    ])
    expect(new TextDecoder().decode(s.store.get(`${SOURCES}/.cache/notes.docx.txt`))).toBe("# Notes\n\n")
    expect(new TextDecoder().decode(s.store.get(`${SOURCES}/.cache/notes.docx.txt.parser`))).toBe("anydoc-0.1.6-v1")
  })

  it("ignores a missing marker and a failed cache write (read_file never fails on the cache)", async () => {
    const path = `${SOURCES}/n.docx`
    const s = fakeServer({ [path]: await docxOf("<w:p><w:r><w:t>x</w:t></w:r></w:p>") }, { write_file_base64: () => Promise.reject("disk full") })
    expect(await cmds.read_file({ path }, s.next)).toBe("x\n\n")
  })

  it("does not write a marker for non-Office files", async () => {
    const path = `/projects/w/docs/paper.pdf`
    const s = fakeServer({ [path]: makePdf([{ lines: ["Hello"] }]) })
    expect(await cmds.read_file({ path }, s.next)).toBe("## Page 1\n\nHello\n")
    expect(s.writes()).toEqual([["write_file_base64", "/projects/w/docs/.cache/paper.pdf.txt"]])
  })

  it("rejects with the extractor's error and writes nothing", async () => {
    const path = `${SOURCES}/bad.docx`
    const s = fakeServer({ [path]: "not a zip" })
    await expect(cmds.read_file({ path }, s.next)).rejects.toMatch(`Failed to parse DOCX '${path}': `)
    expect(s.writes()).toEqual([])
  })

  it("passes the download error through", async () => {
    const s = fakeServer({})
    await expect(cmds.read_file({ path: `${SOURCES}/gone.pdf` }, s.next)).rejects.toBe(
      `Failed to read '${SOURCES}/gone.pdf': No such file or directory (os error 2)`,
    )
  })

  it("leaves formats without a browser parser to the server's message", async () => {
    const path = `${SOURCES}/b.pages`
    const s = fakeServer({ [path]: "x" })
    await expect(cmds.read_file({ path }, s.next)).rejects.toBe(notAvailable(path))
    expect(s.calls.map((c) => c.cmd)).toEqual(["read_file"])
  })

  it("a PDF in raw/sources with images on (the default) saves images to wiki/media/<stem> and skips the cache", async () => {
    const path = `${SOURCES}/paper.pdf`
    const s = fakeServer({ [path]: makePdf([{ lines: ["Hi"], images: [{ width: 120, height: 110, cm: [200, 0, 0, 150, 100, 300] }] }]) })
    expect(await cmds.read_file({ path }, s.next)).toBe(`## Page 1\n\nHi\n\n![](${PROJECT}/wiki/media/paper/img-1.png)\n`)
    expect(s.writes()).toEqual([["write_file_base64", `${PROJECT}/wiki/media/paper/img-1.png`]])
    expect(Array.from(s.store.get(`${PROJECT}/wiki/media/paper/img-1.png`)!.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47])
  })

  it("extractImages: false keeps PDF text only and caches it", async () => {
    const path = `${SOURCES}/paper.pdf`
    const s = fakeServer({ [path]: makePdf([{ lines: ["Hi"], images: [{ width: 120, height: 110, cm: [200, 0, 0, 150, 100, 300] }] }]) })
    expect(await cmds.read_file({ path, extractImages: false }, s.next)).toBe("## Page 1\n\nHi\n")
    expect(s.writes()).toEqual([["write_file_base64", `${SOURCES}/.cache/paper.pdf.txt`]])
  })
})

describe("preprocess_file", () => {
  it("extracts, writes the cache and returns the text", async () => {
    const path = `${SOURCES}/deck.pptx`
    const s = fakeServer({ [path]: await zipOf({ "ppt/slides/slide1.xml": "<a:p><a:t>T</a:t></a:p>" }) })
    expect(await cmds.preprocess_file({ path }, s.next)).toBe("## Slide 1\n\n**T**\n\n\n")
    expect(s.calls.map((c) => c.cmd)).toEqual(["preprocess_file", "read_file_as_base64", "delete_file", "write_file_base64", "write_file_base64"])
  })

  it("fails when the cache cannot be written, like Rust's write_cache(...)?", async () => {
    const path = `${SOURCES}/d.docx`
    const s = fakeServer({ [path]: await docxOf("<w:p><w:r><w:t>x</w:t></w:r></w:p>") }, { write_file_base64: () => Promise.reject("Failed to write binary file 'x': quota") })
    await expect(cmds.preprocess_file({ path }, s.next)).rejects.toBe("Failed to write binary file 'x': quota")
  })

  it("passes other paths to the server", async () => {
    const s = fakeServer({}, { preprocess_file: () => "no preprocessing needed" })
    expect(await cmds.preprocess_file({ path: "/x/a.md" }, s.next)).toBe("no preprocessing needed")
  })
})

describe("image commands", () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex")

  it("extract_and_save_office_images_cmd writes img-N.<ext> and returns SavedImage[]", async () => {
    const src = `${SOURCES}/deck.pptx`
    const png = pngHeader(300, 200)
    const s = fakeServer({
      [src]: await zipOf({
        "ppt/slides/slide1.xml": "<p:sld/>",
        "ppt/slides/_rels/slide1.xml.rels": '<Relationships><Relationship Target="../media/image1.png"/></Relationships>',
        "ppt/media/image1.png": png,
      }),
    })
    const out = await cmds.extract_and_save_office_images_cmd({ sourcePath: src, destDir: `${PROJECT}/wiki/media/deck/`, relTo: `${PROJECT}/wiki` }, s.next)
    expect(out).toEqual([
      {
        index: 1,
        mimeType: "image/png",
        page: 1,
        width: 300,
        height: 200,
        relPath: "media/deck/img-1.png",
        absPath: `${PROJECT}/wiki/media/deck/img-1.png`,
        sha256: sha(png),
      },
    ])
    expect(Array.from(s.store.get(`${PROJECT}/wiki/media/deck/img-1.png`)!)).toEqual(Array.from(png))
  })

  it("extract_and_save_pdf_images_cmd writes PNGs; relPath falls back to the file name outside relTo", async () => {
    const src = `${SOURCES}/p.pdf`
    const s = fakeServer({ [src]: makePdf([{}, { images: [{ width: 120, height: 120, cm: [100, 0, 0, 100, 0, 0] }] }]) })
    const out = (await cmds.extract_and_save_pdf_images_cmd({ sourcePath: src, destDir: "/elsewhere/m", relTo: `${PROJECT}/wiki` }, s.next)) as Record<string, unknown>[]
    expect(out.map(({ index, mimeType, page, width, height, relPath, absPath }) => ({ index, mimeType, page, width, height, relPath, absPath }))).toEqual([
      { index: 1, mimeType: "image/png", page: 2, width: 120, height: 120, relPath: "img-1.png", absPath: "/elsewhere/m/img-1.png" },
    ])
    expect(out[0].sha256).toBe(sha(s.store.get("/elsewhere/m/img-1.png")!))
  })

  it("fails the command when an image cannot be written", async () => {
    const src = `${SOURCES}/deck.pptx`
    const s = fakeServer(
      { [src]: await zipOf({ "word/media/a.png": pngHeader(300, 300) }) },
      { write_file_base64: () => Promise.reject("quota") },
    )
    await expect(cmds.extract_and_save_office_images_cmd({ sourcePath: src, destDir: "/d", relTo: "/" }, s.next)).rejects.toBe("write '/d/img-1.png': quota")
  })
})
