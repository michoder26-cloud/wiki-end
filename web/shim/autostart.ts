/** Browser stand-in for `@tauri-apps/plugin-autostart`: a web page cannot start with the OS. */

export async function enable(): Promise<void> {}

export async function disable(): Promise<void> {}

export async function isEnabled(): Promise<boolean> {
  return false
}
