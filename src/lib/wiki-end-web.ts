// wiki-end (the self-hosted web build of llm_wiki) only.
//
// `__WIKI_END_WEB__` is defined as `true` by web/shim/vite-web.ts when Vite
// runs with `--mode web`. The desktop build and the tests never define it,
// so there IS_WIKI_END_WEB is false and every branch guarded by it is dead
// code. Kept in one file so the web-only changes to upstream are easy to find.
declare const __WIKI_END_WEB__: boolean | undefined

export const IS_WIKI_END_WEB: boolean = typeof __WIKI_END_WEB__ !== "undefined" && __WIKI_END_WEB__ === true

/**
 * Signs the owner out (the Worker clears the session cookie) and opens the
 * sign-in page. Returns false, and stays put, if the server did not confirm:
 * the session would still be valid and /login would send the owner back in.
 */
export async function signOut(): Promise<boolean> {
  let res: Response
  try {
    res = await fetch("/logout", { method: "POST", credentials: "same-origin", redirect: "manual" })
  } catch {
    return false
  }
  // The Worker answers 303 to /login; with redirect "manual" a browser shows that as an opaque redirect (status 0).
  const ok = res.type === "opaqueredirect" || res.status === 0 || (res.status >= 200 && res.status < 400)
  if (!ok) return false
  location.assign("/login")
  return true
}

/**
 * Extra words for a failed AI request. The desktop app sends requests from
 * Rust and is never blocked; a browser is blocked when the provider does not
 * allow calls from web pages (CORS), which looks exactly like a network error.
 */
export function networkErrorHint(isWeb: boolean = IS_WIKI_END_WEB): string {
  if (!isWeb) return ""
  return " In the web version this can also mean the AI service does not accept calls from a browser (CORS); try another provider, such as OpenAI, Anthropic, Google Gemini or OpenRouter."
}

/**
 * Settings categories that only control the desktop machine (start at login,
 * window close, proxy, scheduled import from a local folder). On the web they
 * would save values that nothing uses.
 */
const WEB_HIDDEN_SETTINGS = new Set(["general", "network", "scheduled-import"])

export function visibleSettingsCategories<T extends { id: string }>(categories: T[], isWeb = IS_WIKI_END_WEB): T[] {
  return isWeb ? categories.filter((c) => !WEB_HIDDEN_SETTINGS.has(c.id)) : categories
}

/**
 * The remote MCP address of this wiki-end site, and how each AI app adds it.
 * The commands add it for the whole computer (Claude Code and Gemini CLI
 * --scope user, Codex ~/.codex/config.toml), so every folder and session shares
 * the same wiki; a new computer needs only these lines. genericConfig is the
 * mcpServers entry that Cursor and most other MCP apps read from their mcp.json.
 */
export function remoteMcpInfo(origin: string): {
  url: string
  claudeCodeCommand: string
  codexCommand: string
  codexLoginCommand: string
  geminiCommand: string
  genericConfig: string
} {
  const url = `${origin.replace(/\/+$/, "")}/mcp`
  return {
    url,
    claudeCodeCommand: `claude mcp add --scope user --transport http wiki-end ${url}`,
    codexCommand: `codex mcp add wiki-end --url ${url}`,
    codexLoginCommand: "codex mcp login wiki-end",
    geminiCommand: `gemini mcp add --transport http --scope user wiki-end ${url}`,
    genericConfig: `{ "mcpServers": { "wiki-end": { "url": ${JSON.stringify(url)} } } }`,
  }
}

/** Providers that start a program on the desktop machine (claude, codex) cannot run on the web. */
const LOCAL_PROGRAM_PROVIDERS = new Set(["claude-code", "codex-cli"])

export function webUsableProviders<T extends { provider: string }>(presets: T[], isWeb = IS_WIKI_END_WEB): T[] {
  return isWeb ? presets.filter((p) => !LOCAL_PROGRAM_PROVIDERS.has(p.provider)) : presets
}
