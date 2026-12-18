// /api/skill-upload: lets the owner's own computer copy a skills folder (for
// example ~/.claude/skills) into <project>/.llm-wiki/skills, file by file,
// with a secret upload key instead of a browser session.
//
// Off unless the owner sets the Worker secret SKILL_UPLOAD_TOKEN (32+ chars);
// then the route answers 404 like any unknown /api path. It can only write and
// read files under .llm-wiki/skills of one project, never anything else.
//   PUT /api/skill-upload?path=<skill>/<file>[&project=<name>]   body = file bytes
//   GET /api/skill-upload?path=...                                 file bytes back (to check an upload)
//   DELETE /api/skill-upload?path=...                              remove a file the computer no longer has
import { clientKey, wiki } from "./auth"
import { readBody } from "./body"
import { MAX_FILE_BYTES } from "./vfs"

export const SKILL_UPLOAD_PATH = "/api/skill-upload"
const MIN_KEY_LENGTH = 32
const MAX_PATH_LENGTH = 512
const MAX_SEGMENTS = 24
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

function reply(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...extra } })
}

/** Compare two strings in constant time (hashes first, so lengths do not leak). */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ])
  return crypto.subtle.timingSafeEqual(a, b)
}

/** A safe path inside the skills folder, or null. No "..", ".", hidden parts, backslashes or empty parts. */
export function safeSkillPath(raw: string | null): string | null {
  if (!raw || raw.length > MAX_PATH_LENGTH) return null
  if (raw.includes("\\") || raw.includes("\u0000") || raw.startsWith("/")) return null
  const parts = raw.split("/")
  if (parts.length > MAX_SEGMENTS) return null
  for (const p of parts) {
    if (!p || p === "." || p === ".." || p.startsWith(".")) return null
    if (/[\u0000-\u001f]/.test(p)) return null
  }
  return parts.join("/")
}

export async function skillUpload(request: Request, env: Env): Promise<Response> {
  const expected = env.SKILL_UPLOAD_TOKEN
  if (!expected || expected.length < MIN_KEY_LENGTH) return reply(404, { error: "Not found" })
  if (request.method !== "PUT" && request.method !== "GET" && request.method !== "DELETE") {
    return reply(405, { error: "Use PUT, GET or DELETE" }, { Allow: "PUT, GET, DELETE" })
  }

  const store = wiki(env)
  const key = await clientKey(request)
  const gate = await store.rateAllowed("skill-upload-failure", key)
  if (!gate.allowed) {
    return reply(429, { error: "Too many wrong keys. Try again later." }, { "Retry-After": String(gate.retryAfterSeconds) })
  }
  const auth = request.headers.get("Authorization") ?? ""
  const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : ""
  if (!given || !(await sameSecret(given, expected))) {
    await store.rateRecord("skill-upload-failure", key)
    return reply(401, { error: "Wrong or missing upload key" })
  }

  const url = new URL(request.url)
  const rel = safeSkillPath(url.searchParams.get("path"))
  if (!rel) return reply(400, { error: "Bad path: use <skill folder>/<file>, no '..' or hidden parts" })
  const project = url.searchParams.get("project") ?? "wiki"
  if (!PROJECT_NAME.test(project)) return reply(400, { error: "Bad project name" })
  const target = `/projects/${project}/.llm-wiki/skills/${rel}`

  if (request.method === "DELETE") {
    const d = await store.removeUploadedFile(target, `/projects/${project}/.llm-wiki/skills`)
    return d.ok ? reply(200, { ok: true, path: target }) : reply(d.status, { error: d.error })
  }

  if (request.method === "GET") {
    const r = await store.readRaw(target)
    if (!r.ok) return reply(r.status, { error: r.error })
    return new Response(r.bytes, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } })
  }

  const body = await readBody(request, MAX_FILE_BYTES)
  if (!body) return reply(413, { error: `Files can be at most ${MAX_FILE_BYTES / 1024 / 1024} MB` })
  const w = await store.writeRaw(target, body)
  return w.ok ? reply(200, { ok: true, path: target, bytes: body.byteLength }) : reply(400, { error: w.error })
}
