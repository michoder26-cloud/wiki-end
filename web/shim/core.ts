/**
 * Browser stand-in for `@tauri-apps/api/core` (wiki-end web build only).
 *
 * `invoke(cmd, args)` becomes `POST /api/invoke {cmd, args}` against the
 * wiki-end Worker. The promise settles with Tauri semantics:
 *   - resolves with `result` (`()` on the Rust side arrives as `null`);
 *   - rejects with a BARE STRING, because upstream callers do `String(err)`.
 */
import {
  NOT_SIGNED_IN,
  WIKI_END_HEADER,
  __resetRedirectForTests,
  errorToString,
  fileUrl,
  openInNewTab,
  readJson,
  redirectToLogin,
} from "./http-client"
import { exportProjectArchive, importProjectArchive, type ArchiveDeps } from "./archive"

export type InvokeArgs = Record<string, unknown>

/**
 * Commands that only make sense on a desktop and are answered in the
 * browser without a server round trip.
 */
const CLI_NOT_POSSIBLE =
  "This AI provider runs a program on your own computer, so it cannot be used in the web version. " +
  "Choose another provider in Settings, for example OpenAI, Anthropic, Google Gemini or OpenRouter."

function cliDetect(): { installed: false; version: null; path: null; error: string } {
  return { installed: false, version: null, path: null, error: CLI_NOT_POSSIBLE }
}

function cliSpawn(): never {
  // A bare string, like every other invoke rejection. Deliberately avoids the
  // words "not found", which the transport turns into "install claude".
  throw CLI_NOT_POSSIBLE
}

function mcpEntryPath(): never {
  const origin = String((globalThis as { location?: { origin?: string } }).location?.origin ?? "")
  throw (
    "The web version has no local MCP server program. Connect your AI app to this site's " +
    `remote MCP address instead: ${origin}/mcp`
  )
}

/**
 * The chat agent loop runs in the browser (web/shim/agent, port of
 * src-tauri/src/agent/runtime.rs); its tools call the server. Loaded on
 * first use: the agent imports this module, so a static import would be a
 * cycle at load time.
 */
function agentCommand(cmd: string) {
  return async (args: InvokeArgs): Promise<unknown> => {
    const { AGENT_COMMANDS } = await import("./agent/index")
    return AGENT_COMMANDS[cmd](args)
  }
}

const CLIENT_COMMANDS: Record<string, (args: InvokeArgs) => unknown> = {
  // Chat agent: agent_start_turn_stream / agent_start_turn / agent_cancel_turn.
  // agent_list_skills stays a server command.
  agent_start_turn_stream: agentCommand("agent_start_turn_stream"),
  agent_start_turn: agentCommand("agent_start_turn"),
  agent_cancel_turn: agentCommand("agent_cancel_turn"),
  // Window close behaviour (tray vs quit) has no meaning in a tab.
  set_close_behavior: () => null,
  // The desktop sets HTTP(S)_PROXY for its own Rust HTTP calls. A browser
  // uses the system's proxy settings by itself, so nothing is changed.
  set_proxy_env: () => "disabled",
  // Vector-store upkeep: compaction and the old one-row-per-page table only
  // exist in the desktop LanceDB store. The web build never has either.
  vector_optimize_chunks: () => null,
  vector_drop_legacy: () => null,
  vector_legacy_row_count: () => 0,
  // The Claude Code and Codex CLI providers start local programs.
  claude_cli_detect: cliDetect,
  codex_cli_detect: cliDetect,
  claude_cli_spawn: cliSpawn,
  codex_cli_spawn: cliSpawn,
  claude_cli_kill: () => null,
  codex_cli_kill: () => null,
  // Path of the bundled stdio MCP server; the web build serves MCP itself.
  mcp_server_entry_path: mcpEntryPath,
  // AnyTXT Searcher indexes the disks of the owner's own computer through a
  // local service (127.0.0.1:9920). A cloud site cannot reach it, and the
  // browser refuses the call (no CORS / private-network permission).
  anytxt_search: () => {
    throw (
      "AnyTXT search is not available in the web version: AnyTXT is a program on your own computer, " +
      "and a website cannot search your computer's disks. Upload the files you need as sources instead."
    )
  },
  // Project ZIP export/import: built and read in the browser (archive.ts).
  export_project_archive: (args) => exportProjectArchive(args, archiveDeps()),
  import_project_archive: (args) => importProjectArchive(args, archiveDeps()),
  // "Show in Finder/Explorer" — there is no system file manager here.
  open_project_folder: () => null,
  // Opens a project file in the system app. In the browser we open files in
  // a new tab; folders cannot be shown, so that case is a no-op.
  open_path_in_project: (args) => {
    const projectPath = String(args.projectPath ?? "")
    const target = String(args.targetPath ?? "")
    const absolute = target.startsWith("/") ? target : `${projectPath.replace(/\/+$/, "")}/${target}`
    const last = absolute.split("/").pop() ?? ""
    if (/^[^.].*\.[A-Za-z0-9]+$/.test(last)) openInNewTab(fileUrl(absolute))
    return null
  },
}

