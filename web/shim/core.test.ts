import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { convertFileSrc, invoke, isTauri, __resetCoreShimForTests, __setArchiveDepsForTests } from "./core"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

describe("core shim: invoke", () => {
  let fetchMock: ReturnType<typeof vi.fn>
  let assign: ReturnType<typeof vi.fn>

  beforeEach(() => {
    __resetCoreShimForTests()
    fetchMock = vi.fn()
    assign = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    vi.stubGlobal("location", { pathname: "/wiki/page", search: "?a=1", hash: "", assign })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("POSTs {cmd, args} to /api/invoke with the wiki-end header and resolves result", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, result: ["a", "b"] }))
    const result = await invoke<string[]>("list_directory", { path: "/projects/wiki", includeHidden: false })
    expect(result).toEqual(["a", "b"])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/invoke")
    expect(init.method).toBe("POST")
    expect(init.credentials).toBe("same-origin")
    expect(new Headers(init.headers).get("x-wiki-end")).toBe("1")
    expect(new Headers(init.headers).get("content-type")).toBe("application/json")
    expect(JSON.parse(init.body)).toEqual({
      cmd: "list_directory",
      args: { path: "/projects/wiki", includeHidden: false },
    })
  })

  it("drops undefined-valued arg keys (Tauri semantics) and defaults args to {}", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true, result: null }))
    await invoke("read_file", { path: "/projects/wiki/a.md", extractImages: undefined })
    await invoke("get_file_change_queue")
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      cmd: "read_file",
      args: { path: "/projects/wiki/a.md" },
    })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ cmd: "get_file_change_queue", args: {} })
  })

  it("keeps falsy results such as false and 0, and maps a missing result to null", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, result: false }))
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, result: 0 }))
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }))
    await expect(invoke("file_exists", { path: "/x" })).resolves.toBe(false)
    await expect(invoke("get_file_size", { path: "/x" })).resolves.toBe(0)
    await expect(invoke("write_file", { path: "/x", contents: "" })).resolves.toBeNull()
  })

  it("rejects with the BARE server error string (callers do String(err))", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: false, error: "File does not exist: '/projects/wiki/x.md'" }))
    const err = await invoke("read_file", { path: "/projects/wiki/x.md" }).catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toBe("File does not exist: '/projects/wiki/x.md'")
    expect(String(err)).toBe("File does not exist: '/projects/wiki/x.md'")
  })

  it("passes a server error through even when the HTTP status is not 200", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: false, error: "Unsupported command: clip_server_status" }, 400))
    await expect(invoke("clip_server_status")).rejects.toBe("Unsupported command: clip_server_status")
  })

  it("on HTTP 401 navigates to /login?next=<current path> and rejects with 'Not signed in'", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: false, error: "unauthorized" }, 401))
    await expect(invoke("open_project", { path: "/projects/wiki" })).rejects.toBe("Not signed in")
    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(`/login?next=${encodeURIComponent("/wiki/page?a=1")}`)
  })

  it("redirects only once when several calls get 401 at the same time", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401))
    const results = await Promise.allSettled([invoke("a"), invoke("b"), invoke("c")])
    expect(results.every((r) => r.status === "rejected" && r.reason === "Not signed in")).toBe(true)
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it("does not redirect when already on the login page", async () => {
    vi.stubGlobal("location", { pathname: "/login", search: "", hash: "", assign })
    fetchMock.mockResolvedValue(jsonResponse({}, 401))
    await expect(invoke("a")).rejects.toBe("Not signed in")
    expect(assign).not.toHaveBeenCalled()
  })

  it("rejects with a string when the network fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"))
    const err = await invoke("list_directory", { path: "/projects" }).catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toContain("Failed to fetch")
    expect(err).toContain("list_directory")
  })

  it("rejects with a clear string when the server says the command is not supported (404/501 without JSON)", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
    fetchMock.mockResolvedValueOnce(new Response("Not Implemented", { status: 501 }))
    const e1 = await invoke("api_server_status").catch((e: unknown) => e)
    const e2 = await invoke("clip_server_status").catch((e: unknown) => e)
    expect(e1).toBe("'api_server_status' is not supported in the web version")
    expect(e2).toBe("'clip_server_status' is not supported in the web version")
  })

  it("rejects with a string on a non-JSON server error", async () => {
    fetchMock.mockResolvedValue(new Response("<html>oops</html>", { status: 500 }))
    const err = await invoke("open_project", { path: "/projects/wiki" }).catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toContain("500")
    expect(err).toContain("open_project")
  })

  it("rejects with a string when the JSON has the wrong shape", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ hello: "world" }))
    const err = await invoke("open_project").catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toContain("open_project")
  })

  it("handles desktop-only commands in the browser without calling the server", async () => {
    vi.stubGlobal("open", vi.fn())
    await expect(invoke("set_close_behavior", { value: "minimize" })).resolves.toBeNull()
    await expect(invoke("open_project_folder", { path: "/projects/wiki" })).resolves.toBeNull()
    await expect(
      invoke("open_path_in_project", { projectPath: "/projects/wiki", targetPath: "/projects/wiki/raw" }),
    ).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("answers the desktop-only proxy and vector-maintenance commands in the browser", async () => {
    await expect(invoke("set_proxy_env", { config: { enabled: true, url: "http://p" } })).resolves.toBe("disabled")
    await expect(invoke("vector_optimize_chunks", { projectPath: "/projects/wiki" })).resolves.toBeNull()
    await expect(invoke("vector_drop_legacy", { projectPath: "/projects/wiki" })).resolves.toBeNull()
    await expect(invoke("vector_legacy_row_count", { projectPath: "/projects/wiki" })).resolves.toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("reports the Claude Code and Codex CLIs as not available, without rejecting detect", async () => {
    for (const cmd of ["claude_cli_detect", "codex_cli_detect"]) {
      const r = await invoke<{ installed: boolean; version: unknown; path: unknown; error: string }>(cmd)
      expect(r.installed).toBe(false)
      expect(r.version).toBeNull()
      expect(r.path).toBeNull()
      expect(r.error).toMatch(/web version/i)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects CLI spawn with a plain string that names the web version, and kill is a no-op", async () => {
    for (const cmd of ["claude_cli_spawn", "codex_cli_spawn"]) {
      const err = await invoke(cmd, { streamId: "s1" }).catch((e: unknown) => e)
      expect(typeof err).toBe("string")
      expect(err).toMatch(/web version/i)
      // Must not match the transport's "not installed" regex, which would
      // tell the user to install a program that cannot help here.
      expect(err).not.toMatch(/not found|No such file|executable file not found/i)
    }
    await expect(invoke("claude_cli_kill", { streamId: "s1" })).resolves.toBeNull()
    await expect(invoke("codex_cli_kill", { streamId: "s1" })).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects mcp_server_entry_path with the remote /mcp address of this site", async () => {
    vi.stubGlobal("location", { origin: "https://wiki.example.test", pathname: "/", search: "", hash: "", assign })
    const err = await invoke("mcp_server_entry_path").catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toContain("https://wiki.example.test/mcp")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("export_project_archive reads the project through /api/invoke and downloads a ZIP", async () => {
    const downloads: string[] = []
    __setArchiveDepsForTests({ download: (name) => void downloads.push(name) })
    try {
      fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
        const { cmd } = JSON.parse(init.body)
        if (cmd === "list_directory") {
          return jsonResponse({ ok: true, result: [{ name: "a.md", path: "/projects/wiki/a.md", is_dir: false }] })
        }
        if (cmd === "read_file_as_base64") return jsonResponse({ ok: true, result: { base64: "eA==", mimeType: "text/markdown" } })
        return jsonResponse({ ok: false, error: `unexpected ${cmd}` })
      })
      await expect(
        invoke("export_project_archive", { projectPath: "/projects/wiki", destination: "/uploads/i/wiki.llmwiki.zip" }),
      ).resolves.toBeNull()
      expect(downloads).toEqual(["wiki.llmwiki.zip"])
    } finally {
      __setArchiveDepsForTests(null)
    }
  })

  it("import_project_archive reads the uploaded ZIP through /api/file and reports a bad file as a string", async () => {
    fetchMock.mockResolvedValue(new Response("not a zip", { status: 200 }))
    const err = await invoke("import_project_archive", { archivePath: "/uploads/i/w.zip", destination: "/projects/c" }).catch(
      (e: unknown) => e,
    )
    expect(typeof err).toBe("string")
    expect(fetchMock.mock.calls[0][0]).toBe("/api/file?path=%2Fuploads%2Fi%2Fw.zip")
  })

  it("rejects anytxt_search with a string that explains the web version cannot search this computer", async () => {
    const err = await invoke("anytxt_search", { query: "x", config: {}, maxResults: 5 }).catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    expect(err).toMatch(/AnyTXT/)
    expect(err).toMatch(/web version/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("answers the chat agent commands in the browser (web/shim/agent), not on the server", async () => {
    // No project is open in this test, so the browser handlers reject with
    // lib.rs's "Unknown project" string — without any /api/invoke call.
    for (const cmd of ["agent_start_turn_stream", "agent_start_turn", "agent_cancel_turn"]) {
      const err = await invoke(cmd, { projectId: "p-none", sessionId: "s", request: { message: "hi" } }).catch((e: unknown) => e)
      expect(err).toBe("Unknown project: p-none")
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("keeps agent_list_skills a server command", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, result: [] }))
    await expect(invoke("agent_list_skills", { projectPath: "/projects/wiki" })).resolves.toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("read_file for a Markdown file goes to the server once and returns its text", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, result: "# hello" }))
    await expect(invoke("read_file", { path: "/projects/wiki/wiki/a.md" })).resolves.toBe("# hello")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).cmd).toBe("read_file")
  })

  it("read_file for a PDF returns the server's cached text without extracting again", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, result: "## Page 1\n\ncached" }))
    await expect(invoke("read_file", { path: "/projects/wiki/raw/sources/a.pdf" })).resolves.toBe("## Page 1\n\ncached")
    expect(fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).cmd)).toEqual(["read_file"])
  })

  it("read_file for a DOCX the server cannot read yet downloads it and extracts it in the browser", async () => {
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      const { cmd } = JSON.parse(init.body)
      if (cmd === "read_file") {
        return jsonResponse({ ok: false, error: "Text extraction for .docx files is not available in the web version yet." })
      }
      if (cmd === "read_file_as_base64") return jsonResponse({ ok: true, result: { base64: "AAAA", mimeType: "application/octet-stream" } })
      return jsonResponse({ ok: true, result: null })
    })
    // Four zero bytes are not a ZIP, so extraction fails, but only after the
    // browser path ran: the server was asked for the bytes.
    const err = await invoke("read_file", { path: "/projects/wiki/raw/sources/a.docx" }).catch((e: unknown) => e)
    expect(typeof err).toBe("string")
    const cmds = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).cmd)
    expect(cmds.slice(0, 2)).toEqual(["read_file", "read_file_as_base64"])
  })

  it("open_path_in_project opens a file in a new tab through /api/file", async () => {
    const openMock = vi.fn()
    vi.stubGlobal("open", openMock)
    await invoke("open_path_in_project", { projectPath: "/projects/wiki", targetPath: "raw/sources/a b.pdf" })
    expect(openMock).toHaveBeenCalledWith(
      `/api/file?path=${encodeURIComponent("/projects/wiki/raw/sources/a b.pdf")}`,
      "_blank",
      "noopener",
    )
  })
})

describe("core shim: convertFileSrc and isTauri", () => {
  it("maps a virtual path to /api/file?path=<encoded>", () => {
    expect(convertFileSrc("/projects/wiki/assets/my pic#1.png")).toBe(
      "/api/file?path=%2Fprojects%2Fwiki%2Fassets%2Fmy%20pic%231.png",
    )
  })

  it("encodes non-ASCII names once", () => {
    expect(convertFileSrc("/projects/wiki/图.png")).toBe(`/api/file?path=${encodeURIComponent("/projects/wiki/图.png")}`)
  })

  it("reports that it is not running inside Tauri", () => {
    expect(isTauri()).toBe(false)
  })
})

