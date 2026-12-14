import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  acceptFromFilters,
  newUploadId,
  normalizeFolderInput,
  sanitizeFileName,
  savePathFor,
  shapeOpenResult,
  uploadFiles,
  uploadPathFor,
  uploadUrl,
} from "./dialog-logic"
import { ask, confirm, message, open, save, __setDialogUiForTests } from "./dialog"
import { useAppDialogStore } from "@/stores/app-dialog-store"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

describe("dialog logic: upload paths", () => {
  it("builds /uploads/<id>/<name> and keeps the original name", () => {
    expect(uploadPathFor("abc123", "Report 2026 (final).pdf")).toBe("/uploads/abc123/Report 2026 (final).pdf")
  })

  it("never lets a file name escape its upload folder", () => {
    expect(sanitizeFileName("../../etc/passwd")).not.toContain("/")
    expect(sanitizeFileName("a\\b.txt")).toBe("a_b.txt")
    expect(sanitizeFileName("..")).toBe("_")
    expect(sanitizeFileName(".")).toBe("_")
    expect(sanitizeFileName("")).toBe("file")
    expect(sanitizeFileName("bad\u0000\u001fname.md")).toBe("bad__name.md")
    expect(uploadPathFor("id", "../x.md")).toMatch(/^\/uploads\/id\/[^/]+$/)
  })

  it("caps very long names but keeps the extension", () => {
    const long = `${"a".repeat(400)}.pdf`
    const safe = sanitizeFileName(long)
    expect(safe.length).toBeLessThanOrEqual(200)
    expect(safe.endsWith(".pdf")).toBe(true)
  })

  it("encodes the virtual path into the upload URL", () => {
    expect(uploadUrl("/uploads/id/a b#.md")).toBe(`/api/file?path=${encodeURIComponent("/uploads/id/a b#.md")}`)
  })

  it("makes URL-safe, unique upload ids", () => {
    const a = newUploadId()
    const b = newUploadId()
    expect(a).toMatch(/^[A-Za-z0-9_-]{16,}$/)
    expect(a).not.toBe(b)
  })
})

describe("dialog logic: picker options and result shape", () => {
  it("turns Tauri filters into an accept= list", () => {
    expect(acceptFromFilters([{ name: "Docs", extensions: ["md", "PDF"] }, { name: "Img", extensions: ["png"] }])).toBe(
      ".md,.pdf,.png",
    )
    expect(acceptFromFilters([{ name: "zip", extensions: ["zip"] }])).toBe(".zip")
  })

  it("accepts everything when a filter has * or there are no filters", () => {
    expect(acceptFromFilters([{ name: "Docs", extensions: ["md"] }, { name: "All", extensions: ["*"] }])).toBe("")
    expect(acceptFromFilters(undefined)).toBe("")
    expect(acceptFromFilters([])).toBe("")
  })

  it("returns string for single, string[] for multiple, null on cancel", () => {
    expect(shapeOpenResult(["/uploads/a/x.md"], false)).toBe("/uploads/a/x.md")
    expect(shapeOpenResult(["/uploads/a/x.md"], undefined)).toBe("/uploads/a/x.md")
    expect(shapeOpenResult(["/uploads/a/x.md", "/uploads/b/y.md"], true)).toEqual([
      "/uploads/a/x.md",
      "/uploads/b/y.md",
    ])
    expect(shapeOpenResult([], true)).toBeNull()
    expect(shapeOpenResult([], false)).toBeNull()
  })

  it("save() target lives under /uploads/<id>/<basename of defaultPath>", () => {
    expect(savePathFor("My Wiki.llmwiki.zip", "id1")).toBe("/uploads/id1/My Wiki.llmwiki.zip")
    expect(savePathFor("C:\\Users\\me\\x.zip", "id1")).toBe("/uploads/id1/x.zip")
    expect(savePathFor("/home/me/y.zip", "id1")).toBe("/uploads/id1/y.zip")
    expect(savePathFor(undefined, "id1")).toBe("/uploads/id1/download")
  })
})