async function fetchFileBytes(virtualPath: string): Promise<Uint8Array> {
  let res: Response
  try {
    res = await globalThis.fetch(fileUrl(virtualPath), { credentials: "same-origin", headers: { [WIKI_END_HEADER]: "1" } })
  } catch (err) {
    throw `Network error while reading ${virtualPath}: ${errorToString(err)}`
  }
  if (res.status === 401) {
    redirectToLogin()
    throw NOT_SIGNED_IN
  }
  if (!res.ok) throw `Could not read ${virtualPath} (HTTP ${res.status})`
  return new Uint8Array(await res.arrayBuffer())
}

/** Hands the finished file to the browser as a download. */
function downloadBytes(fileName: string, bytes: Uint8Array): void {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/zip" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = fileName
  a.rel = "noopener"
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

let archiveDepsOverride: Partial<ArchiveDeps> | null = null

function archiveDeps(): ArchiveDeps {
  return { invoke: (cmd, args) => invoke(cmd, args), fetchBytes: fetchFileBytes, download: downloadBytes, ...archiveDepsOverride }
}

/** Tests replace the download step (there is no DOM in the test runner). */
export function __setArchiveDepsForTests(deps: Partial<ArchiveDeps> | null): void {
  archiveDepsOverride = deps
}

function notSupported(cmd: string): string {
  return `'${cmd}' is not supported in the web version`
}

/**
 * Document reading (PDF, Office, e-book) happens in the browser
 * (web/shim/extract). These commands ask the server first (cached text),
 * then download and extract. Loaded on first use, so pdf.js and the
 * parsers stay out of the start-up bundle.
 */
const EXTRACT_CMDS = new Set([
  "read_file",
  "preprocess_file",
  "extract_and_save_pdf_images_cmd",
  "extract_and_save_office_images_cmd",
])

export async function invoke<T = unknown>(cmd: string, args: InvokeArgs = {}, _options?: unknown): Promise<T> {
  const local = CLIENT_COMMANDS[cmd]
  if (local) return local(args ?? {}) as T
  if (EXTRACT_CMDS.has(cmd)) {
    const { EXTRACT_COMMANDS } = await import("./extract/commands")
    // `next` goes straight to the server, never back through the extractor.
    return (await EXTRACT_COMMANDS[cmd](args ?? {}, (c, a) => serverInvoke(c, a))) as T
  }
  return serverInvoke<T>(cmd, args)
}

/** POST /api/invoke {cmd, args} and settle with Tauri semantics. */
async function serverInvoke<T = unknown>(cmd: string, args: InvokeArgs = {}): Promise<T> {
  let res: Response
  try {
    res = await globalThis.fetch("/api/invoke", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", [WIKI_END_HEADER]: "1" },
      // JSON.stringify drops keys whose value is undefined — same as Tauri.
      body: JSON.stringify({ cmd, args: args ?? {} }),
    })
  } catch (err) {
    throw `Network error while running '${cmd}': ${errorToString(err)}`
  }

  if (res.status === 401) {
    redirectToLogin()
    throw NOT_SIGNED_IN
  }

  const body = (await readJson(res).catch(() => undefined)) as
    | { ok?: unknown; result?: unknown; error?: unknown }
    | undefined

  if (body && typeof body === "object" && typeof body.ok === "boolean") {
    if (body.ok) return (body.result === undefined ? null : body.result) as T
    throw typeof body.error === "string" ? body.error : errorToString(body.error ?? `'${cmd}' failed`)
  }

  if (res.status === 404 || res.status === 501) throw notSupported(cmd)
  if (!res.ok) throw `Server error ${res.status} while running '${cmd}'`
  throw `Invalid response from the server for '${cmd}'`
}

/** `convertFileSrc(path)` → a same-origin URL that serves the file's bytes. */
export function convertFileSrc(filePath: string, _protocol?: string): string {
  return fileUrl(filePath)
}

/** The web build never runs inside Tauri. */
export function isTauri(): boolean {
  return false
}

export function __resetCoreShimForTests(): void {
  __resetRedirectForTests()
}
