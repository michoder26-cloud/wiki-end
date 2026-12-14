/**
 * The desktop app talks to two servers on the user's own machine: the web
 * clipper server (19827, polled every 3 s) and the local API (19828). In a
 * browser those calls fail, and they would also send project names to any
 * program listening on those ports. This guard refuses them before any
 * request is made. Other local addresses (for example Ollama) still work.
 */
export const DESKTOP_ONLY_PORTS = ["19827", "19828"]
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

export function isDesktopOnlyUrl(input: string): boolean {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return false
  }
  return url.protocol === "http:" && LOOPBACK.has(url.hostname) && DESKTOP_ONLY_PORTS.includes(url.port)
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  return input.url
}

export function installLocalPortGuard(target: { fetch: typeof fetch }): void {
  const inner = target.fetch.bind(target)
  target.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (isDesktopOnlyUrl(urlOf(input))) {
      return Promise.reject(new TypeError("This desktop-only service is not available in the web version"))
    }
    return inner(input, init)
  }) as typeof fetch
}