describe("dialog logic: folder prompt input", () => {
  it("accepts a virtual folder and tidies slashes", () => {
    expect(normalizeFolderInput("/projects")).toEqual({ ok: true, path: "/projects" })
    expect(normalizeFolderInput("  /projects//wiki/ ")).toEqual({ ok: true, path: "/projects/wiki" })
    expect(normalizeFolderInput("\\projects\\wiki")).toEqual({ ok: true, path: "/projects/wiki" })
  })

  it("rejects empty, relative, dot-segment and foreign-root paths with a message", () => {
    for (const bad of ["", "   ", "projects/wiki", "/projects/../etc", "/projects/./x", "/etc", "/"]) {
      const r = normalizeFolderInput(bad)
      expect(r.ok, bad).toBe(false)
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0)
    }
  })
})

describe("dialog logic: uploadFiles", () => {
  let fetchMock: ReturnType<typeof vi.fn>
  beforeEach(() => {
    fetchMock = vi.fn()
  })

  it("PUTs each file's bytes to /api/file and returns the virtual paths", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true }))
    let n = 0
    const files = [new File(["# hi"], "a.md", { type: "text/markdown" }), new File([new Uint8Array([1, 2])], "b.bin")]
    const res = await uploadFiles(files, { fetch: fetchMock, newId: () => `id${++n}` })
    expect(res.failures).toEqual([])
    expect(res.paths).toEqual(["/uploads/id1/a.md", "/uploads/id2/b.bin"])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`/api/file?path=${encodeURIComponent("/uploads/id1/a.md")}`)
    expect(init.method).toBe("PUT")
    expect(init.credentials).toBe("same-origin")
    expect(new Headers(init.headers).get("x-wiki-end")).toBe("1")
    expect(new Headers(init.headers).get("content-type")).toBe("text/markdown")
    expect(init.body).toBe(files[0])
    expect(new Headers(fetchMock.mock.calls[1][1].headers).get("content-type")).toBe("application/octet-stream")
  })

  it("collects server and network failures but keeps the good uploads", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: "File is larger than 25 MiB" }, 413))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    let n = 0
    const files = [new File(["1"], "ok.md"), new File(["2"], "big.pdf"), new File(["3"], "net.txt")]
    const res = await uploadFiles(files, { fetch: fetchMock, newId: () => `id${++n}` })
    expect(res.paths).toEqual(["/uploads/id1/ok.md"])
    expect(res.failures).toEqual([
      { name: "big.pdf", error: "File is larger than 25 MiB" },
      { name: "net.txt", error: expect.stringContaining("Failed to fetch") },
    ])
  })
})

