import { DurableObject } from "cloudflare:workers"
import { jsonResponse, MAX_INVOKE_BYTES, readBody } from "./body"
import { ChangeLog } from "./changes"
import { COMMANDS, type CommandContext } from "./commands"
import type { Fetcher } from "./embedding"
import { serveMimeFor, vpath } from "./commands/fs"
import { Guard, type Gate, type RateKind } from "./guard"
import { runTool, type ToolResult } from "./mcp-tools"
import { registerSkillTools } from "./mcp-skill-tools"
import { registerWikiTools } from "./mcp-wiki-tools"
import { isWithin, parentOf as parentOfPath, PathError } from "./paths"
import { VectorStore } from "./vectors"
import { FsError, osMessage, Vfs } from "./vfs"

registerWikiTools()
registerSkillTools()

export type InvokeResult = { ok: true; result: unknown } | { ok: false; error: string }
export type RawFile = { ok: true; bytes: Uint8Array; mime: string } | { ok: false; status: 400 | 404; error: string }

/**
 * One wiki deployment = one WikiStore instance (getByName("wiki")).
 * Every command runs here, inside the object, so writes are serialised and
 * the Worker in front of it stays within its small CPU budget.
 */
export class WikiStore extends DurableObject<Env> {
  private readonly vfs: Vfs
  private readonly guard: Guard
  private readonly changes: ChangeLog
  /** Chunk vectors of every project (not an RPC method; tests read lastCost). */
  readonly vectors: VectorStore
  /** Outbound HTTP for embedding requests. Tests replace it with a stub. */
  outboundFetch: Fetcher = (url, init) => fetch(url, init)

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.vfs = new Vfs(ctx.storage)
    this.guard = new Guard(ctx.storage.sql)
    this.changes = new ChangeLog(ctx.storage.sql)
    this.vectors = new VectorStore(ctx.storage)
  }

  private context(): CommandContext {
    return { vfs: this.vfs, now: () => Date.now(), changes: this.changes, vectors: this.vectors, fetch: (url, init) => this.outboundFetch(url, init) }
  }

  /** POST /invoke from the Worker (already signed in and same-origin): {cmd, args} in, InvokeResult out. */
  async fetch(request: Request): Promise<Response> {
    const fail = (status: number, error: string) => jsonResponse({ ok: false, error }, status)
    if (request.method !== "POST" || new URL(request.url).pathname !== "/invoke") return fail(404, "Not found")
    const raw = await readBody(request, MAX_INVOKE_BYTES)
    if (!raw) return fail(413, "Request too large")
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder().decode(raw))
    } catch {
      return fail(400, "Body must be JSON")
    }
    const { cmd, args } = (body ?? {}) as { cmd?: unknown; args?: unknown }
    if (typeof cmd !== "string" || cmd.length === 0 || cmd.length > 100) return fail(400, "cmd must be a command name")
    return jsonResponse(await this.invoke(cmd, (args ?? {}) as Record<string, unknown>))
  }

  async invoke(cmd: string, args: Record<string, unknown>): Promise<InvokeResult> {
    const handler = Object.prototype.hasOwnProperty.call(COMMANDS, cmd) ? COMMANDS[cmd] : undefined
    if (!handler) {
      return { ok: false, error: `The command '${cmd}' is not available in the web version of wiki-end.` }
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return { ok: false, error: `invalid args for command \`${cmd}\`: expected an object` }
    }
    try {
      const result = await handler(this.context(), args)
      return { ok: true, result: result === undefined ? null : result }
    } catch (e) {
      if (typeof e === "string") return { ok: false, error: e }
      // Path and file errors are expected failures; Rust returns them as plain strings.
      if (e instanceof PathError || e instanceof FsError) return { ok: false, error: e.message }
      // Unexpected failure: same shape as panic_guard.rs, details stay in the logs.
      console.error(`command ${cmd} failed`, e)
      return { ok: false, error: `Internal error in ${cmd}: ${e instanceof Error ? e.message : String(e)}` }
    }
  }

  /** Raw bytes for GET /api/file (images, PDFs shown in the app). */
  readRaw(path: string): RawFile {
    let p: string
    try {
      p = vpath(path, "read")
    } catch (e) {
      return { ok: false, status: 400, error: String(e) }
    }
    const meta = this.vfs.stat(p)
    if (!meta || meta.isDir) return { ok: false, status: 404, error: `File does not exist: '${path}'` }
    return { ok: true, bytes: this.vfs.readBytes(p), mime: serveMimeFor(p) }
  }

  /** Raw upload for PUT /api/file. Same rules as write_file_base64 (no history). */
  writeRaw(path: string, bytes: Uint8Array): InvokeResult {
    let p: string
    try {
      p = vpath(path, "upload")
    } catch (e) {
      return { ok: false, error: String(e) }
    }
    try {
      this.vfs.ensureParent(p)
      this.vfs.writeBytes(p, bytes)
    } catch (e) {
      return { ok: false, error: `Failed to write binary file '${path}': ${osMessage(e)}` }
    }
    return { ok: true, result: null }
  }

  /**
   * DELETE /api/skill-upload: remove one file, then the folders it leaves
   * empty, up to (not including) `keep`. Folders are refused.
   */
  removeUploadedFile(path: string, keep: string): { ok: true } | { ok: false; status: 400 | 404; error: string } {
    let p: string
    try {
      p = vpath(path, "delete")
    } catch (e) {
      return { ok: false, status: 400, error: String(e) }
    }
    if (!isWithin(p, keep) || p === keep) return { ok: false, status: 400, error: "Path is outside the skills folder" }
    const meta = this.vfs.stat(p)
    if (!meta) return { ok: false, status: 404, error: "No such file" }
    if (meta.isDir) return { ok: false, status: 400, error: "Give a file, not a folder" }
    this.vfs.remove(p)
    for (let dir = parentOfPath(p); dir !== keep && isWithin(dir, keep); dir = parentOfPath(dir)) {
      if (this.vfs.children(dir).length) break
      this.vfs.remove(dir)
    }
    return { ok: true }
  }

  /** One MCP tool call. `scopes` come from the verified OAuth grant. */
  mcpTool(tool: string, args: Record<string, unknown>, scopes: string[]): ToolResult {
    const safeArgs = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {}
    return runTool({ ...this.context(), scopes: Array.isArray(scopes) ? scopes : [] }, tool, safeArgs)
  }

  sessionSecret(): string {
    return this.guard.sessionSecret()
  }

  loginAllowed(key: string): Gate {
    return this.guard.loginAllowed(key, Date.now())
  }

  loginFailed(key: string): void {
    this.guard.loginFailed(key, Date.now())
  }

  loginSucceeded(key: string): void {
    this.guard.loginSucceeded(key)
  }

  rateAllowed(kind: RateKind, key: string): Gate {
    return this.guard.rateAllowed(kind, key, Date.now())
  }

  rateRecord(kind: RateKind, key: string): void {
    this.guard.rateRecord(kind, key, Date.now())
  }

  rateTake(kind: RateKind, key: string): Gate {
    return this.guard.rateTake(kind, key, Date.now())
  }
}
