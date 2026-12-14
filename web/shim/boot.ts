/**
 * Runs once before React renders (see entry.ts).
 *
 * On the very first visit there is no `lastProject`, so App.tsx would show
 * the welcome screen. Instead we make sure `/projects/wiki` exists and point
 * `lastProject` at it, so App.tsx's normal start-up opens it.
 *
 * A marker in a separate store makes this a first-visit-only step: if the
 * owner later removes the project from the recent list, it does not come back.
 */
import { invoke as shimInvoke } from "./core"
import { NOT_SIGNED_IN, WIKI_END_HEADER, errorToString, readJson, redirectToLogin } from "./http-client"
import { load } from "./store"

export const DEFAULT_PROJECT = { id: "", name: "wiki", path: "/projects/wiki" } as const

/** Same store name and key upstream uses (src/lib/project-store.ts). */
const APP_STORE = "app-state.json"
const LAST_PROJECT_KEY = "lastProject"
const BOOT_STORE = "wiki-end.json"
const FIRST_BOOT_KEY = "firstBootDone"

export type BootResult = "ready" | "redirect"

export interface BootDeps {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
  fetch?: typeof globalThis.fetch
}

async function signedOut(doFetch: typeof globalThis.fetch): Promise<boolean> {
  try {
    const res = await doFetch("/api/session", {
      credentials: "same-origin",
      headers: { [WIKI_END_HEADER]: "1" },
    })
    if (res.status === 401) return true
    const body = (await readJson(res)) as { authenticated?: unknown } | undefined
    return body?.authenticated === false
  } catch (err) {
    console.warn("[wiki-end] could not check the session:", errorToString(err))
    return false
  }
}

export async function boot(deps: BootDeps = {}): Promise<BootResult> {
  const invoke = deps.invoke ?? shimInvoke
  const doFetch = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))

  if (await signedOut(doFetch)) {
    redirectToLogin()
    return "redirect"
  }

  const bootStore = await load(BOOT_STORE, { autoSave: true, defaults: {} })
  if (await bootStore.get(FIRST_BOOT_KEY)) return "ready"

  const appStore = await load(APP_STORE, { autoSave: true, defaults: {} })
  if (await appStore.get(LAST_PROJECT_KEY)) {
    await bootStore.set(FIRST_BOOT_KEY, true)
    return "ready"
  }

  try {
    const exists = await invoke<boolean>("file_exists", { path: DEFAULT_PROJECT.path })
    if (!exists) {
      await invoke("create_project", { name: DEFAULT_PROJECT.name, path: "/projects" })
    }
    await appStore.set(LAST_PROJECT_KEY, { ...DEFAULT_PROJECT })
    await bootStore.set(FIRST_BOOT_KEY, true)
  } catch (err) {
    if (err === NOT_SIGNED_IN) return "redirect"
    // Start the app anyway; it shows the welcome screen and we retry next visit.
    console.warn("[wiki-end] could not prepare the default project:", errorToString(err))
  }
  return "ready"
}