describe("dialog shim: open/save", () => {
  afterEach(() => {
    __setDialogUiForTests(null)
    vi.unstubAllGlobals()
  })

  it("open({directory:true}) asks for a virtual folder, default /projects", async () => {
    const promptFolder = vi.fn().mockResolvedValue("/projects/wiki")
    __setDialogUiForTests({ promptFolder, pickFiles: vi.fn() })
    await expect(open({ directory: true, multiple: false, title: "Open Wiki Project" })).resolves.toBe("/projects/wiki")
    expect(promptFolder).toHaveBeenCalledWith({ title: "Open Wiki Project", defaultPath: "/projects" })
  })

  it("open({directory:true, multiple:true}) returns an array; cancel returns null", async () => {
    const promptFolder = vi.fn().mockResolvedValueOnce("/projects/a").mockResolvedValueOnce(null)
    __setDialogUiForTests({ promptFolder, pickFiles: vi.fn() })
    await expect(open({ directory: true, multiple: true })).resolves.toEqual(["/projects/a"])
    await expect(open({ directory: true })).resolves.toBeNull()
  })

  it("open() for files uploads the picked files and returns their virtual paths", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal("fetch", fetchMock)
    const pickFiles = vi.fn().mockResolvedValue([new File(["x"], "a.md"), new File(["y"], "b.md")])
    __setDialogUiForTests({ promptFolder: vi.fn(), pickFiles })
    const result = await open({ multiple: true, filters: [{ name: "Docs", extensions: ["md"] }] })
    expect(pickFiles).toHaveBeenCalledWith({ multiple: true, accept: ".md" })
    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(2)
    for (const p of result as string[]) expect(p).toMatch(/^\/uploads\/[A-Za-z0-9_-]+\/(a|b)\.md$/)
  })

  it("open() for a single file returns a string, and null when the picker is cancelled", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ ok: true })))
    const pickFiles = vi.fn().mockResolvedValueOnce([new File(["x"], "p.zip")]).mockResolvedValueOnce(null)
    __setDialogUiForTests({ promptFolder: vi.fn(), pickFiles })
    const one = await open({ multiple: false, filters: [{ name: "zip", extensions: ["zip"] }] })
    expect(typeof one).toBe("string")
    expect(one).toMatch(/\/p\.zip$/)
    await expect(open({ multiple: false })).resolves.toBeNull()
  })

  it("open() tells the user which uploads failed and returns only the good ones", async () => {
    useAppDialogStore.setState({ current: null, queue: [] })
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => jsonResponse({ ok: true }))
      .mockImplementationOnce(async () => jsonResponse({ ok: false, error: "File is larger than 25 MiB" }, 413))
    vi.stubGlobal("fetch", fetchMock)
    const pickFiles = vi.fn().mockResolvedValue([new File(["x"], "ok.md"), new File(["y"], "big.pdf")])
    __setDialogUiForTests({ promptFolder: vi.fn(), pickFiles })
    const pending = open({ multiple: true })
    await vi.waitFor(() => expect(useAppDialogStore.getState().current).not.toBeNull())
    const alert = useAppDialogStore.getState().current!
    expect(alert.kind).toBe("alert")
    expect(alert.message).toContain("big.pdf: File is larger than 25 MiB")
    useAppDialogStore.getState().settle(alert.id, true)
    const result = (await pending) as string[]
    expect(result).toHaveLength(1)
    expect(result[0]).toMatch(/\/ok\.md$/)
  })

  it("save() returns a virtual path under /uploads named after defaultPath", async () => {
    await expect(save({ defaultPath: "wiki.llmwiki.zip" })).resolves.toMatch(/^\/uploads\/[A-Za-z0-9_-]+\/wiki\.llmwiki\.zip$/)
  })
})

describe("dialog shim: message/ask/confirm use the app's own dialog", () => {
  beforeEach(() => {
    useAppDialogStore.setState({ current: null, queue: [] })
  })

  it("message() shows an alert with title and resolves 'Ok'", async () => {
    const p = message("Failed to open the project folder.", { title: "Open project folder", kind: "error" })
    const current = useAppDialogStore.getState().current!
    expect(current.kind).toBe("alert")
    expect(current.title).toBe("Open project folder")
    expect(current.message).toBe("Failed to open the project folder.")
    useAppDialogStore.getState().settle(current.id, true)
    await expect(p).resolves.toBe("Ok")
  })

  it("message() accepts a string as the title", async () => {
    const p = message("Body", "Title")
    const current = useAppDialogStore.getState().current!
    expect(current.title).toBe("Title")
    useAppDialogStore.getState().settle(current.id, true)
    await p
  })

  it("ask() is a Yes/No confirm; confirm() is OK/Cancel", async () => {
    const a = ask("Delete?", { title: "Q" })
    let current = useAppDialogStore.getState().current!
    expect(current.kind).toBe("confirm")
    expect(current.confirmLabel).toBe("Yes")
    expect(current.cancelLabel).toBe("No")
    useAppDialogStore.getState().settle(current.id, false)
    await expect(a).resolves.toBe(false)

    const c = confirm("Sure?", { okLabel: "Go", cancelLabel: "Stop" })
    current = useAppDialogStore.getState().current!
    expect(current.confirmLabel).toBe("Go")
    expect(current.cancelLabel).toBe("Stop")
    useAppDialogStore.getState().settle(current.id, true)
    await expect(c).resolves.toBe(true)
  })
})
