/**
 * Browser stand-in for `@tauri-apps/api/event`: a local in-memory event bus.
 * Phase 1 has no server-pushed events, so listeners only hear `emit` calls
 * made in this tab.
 */

export type EventName = string

export interface Event<T> {
  event: EventName
  id: number
  payload: T
}

export type EventCallback<T> = (event: Event<T>) => void
export type UnlistenFn = () => void

export interface Options {
  target?: unknown
}

const listeners = new Map<EventName, Map<number, EventCallback<unknown>>>()
let nextId = 1

function add<T>(event: EventName, handler: EventCallback<T>, onceOnly: boolean): UnlistenFn {
  const id = nextId++
  let byId = listeners.get(event)
  if (!byId) {
    byId = new Map()
    listeners.set(event, byId)
  }
  const unlisten: UnlistenFn = () => {
    const current = listeners.get(event)
    if (!current) return
    current.delete(id)
    if (current.size === 0) listeners.delete(event)
  }
  byId.set(id, (e) => {
    if (onceOnly) unlisten()
    handler(e as Event<T>)
  })
  return unlisten
}

export async function listen<T>(event: EventName, handler: EventCallback<T>, _options?: Options): Promise<UnlistenFn> {
  return add(event, handler, false)
}

export async function once<T>(event: EventName, handler: EventCallback<T>, _options?: Options): Promise<UnlistenFn> {
  return add(event, handler, true)
}

export async function emit<T>(event: EventName, payload?: T): Promise<void> {
  const byId = listeners.get(event)
  if (!byId) return
  // Snapshot so listeners may unlisten (or add others) while we dispatch.
  for (const [id, cb] of [...byId.entries()]) {
    try {
      cb({ event, id, payload })
    } catch (err) {
      console.error(`[wiki-end] listener for '${event}' threw:`, err)
    }
  }
}

export async function emitTo<T>(_target: unknown, event: EventName, payload?: T): Promise<void> {
  return emit(event, payload)
}

export function __resetEventShimForTests(): void {
  listeners.clear()
  nextId = 1
}
