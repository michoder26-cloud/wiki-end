/**
 * Browser stand-in for `@tauri-apps/plugin-dialog`.
 *
 *  - `open({directory:true})` asks for a virtual folder path (default /projects)
 *    in a small in-app dialog.
 *  - `open()` for files opens the browser's file picker, uploads every file to
 *    `/uploads/<random id>/<name>` (PUT /api/file?path=…) and returns the virtual
 *    path(s) in Tauri's shape: string, string[] (multiple), or null on cancel.
 *  - `save()` returns a virtual path under `/uploads/<id>/`. The caller (e.g.
 *    project export) writes the file there on the server. Downloading that file
 *    to the computer is phase 2.
 *  - `message` / `ask` / `confirm` use the app's own dialog (AppDialogHost).
 */
import i18next from "i18next"
import { useAppDialogStore } from "@/stores/app-dialog-store"
import { invoke } from "./core"
import {
  acceptFromFilters,
  newUploadId,
  normalizeFolderInput,
  savePathFor,
  shapeOpenResult,
  uploadFiles,
  type DialogFilter,
} from "./dialog-logic"

export type { DialogFilter }

export interface OpenDialogOptions {
  title?: string
  filters?: DialogFilter[]
  defaultPath?: string
  multiple?: boolean
  directory?: boolean
  recursive?: boolean
  canCreateDirectories?: boolean
  createDirectories?: boolean
  [key: string]: unknown
}

export interface SaveDialogOptions {
  title?: string
  filters?: DialogFilter[]
  defaultPath?: string
  canCreateDirectories?: boolean
}

export interface MessageDialogOptions {
  title?: string
  kind?: "info" | "warning" | "error"
  okLabel?: string
  buttons?: unknown
}

export interface ConfirmDialogOptions {
  title?: string
  kind?: "info" | "warning" | "error"
  okLabel?: string
  cancelLabel?: string
}

export type MessageDialogResult = "Yes" | "No" | "Ok" | "Cancel" | (string & {})

interface DialogUi {
  promptFolder(opts: { title?: string; defaultPath: string }): Promise<string | null>
  pickFiles(opts: { multiple: boolean; accept: string }): Promise<File[] | null>
}

let uiOverride: DialogUi | null = null

/** Tests replace the DOM parts; pass null to restore them. */
export function __setDialogUiForTests(ui: DialogUi | null): void {
  uiOverride = ui
}

function ui(): DialogUi {
  return uiOverride ?? domUi
}

const DEFAULT_FOLDER = "/projects"

export async function open(options: OpenDialogOptions = {}): Promise<string | string[] | null> {
  if (options.directory) {
    const preset = options.defaultPath && normalizeFolderInput(options.defaultPath)
    const defaultPath = preset && preset.ok ? preset.path : DEFAULT_FOLDER
    const folder = await ui().promptFolder({ title: options.title, defaultPath })
    if (!folder) return null
    return options.multiple ? [folder] : folder
  }

  const files = await ui().pickFiles({ multiple: options.multiple === true, accept: acceptFromFilters(options.filters) })
  if (!files || files.length === 0) return null

  const stopStatus = showUploadStatus(files.length)
  let result
  try {
    result = await uploadFiles(files)
  } finally {
    stopStatus()
  }
  if (result.failures.length > 0) {
    const lines = result.failures.map((f) => `• ${f.name}: ${f.error}`).join("\n")
    await message(lines, {
      title: result.paths.length > 0 ? "Some files could not be uploaded" : "Upload failed",
      kind: "error",
    })
  }
  return shapeOpenResult(result.paths, options.multiple)
}

export async function save(options: SaveDialogOptions = {}): Promise<string | null> {
  return savePathFor(options.defaultPath, newUploadId())
}

function titleOf(options?: string | { title?: string }): string | undefined {
  return typeof options === "string" ? options : options?.title
}

function enqueue(kind: "alert" | "confirm", text: string, extra: Record<string, string | undefined>): Promise<boolean> {
  return new Promise((resolve) => {
    useAppDialogStore.getState().enqueue({
      id: nextDialogId++,
      kind,
      message: text,
      resolve,
      ...extra,
    })
  })
}

// Ids far above the app's own counter so the two never collide.
let nextDialogId = 1_000_000

export async function message(text: string, options?: string | MessageDialogOptions): Promise<MessageDialogResult> {
  const opts = typeof options === "string" ? undefined : options
  await enqueue("alert", text, { title: titleOf(options), confirmLabel: opts?.okLabel })
  return "Ok"
}

export async function ask(text: string, options?: string | ConfirmDialogOptions): Promise<boolean> {
  const opts = typeof options === "string" ? undefined : options
  return enqueue("confirm", text, {
    title: titleOf(options),
    confirmLabel: opts?.okLabel ?? "Yes",
    cancelLabel: opts?.cancelLabel ?? "No",
  })
}

