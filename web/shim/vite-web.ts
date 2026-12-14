/**
 * The `vite --mode web` (wiki-end) part of vite.config.ts.
 *
 * The desktop config is passed in untouched and only copied from, so
 * `vite build` without `--mode web` produces exactly what upstream does.
 */
import path from "path"
import type { Alias, Plugin, UserConfig } from "vite"

/** Every `@tauri-apps/*` module upstream src/ imports → its browser shim. */
export const TAURI_SHIMS: Record<string, string> = {
  "@tauri-apps/api/core": "web/shim/core.ts",
  "@tauri-apps/api/event": "web/shim/event.ts",
  "@tauri-apps/api/window": "web/shim/window.ts",
  "@tauri-apps/plugin-autostart": "web/shim/autostart.ts",
  "@tauri-apps/plugin-dialog": "web/shim/dialog.ts",
  "@tauri-apps/plugin-http": "web/shim/http.ts",
  "@tauri-apps/plugin-opener": "web/shim/opener.ts",
  "@tauri-apps/plugin-store": "web/shim/store.ts",
}

/** Paths the Worker serves; `vite --mode web` dev server forwards them to `wrangler dev`. */
export const WEB_DEV_PROXY_PREFIXES = ["/api", "/login", "/logout", "/mcp", "/authorize", "/oauth", "/.well-known"]

export const WORKER_DEV_ORIGIN = "http://127.0.0.1:8787"

const WEB_ENTRY = "/web/shim/entry.ts"

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function tauriShimAliases(root: string): Alias[] {
  return Object.entries(TAURI_SHIMS).map(([specifier, file]) => ({
    // Exact match only, so a deeper sub-path is not silently rewritten.
    find: new RegExp(`^${escapeRegExp(specifier)}$`),
    replacement: path.join(root, file),
  }))
}

/**
 * Headers for the static app (Workers Static Assets reads `_headers`). The
 * page keeps LLM keys in localStorage, so scripts may come only from this
 * site. connect-src and img-src stay open: the app calls whichever LLM
 * provider the owner picks (Ollama on localhost included) and shows images
 * from anywhere.
 */
export const APP_CSP = [
  "script-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ")

export const APP_HEADERS = [
  "/*",
  `  Content-Security-Policy: ${APP_CSP}`,
  "  X-Content-Type-Options: nosniff",
  "  X-Frame-Options: DENY",
  "  Referrer-Policy: same-origin",
  "",
].join("\n")

/** Fails the build for any `@tauri-apps/*` import that has no shim yet, swaps the entry, and writes `_headers`. */
export function wikiEndWebPlugin(): Plugin {
  return {
    name: "wiki-end-web",
    // "pre" runs right after Vite's alias step, before node_modules resolution.
    enforce: "pre",
    resolveId(id: string) {
      if (id.startsWith("@tauri-apps/")) {
        throw new Error(
          `[wiki-end] "${id}" has no browser shim. Add one in web/shim/ and list it in TAURI_SHIMS (web/shim/vite-web.ts).`,
        )
      }
      return null
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: APP_HEADERS })
    },
    // "pre" so the swap happens before Vite collects the page's entry scripts.
    transformIndexHtml: {
      order: "pre",
      handler(html: string) {
        return html.replace(/src="\/src\/main\.tsx"/, `src="${WEB_ENTRY}"`)
      },
    },
  }
}

export function webModeConfig(base: UserConfig, root: string): UserConfig {
  const baseAlias = base.resolve?.alias
  const aliasEntries: Alias[] = Array.isArray(baseAlias)
    ? [...(baseAlias as Alias[])]
    : Object.entries((baseAlias ?? {}) as Record<string, string>).map(([find, replacement]) => ({ find, replacement }))

  const proxy = Object.fromEntries(
    // changeOrigin stays false: the Worker checks Origin against Host (CSRF).
    WEB_DEV_PROXY_PREFIXES.map((prefix) => [prefix, { target: WORKER_DEV_ORIGIN, changeOrigin: false }]),
  )

  return {
    ...base,
    plugins: [...(base.plugins ?? []), wikiEndWebPlugin()],
    resolve: { ...base.resolve, alias: [...tauriShimAliases(root), ...aliasEntries] },
    define: { ...base.define, __WIKI_END_WEB__: true },
    build: { ...base.build, outDir: "dist-web", emptyOutDir: true },
    server: { ...base.server, proxy },
  }
}
