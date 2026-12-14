// Reading request bodies with a byte cap. Shared by the Worker routes and the
// Durable Object, so a body without Content-Length is never buffered whole.

export function declaredTooLarge(request: Request, limit: number): boolean {
  const n = Number(request.headers.get("Content-Length") ?? "0")
  return Number.isFinite(n) && n > limit
}

/** The body, or null as soon as it passes `limit` bytes. */
export async function readBody(request: Request, limit: number): Promise<Uint8Array | null> {
  if (declaredTooLarge(request, limit)) return null
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    parts.push(value)
  }
  if (parts.length === 1) return parts[0]
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

export function jsonResponse(body: unknown, status = 200, extra?: HeadersInit): Response {
  const headers = new Headers(extra)
  headers.set("Content-Type", "application/json; charset=utf-8")
  headers.set("Cache-Control", "no-store")
  headers.set("X-Content-Type-Options", "nosniff")
  return new Response(JSON.stringify(body), { status, headers })
}

/**
 * JSON invoke bodies carry base64 files: a 25 MiB file is about 33.4 MiB of
 * base64, plus the JSON around it.
 */
export const MAX_INVOKE_BYTES = 36 * 1024 * 1024
