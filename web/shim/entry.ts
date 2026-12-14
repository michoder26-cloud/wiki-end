/**
 * Web-only entry (wired in by web/shim/vite-web.ts, desktop index.html is
 * untouched on disk). Prepares the first project, then starts the unchanged
 * upstream app from src/main.tsx.
 */
import { boot } from "./boot"
import { installLocalPortGuard } from "./local-ports"

installLocalPortGuard(globalThis)

async function start(): Promise<void> {
  let result: Awaited<ReturnType<typeof boot>> = "ready"
  try {
    result = await boot()
  } catch (err) {
    console.warn("[wiki-end] boot failed, starting anyway:", err)
  }
  if (result === "redirect") return
  await import("../../src/main")
  // Pages written over MCP show up in this tab (see remote-changes-app.ts).
  const { startRemoteChanges } = await import("./remote-changes-app")
  startRemoteChanges()
}

void start()