export async function confirm(text: string, options?: string | ConfirmDialogOptions): Promise<boolean> {
  const opts = typeof options === "string" ? undefined : options
  return enqueue("confirm", text, {
    title: titleOf(options),
    confirmLabel: opts?.okLabel,
    cancelLabel: opts?.cancelLabel,
  })
}

// ── DOM parts (browser only) ────────────────────────────────────────────────

function tr(key: string, fallback: string): string {
  try {
    const value = i18next.t(key)
    return typeof value === "string" && value && value !== key ? value : fallback
  } catch {
    return fallback
  }
}

const STYLE_ID = "wiki-end-shim-style"

/** Styles reuse the app's theme variables, so light and dark mode just work. */
const CSS = `
.we-dialog{position:fixed;inset:0;margin:auto;height:fit-content;max-height:calc(100dvh - 2rem);overflow:auto;width:min(30rem,calc(100vw - 2rem));padding:0;border:1px solid var(--border);border-radius:calc(var(--radius) * 1.4);
  background:var(--popover);color:var(--popover-foreground);font-family:var(--font-sans,system-ui,sans-serif);
  box-shadow:0 1px 2px rgb(0 0 0 / .06),0 18px 48px -12px rgb(0 0 0 / .28)}
.we-dialog::backdrop{background:rgb(0 0 0 / .45);backdrop-filter:blur(2px)}
.we-dialog[open]{animation:we-in .14s ease-out}
@keyframes we-in{from{opacity:0;transform:translateY(4px) scale(.99)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.we-dialog[open]{animation:none}}
.we-form{display:flex;flex-direction:column;gap:.875rem;padding:1.25rem 1.25rem 1rem}
.we-title{margin:0;font-size:1rem;font-weight:600;line-height:1.3}
.we-hint{margin:.25rem 0 0;font-size:.8125rem;line-height:1.5;color:var(--muted-foreground)}
.we-label{display:block;margin-bottom:.375rem;font-size:.8125rem;font-weight:500}
.we-input{box-sizing:border-box;width:100%;height:2.25rem;padding:0 .75rem;border:1px solid var(--input);border-radius:calc(var(--radius) * .8);
  background:transparent;color:inherit;font:inherit;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.875rem}
.we-input:focus-visible{outline:none;border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in oklab,var(--ring) 45%,transparent)}
.we-input[aria-invalid=true]{border-color:var(--destructive)}
.we-error{margin:.375rem 0 0;font-size:.8125rem;color:var(--destructive)}
.we-error:empty{display:none}
.we-chips{display:flex;flex-wrap:wrap;gap:.375rem;margin-top:.5rem}
.we-chips:empty{display:none}
.we-chip{border:1px solid var(--border);border-radius:999px;padding:.125rem .625rem;background:var(--muted);color:var(--foreground);
  font:inherit;font-size:.75rem;cursor:pointer}
.we-chip:hover{background:var(--accent)}
.we-chip:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
.we-actions{display:flex;justify-content:flex-end;gap:.5rem;margin-top:.25rem}
.we-btn{height:2.25rem;padding:0 1rem;border-radius:calc(var(--radius) * .8);font:inherit;font-size:.875rem;font-weight:500;cursor:pointer;
  border:1px solid var(--border);background:var(--background);color:var(--foreground)}
.we-btn:hover{background:var(--accent)}
.we-btn:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.we-btn-primary{border-color:transparent;background:var(--primary);color:var(--primary-foreground)}
.we-btn-primary:hover{background:color-mix(in oklab,var(--primary) 88%,transparent)}
.we-status{position:fixed;right:1rem;bottom:1rem;z-index:2147483000;display:flex;align-items:center;gap:.5rem;padding:.5rem .875rem;
  border:1px solid var(--border);border-radius:999px;background:var(--popover);color:var(--popover-foreground);
  font-family:var(--font-sans,system-ui,sans-serif);font-size:.8125rem;box-shadow:0 8px 24px -8px rgb(0 0 0 / .25)}
.we-spinner{width:.875rem;height:.875rem;border-radius:50%;border:2px solid var(--muted-foreground);border-top-color:transparent;animation:we-spin .8s linear infinite}
@keyframes we-spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.we-spinner{animation:none}}
`

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  Object.assign(node, props)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}

/**
 * Where to mount our elements. If one of the app's own (Base UI) dialogs is
 * open, mount inside it: Base UI closes itself on any press outside its popup,
 * and a <dialog> shown with showModal() still renders on top wherever it sits.
 */
function modalHost(): HTMLElement {
  const popups = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')).filter(
    (node) => !node.classList.contains("we-dialog") && node.getClientRects().length > 0,
  )
  return popups[popups.length - 1] ?? document.body
}

let promptCounter = 0

async function existingFolders(): Promise<string[]> {
  try {
    const nodes = await invoke<Array<{ path: string; is_dir: boolean }>>("list_directory", {
      path: "/projects",
      includeHidden: false,
      maxDepth: 1,
    })
    return (nodes ?? []).filter((n) => n.is_dir).map((n) => n.path).slice(0, 8)
  } catch {
    return []
  }
}

