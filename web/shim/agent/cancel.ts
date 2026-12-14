/**
 * Port of src-tauri/src/agent/cancel.rs: one AbortController per run, keyed
 * `project::session::run` with "/" and "\" replaced by "_". Cancelling
 * without a runId cancels a run of that session.
 */

export const AGENT_TURN_CANCELLED = "Agent turn cancelled"

function normalizeKey(value: string): string {
  return value.replace(/[\\/]/g, "_")
}

function cancelKey(projectId: string, sessionId: string, runId: string): string {
  return `${normalizeKey(projectId)}::${normalizeKey(sessionId)}::${normalizeKey(runId)}`
}

export class AgentCancellationRegistry {
  private readonly tokens = new Map<string, AbortController>()

  start(projectId: string, sessionId: string, runId: string): AbortController {
    const controller = new AbortController()
    this.tokens.set(cancelKey(projectId, sessionId, runId), controller)
    return controller
  }

  cancel(projectId: string, sessionId: string, runId?: string | null): boolean {
    let controller: AbortController | undefined
    if (typeof runId === "string") {
      controller = this.tokens.get(cancelKey(projectId, sessionId, runId))
    } else {
      const prefix = `${normalizeKey(projectId)}::${normalizeKey(sessionId)}::`
      for (const [key, value] of this.tokens) {
        if (key.startsWith(prefix)) {
          controller = value
          break
        }
      }
    }
    if (!controller) return false
    controller.abort()
    return true
  }

  finish(projectId: string, sessionId: string, runId: string, controller?: AbortController): void {
    const key = cancelKey(projectId, sessionId, runId)
    // A newer run with the same key may have replaced this one; leave it alone.
    if (controller && this.tokens.get(key) !== controller) return
    this.tokens.delete(key)
  }
}

/** runtime.rs `check_cancel`. */
export function checkCancel(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw AGENT_TURN_CANCELLED
}

/**
 * runtime.rs `execute_tool_with_cancellation` / `generate_with_cancellation`:
 * the work races the cancel flag; a cancel wins with "Agent turn cancelled".
 * (Work already sent to the server is not stopped, only no longer awaited.)
 */
export function raceCancel<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  if (signal.aborted) {
    work.catch(() => {})
    return Promise.reject(AGENT_TURN_CANCELLED)
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(AGENT_TURN_CANCELLED)
    signal.addEventListener("abort", onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener("abort", onAbort)
        reject(err)
      },
    )
  })
}
