/**
 * Browser stand-in for `@tauri-apps/api/window`.
 *
 * Upstream only calls it behind a `"__TAURI_INTERNALS__" in window` check
 * (src/lib/theme.ts), which is false in the browser, so these are safety
 * no-ops. This shim never defines `__TAURI_INTERNALS__`.
 */
import type { UnlistenFn } from "./event"

export type Theme = "light" | "dark"

const noop = async (..._args: unknown[]): Promise<void> => {}
const noopUnlisten = async (..._args: unknown[]): Promise<UnlistenFn> => () => {}

const currentWindow = {
  label: "main",
  setTheme: noop as (theme?: Theme | null) => Promise<void>,
  setBackgroundColor: noop as (color: string) => Promise<void>,
  theme: async (): Promise<Theme | null> => null,
  setTitle: noop as (title: string) => Promise<void>,
  show: noop,
  hide: noop,
  setFocus: noop,
  minimize: noop,
  maximize: noop,
  unmaximize: noop,
  toggleMaximize: noop,
  isMaximized: async (): Promise<boolean> => false,
  isFullscreen: async (): Promise<boolean> => false,
  setFullscreen: noop as (fullscreen: boolean) => Promise<void>,
  startDragging: noop,
  close: noop,
  destroy: noop,
  listen: noopUnlisten,
  once: noopUnlisten,
  onThemeChanged: noopUnlisten,
  onCloseRequested: noopUnlisten,
  onResized: noopUnlisten,
  onFocusChanged: noopUnlisten,
}

export type WebWindow = typeof currentWindow

export function getCurrentWindow(): WebWindow {
  return currentWindow
}
