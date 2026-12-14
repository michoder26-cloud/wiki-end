import { existsSync, readdirSync, readFileSync, statSync } from "fs"
import path from "path"
import { describe, expect, it } from "vitest"
import type { Plugin, UserConfig } from "vite"
import { TAURI_SHIMS, WEB_DEV_PROXY_PREFIXES, webModeConfig, wikiEndWebPlugin } from "./vite-web"
import viteConfig from "../../vite.config"

const ROOT = path.resolve(__dirname, "../..")

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

/** Every `@tauri-apps/...` module the shipped upstream code imports, static or dynamic. */
function tauriSpecifiersInSrc(): Set<string> {
  const found = new Set<string>()
  const re = /(?:from\s+|import\s*\(\s*)["'](@tauri-apps\/[^"']+)["']/g
  for (const file of walk(path.join(ROOT, "src"))) {
    if (file.includes(`${path.sep}__tests__${path.sep}`)) continue
    const text = readFileSync(file, "utf-8")
    for (const m of text.matchAll(re)) found.add(m[1])
  }
  return found
}

async function resolveConfig(mode: string): Promise<UserConfig> {
  const fn = viteConfig as unknown as (env: { mode: string; command: "build" | "serve" }) => Promise<UserConfig>
  return fn({ mode, command: "build" })
}

describe("vite web mode: aliases", () => {
  it("finds the @tauri-apps imports of upstream src (sanity check of the scanner)", () => {
    const specs = tauriSpecifiersInSrc()
    expect(specs.has("@tauri-apps/api/core")).toBe(true)
    expect(specs.has("@tauri-apps/plugin-http")).toBe(true) // dynamic import in tauri-fetch.ts
  })

  it("has a shim for every @tauri-apps module imported anywhere in src/", () => {
    for (const spec of tauriSpecifiersInSrc()) {
      expect(TAURI_SHIMS, `missing shim for ${spec}`).toHaveProperty([spec])
    }
  })

  it("points every shim at a file that exists", () => {
    for (const [spec, file] of Object.entries(TAURI_SHIMS)) {
      expect(existsSync(path.join(ROOT, file)), `${spec} -> ${file}`).toBe(true)
    }
  })
})

describe("vite web mode: config", () => {
  it("web mode aliases the shims, keeps @, builds to dist-web and defines __WIKI_END_WEB__", async () => {
    const web = await resolveConfig("web")
    const alias = web.resolve!.alias as Array<{ find: string | RegExp; replacement: string }>
    expect(Array.isArray(alias)).toBe(true)
    const core = alias.find((a) => a.find instanceof RegExp && a.find.test("@tauri-apps/api/core"))
    expect(core?.replacement).toBe(path.join(ROOT, "web/shim/core.ts"))
    // Exact match only: a sub-path must not be rewritten into a broken file path.
    expect(alias.some((a) => a.find instanceof RegExp && a.find.test("@tauri-apps/api/core/extra"))).toBe(false)
    expect(alias.find((a) => a.find === "@")?.replacement).toBe(path.join(ROOT, "src"))
    expect(web.build?.outDir).toBe("dist-web")
    expect(web.define?.__WIKI_END_WEB__).toBe(true)
    expect(web.define?.__APP_VERSION__).toBeDefined()
    const proxy = web.server!.proxy as Record<string, { target: string; changeOrigin?: boolean }>
    for (const prefix of ["/api", "/login", "/logout", "/mcp", "/authorize", "/oauth", "/.well-known"]) {
      expect(proxy[prefix]?.target, prefix).toBe("http://127.0.0.1:8787")
      // Keep the browser's Host so the Worker's Origin == Host CSRF check passes in dev.
      expect(proxy[prefix]?.changeOrigin, prefix).toBe(false)
    }
    expect(WEB_DEV_PROXY_PREFIXES).toHaveLength(7)
    expect(web.server?.port).toBe(1420)
  })

  it("desktop mode stays the upstream config: no shims, no dist-web, no proxy", async () => {
    const desktop = await resolveConfig("production")
    expect(desktop.resolve!.alias).toEqual({ "@": path.join(ROOT, "src") })
    expect(desktop.build).toBeUndefined()
    expect(desktop.server?.proxy).toBeUndefined()
    expect(desktop.define).toEqual({ __APP_VERSION__: expect.any(String) })
    expect((desktop.plugins as unknown[]).length).toBe(2)
  })

  it("webModeConfig does not mutate the desktop config object", () => {
    const base: UserConfig = { resolve: { alias: { "@": "/x/src" } }, define: { A: 1 }, server: { port: 1 }, plugins: [] }
    const snapshot = JSON.stringify(base)
    webModeConfig(base, ROOT)
    expect(JSON.stringify(base)).toBe(snapshot)
  })
})

describe("vite web mode: plugin", () => {
  const plugin = wikiEndWebPlugin() as Plugin & {
    resolveId: (id: string) => unknown
    transformIndexHtml: { handler: (html: string) => string } | ((html: string) => string)
  }

  it("writes a _headers file that protects the app page", () => {
    const emitted: Array<{ type: string; fileName: string; source: string }> = []
    const gen = (plugin as unknown as { generateBundle: (this: { emitFile: (f: unknown) => void }) => void }).generateBundle
    gen.call({ emitFile: (f: unknown) => emitted.push(f as { type: string; fileName: string; source: string }) })
    expect(emitted).toHaveLength(1)
    expect(emitted[0].fileName).toBe("_headers")
    const text = emitted[0].source
    expect(text.split("\n")[0]).toBe("/*")
    const csp = /Content-Security-Policy: (.*)/.exec(text)![1]
    for (const part of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "script-src 'self'", "form-action 'self'"]) expect(csp).toContain(part)
    expect(csp).not.toMatch(/script-src[^;]*unsafe-(inline|eval)/)
    expect(text).toContain("X-Content-Type-Options: nosniff")
    expect(text).toContain("Referrer-Policy: same-origin")
  })

  it("fails the build loudly for an un-shimmed @tauri-apps import", () => {
    expect(() => plugin.resolveId("@tauri-apps/plugin-fs")).toThrow(/@tauri-apps\/plugin-fs/)
    expect(plugin.resolveId("react")).toBeNull()
  })

  it("swaps the desktop entry for the web boot entry without touching index.html on disk", () => {
    const html = readFileSync(path.join(ROOT, "index.html"), "utf-8")
    const t = plugin.transformIndexHtml
    // Must run before Vite collects entry scripts, or the build silently keeps /src/main.tsx.
    expect(typeof t === "function" ? undefined : (t as { order?: string }).order).toBe("pre")
    const out = typeof t === "function" ? t(html) : t.handler(html)
    expect(out).toContain('src="/web/shim/entry.ts"')
    expect(out).not.toContain("/src/main.tsx")
  })
})
