// Shared setup for the agent-*.worker.test.ts files: a fresh Durable Object per
// test, the real invoke path, and a seeded project.
import { env } from "cloudflare:workers"
import { expect } from "vitest"

export type Stub = DurableObjectStub<import("../src/store").WikiStore>
export const fresh = (): Stub => env.WIKI.getByName(`agent-${crypto.randomUUID()}`) as unknown as Stub

export async function call<T = unknown>(s: Stub, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await s.invoke(cmd, args)) as { ok: true; result: T } | { ok: false; error: string }
  if (!r.ok) throw new Error(`${cmd} failed: ${r.error}`)
  return r.result
}

export async function fails(s: Stub, cmd: string, args: Record<string, unknown>): Promise<string> {
  const r = (await s.invoke(cmd, args)) as { ok: boolean; error?: string; result?: unknown }
  expect(r.ok, `expected ${cmd} to fail, got ${JSON.stringify(r.result)}`).toBe(false)
  return r.error as string
}

export const P = "/projects/p"

/** A project folder with .llm-wiki and wiki/, optionally with file history on. */
export async function project(s: Stub, opts: { history?: boolean } = {}): Promise<void> {
  await call(s, "create_directory", { path: `${P}/.llm-wiki` })
  await call(s, "create_directory", { path: `${P}/wiki` })
  if (opts.history) {
    await call(s, "set_file_history_settings", { projectPath: P, settings: { enabled: true, maxVersionsPerFile: 10 } })
  }
}

export async function put(s: Stub, rel: string, contents: string): Promise<void> {
  await call(s, "write_file", { path: `${P}/${rel}`, contents })
}

export async function putBytes(s: Stub, rel: string, bytes: Uint8Array): Promise<void> {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  await call(s, "write_file_base64", { path: `${P}/${rel}`, base64: btoa(bin) })
}

export const tool = <T = unknown>(s: Stub, name: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  call<T>(s, "agent_tool", { projectPath: P, tool: name, input, ...extra })

export const toolFails = (s: Stub, name: string, input: unknown, extra: Record<string, unknown> = {}) =>
  fails(s, "agent_tool", { projectPath: P, tool: name, input, ...extra })