function promptFolderDom(opts: { title?: string; defaultPath: string }): Promise<string | null> {
  ensureStyles()
  const n = ++promptCounter
  const ids = { title: `we-t-${n}`, hint: `we-h-${n}`, input: `we-i-${n}`, error: `we-e-${n}` }

  const dialog = el("dialog", { className: "we-dialog" }, { "aria-labelledby": ids.title, "aria-describedby": ids.hint })
  const form = el("form", { className: "we-form", method: "dialog", noValidate: true })

  const header = el("div")
  header.append(
    el("h2", { className: "we-title", id: ids.title, textContent: opts.title || "Choose a folder" }),
    el("p", {
      className: "we-hint",
      id: ids.hint,
      textContent: "Your wiki is stored online, so folders are paths like /projects or /projects/wiki.",
    }),
  )

  const field = el("div")
  const input = el(
    "input",
    { className: "we-input", id: ids.input, type: "text", value: opts.defaultPath, spellcheck: false, autocomplete: "off" },
    { "aria-describedby": `${ids.hint} ${ids.error}`, autocapitalize: "off" },
  )
  const error = el("p", { className: "we-error", id: ids.error }, { "aria-live": "polite" })
  const chips = el("div", { className: "we-chips" }, { role: "group", "aria-label": "Existing folders" })
  field.append(el("label", { className: "we-label", htmlFor: ids.input, textContent: "Folder path" }), input, error, chips)

  const cancel = el("button", { className: "we-btn", type: "button", textContent: tr("common.cancel", "Cancel") })
  const choose = el("button", { className: "we-btn we-btn-primary", type: "submit", textContent: "Choose" })
  const actions = el("div", { className: "we-actions" })
  actions.append(cancel, choose)

  form.append(header, field, actions)
  dialog.append(form)
  modalHost().appendChild(dialog)

  void existingFolders().then((folders) => {
    for (const folder of folders) {
      const chip = el("button", { className: "we-chip", type: "button", textContent: folder })
      chip.addEventListener("click", () => {
        input.value = folder
        input.removeAttribute("aria-invalid")
        error.textContent = ""
        input.focus()
      })
      chips.appendChild(chip)
    }
  })

  return new Promise((resolve) => {
    let settled = false
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      if (dialog.open) dialog.close()
      dialog.remove()
      resolve(value)
    }

    form.addEventListener("submit", (event) => {
      event.preventDefault()
      const checked = normalizeFolderInput(input.value)
      if (!checked.ok) {
        error.textContent = checked.error
        input.setAttribute("aria-invalid", "true")
        input.focus()
        return
      }
      finish(checked.path)
    })
    input.addEventListener("input", () => {
      if (input.getAttribute("aria-invalid")) {
        input.removeAttribute("aria-invalid")
        error.textContent = ""
      }
    })
    cancel.addEventListener("click", () => finish(null))
    // Escape closes only this prompt, never the app dialog around it.
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        finish(null)
      }
    })
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault()
      finish(null)
    })
    dialog.addEventListener("close", () => finish(null))

    dialog.showModal()
    input.focus()
    input.select()
  })
}

function pickFilesDom(opts: { multiple: boolean; accept: string }): Promise<File[] | null> {
  return new Promise((resolve) => {
    const input = el("input", { type: "file", multiple: opts.multiple }, { "aria-hidden": "true", tabindex: "-1" })
    if (opts.accept) input.accept = opts.accept
    input.style.cssText = "position:fixed;left:-9999px;width:1px;height:1px;opacity:0"
    modalHost().appendChild(input)

    let settled = false
    const finish = (files: File[] | null) => {
      if (settled) return
      settled = true
      window.removeEventListener("focus", onFocus)
      input.remove()
      resolve(files && files.length > 0 ? files : null)
    }
    // Older browsers have no "cancel" event: when the window gets focus back
    // and no file arrived shortly after, treat it as cancelled.
    const onFocus = () => {
      window.setTimeout(() => {
        if (!input.files || input.files.length === 0) finish(null)
      }, 1500)
    }

    input.addEventListener("change", () => finish(input.files ? Array.from(input.files) : null))
    input.addEventListener("cancel", () => finish(null))
    window.addEventListener("focus", onFocus)
    input.click()
  })
}

function showUploadStatus(count: number): () => void {
  if (typeof document === "undefined") return () => {}
  ensureStyles()
  const status = el("div", { className: "we-status" }, { role: "status", "aria-live": "polite" })
  status.append(
    el("span", { className: "we-spinner" }, { "aria-hidden": "true" }),
    el("span", { textContent: count === 1 ? "Uploading 1 file…" : `Uploading ${count} files…` }),
  )
  document.body.appendChild(status)
  return () => status.remove()
}

const domUi: DialogUi = {
  promptFolder: promptFolderDom,
  pickFiles: pickFilesDom,
}
