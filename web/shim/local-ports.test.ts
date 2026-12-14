import { afterEach, describe, expect, it, vi } from "vitest"
import { DESKTOP_ONLY_PORTS, installLocalPortGuard, isDesktopOnlyUrl } from "./local-ports"

describe("desktop-only local ports", () => {
  const original = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = original
  })

  it("matches the clip server and the local API on loopback only", () => {
    expect(DESKTOP_ONLY_PORTS).toEqual(["19827", "19828"])
    for (const url of ["http://127.0.0.1:19827/clips/pending", "http://localhost:19828/x", "http://[::1]:19827/p"]) {
      expect(isDesktopOnlyUrl(url), url).toBe(true)
    }
    for (const url of ["http://127.0.0.1:11434/api/chat", "https://example.com:19827/", "http://example.com:19827/", "http://192.168.1.5:19828/", "http://127.0.0.1/", "/api/invoke"]) {
      expect(isDesktopOnlyUrl(url), url).toBe(false)
    }
  })

  it("refuses those requests without touching the network and passes others through", async () => {
    const inner = vi.fn(async () => new Response("ok"))
    globalThis.fetch = inner as unknown as typeof fetch
    installLocalPortGuard(globalThis)
    await expect(fetch("http://127.0.0.1:19827/project", { method: "POST" })).rejects.toThrow(TypeError)
    await expect(fetch(new Request("http://localhost:19828/projects"))).rejects.toThrow(TypeError)
    expect(inner).not.toHaveBeenCalled()
    expect(await (await fetch("http://127.0.0.1:11434/api/tags")).text()).toBe("ok")
    expect(inner).toHaveBeenCalledTimes(1)
  })
})
