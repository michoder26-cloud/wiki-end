/**
 * Browser stand-in for `@tauri-apps/plugin-store`, backed by localStorage.
 *
 * Each store is one JSON object under the key `wiki-end:<name>`. Values go
 * through a JSON round trip, the same as the plugin's disk file. LLM API
 * keys live in this store, so it deliberately never leaves the browser.
 *
 * Saving: with autoSave on (the default, and what upstream uses) every
 * change is written at once instead of after a 100 ms debounce. With
 * `autoSave: false` changes are written only by `save()`.
 */
import { errorToString } from "./http-client"
import type { UnlistenFn } from "./event"

export type StoreOptions = {
  defaults?: Record<string, unknown>
  autoSave?: boolean | number
  serializeFnName?: string
  deserializeFnName?: string
  createNew?: boolean
  overrideDefaults?: boolean
}

export type ReloadOptions = { ignoreDefaults?: boolean }

type KeyListener = (value: unknown) => void
type ChangeListener = (key: string, value: unknown) => void

const PREFIX = "wiki-end:"
const instances = new Map<string, Store>()
/** Used when localStorage is missing or blocked (e.g. some private modes). */
const memoryFallback = new Map<string, string>()

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function storage(): StorageLike {
  try {
    const ls = (globalThis as { localStorage?: StorageLike }).localStorage
    if (ls && typeof ls.getItem === "function") return ls
  } catch {
    // Accessing localStorage can throw (blocked third-party storage).
  }
  return {
    getItem: (k) => memoryFallback.get(k) ?? null,
    setItem: (k, v) => void memoryFallback.set(k, v),
  }
}

function clone<T>(value: T): T {
  if (value === undefined) return value
  return JSON.parse(JSON.stringify(value)) as T
}

function readPersisted(name: string): Record<string, unknown> | null {
  const raw = storage().getItem(PREFIX + name)
  if (raw == null) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // fall through
  }
  console.warn(`[wiki-end] ignoring unreadable saved settings in '${PREFIX + name}'`)
  return null
}

export class Store {
  readonly path: string
  private state: Record<string, unknown> = {}
  private defaults: Record<string, unknown>
  private autoSave: boolean
  private keyListeners = new Map<string, Set<KeyListener>>()
  private changeListeners = new Set<ChangeListener>()

  /** @internal use `load()` / `Store.load()` */
  constructor(path: string, options: StoreOptions = {}) {
    this.path = path
    this.defaults = clone(options.defaults ?? {})
    this.autoSave = options.autoSave !== false
    if (options.createNew) {
      this.state = clone(this.defaults)
      if (this.autoSave) this.write()
    } else {
      this.fill(options.overrideDefaults === true)
    }
  }

  static async load(path: string, options?: StoreOptions): Promise<Store> {
    return load(path, options)
  }

  static async get(path: string): Promise<Store | null> {
    return getStore(path)
  }

  private fill(ignoreDefaults: boolean): void {
    const persisted = readPersisted(this.path)
    this.state = ignoreDefaults && persisted ? { ...persisted } : { ...clone(this.defaults), ...(persisted ?? {}) }
  }

  private write(): void {
    try {
      storage().setItem(PREFIX + this.path, JSON.stringify(this.state))
    } catch (err) {
      throw `Failed to save settings '${this.path}': ${errorToString(err)}`
    }
  }

  private changed(key: string, value: unknown): void {
    if (this.autoSave) this.write()
    for (const cb of this.keyListeners.get(key) ?? []) cb(clone(value))
    for (const cb of this.changeListeners) cb(key, clone(value))
  }

  async set(key: string, value: unknown): Promise<void> {
    // undefined is not JSON; the plugin stores it as null.
    const stored = value === undefined ? null : clone(value)
    this.state[key] = stored
    this.changed(key, stored)
  }

  async get<T>(key: string): Promise<T | undefined> {
    if (!Object.prototype.hasOwnProperty.call(this.state, key)) return undefined
    return clone(this.state[key]) as T
  }

  async has(key: string): Promise<boolean> {
    return Object.prototype.hasOwnProperty.call(this.state, key)
  }

  async delete(key: string): Promise<boolean> {
    if (!Object.prototype.hasOwnProperty.call(this.state, key)) return false
    delete this.state[key]
    this.changed(key, undefined)
    return true
  }

  async clear(): Promise<void> {
    const keys = Object.keys(this.state)
    this.state = {}
    if (this.autoSave) this.write()
    for (const key of keys) {
      for (const cb of this.keyListeners.get(key) ?? []) cb(undefined)
      for (const cb of this.changeListeners) cb(key, undefined)
    }
  }

  async reset(): Promise<void> {
    this.state = clone(this.defaults)
    if (this.autoSave) this.write()
  }

  async keys(): Promise<string[]> {
    return Object.keys(this.state)
  }

  async values<T>(): Promise<T[]> {
    return Object.values(clone(this.state)) as T[]
  }

  async entries<T>(): Promise<Array<[key: string, value: T]>> {
    return Object.entries(clone(this.state)) as Array<[string, T]>
  }

  async length(): Promise<number> {
    return Object.keys(this.state).length
  }

  async reload(options?: ReloadOptions): Promise<void> {
    this.fill(options?.ignoreDefaults === true)
  }

  async save(): Promise<void> {
    this.write()
  }

  async onKeyChange<T>(key: string, cb: (value: T | undefined) => void): Promise<UnlistenFn> {
    let set = this.keyListeners.get(key)
    if (!set) {
      set = new Set()
      this.keyListeners.set(key, set)
    }
    const listener = cb as KeyListener
    set.add(listener)
    return () => void this.keyListeners.get(key)?.delete(listener)
  }

  async onChange<T>(cb: (key: string, value: T | undefined) => void): Promise<UnlistenFn> {
    const listener = cb as ChangeListener
    this.changeListeners.add(listener)
    return () => void this.changeListeners.delete(listener)
  }

  async close(): Promise<void> {
    if (instances.get(this.path) === this) instances.delete(this.path)
  }
}

/** Load (or reuse) the store called `path`. */
export async function load(path: string, options?: StoreOptions): Promise<Store> {
  const existing = instances.get(path)
  if (existing && !options?.createNew) return existing
  const store = new Store(path, options)
  instances.set(path, store)
  return store
}

/** An already loaded store, or null. */
export async function getStore(path: string): Promise<Store | null> {
  return instances.get(path) ?? null
}

/** A store that loads itself on first use. */
export class LazyStore {
  private storePromise: Promise<Store> | null = null

  constructor(
    private readonly path: string,
    private readonly options?: StoreOptions,
  ) {}

  private get store(): Promise<Store> {
    if (!this.storePromise) this.storePromise = load(this.path, this.options)
    return this.storePromise
  }

  async init(): Promise<void> {
    await this.store
  }
  async set(key: string, value: unknown): Promise<void> {
    return (await this.store).set(key, value)
  }
  async get<T>(key: string): Promise<T | undefined> {
    return (await this.store).get<T>(key)
  }
  async has(key: string): Promise<boolean> {
    return (await this.store).has(key)
  }
  async delete(key: string): Promise<boolean> {
    return (await this.store).delete(key)
  }
  async clear(): Promise<void> {
    return (await this.store).clear()
  }
  async reset(): Promise<void> {
    return (await this.store).reset()
  }
  async keys(): Promise<string[]> {
    return (await this.store).keys()
  }
  async values<T>(): Promise<T[]> {
    return (await this.store).values<T>()
  }
  async entries<T>(): Promise<Array<[key: string, value: T]>> {
    return (await this.store).entries<T>()
  }
  async length(): Promise<number> {
    return (await this.store).length()
  }
  async reload(options?: ReloadOptions): Promise<void> {
    return (await this.store).reload(options)
  }
  async save(): Promise<void> {
    return (await this.store).save()
  }
  async onKeyChange<T>(key: string, cb: (value: T | undefined) => void): Promise<UnlistenFn> {
    return (await this.store).onKeyChange(key, cb)
  }
  async onChange<T>(cb: (key: string, value: T | undefined) => void): Promise<UnlistenFn> {
    return (await this.store).onChange(cb)
  }
  async close(): Promise<void> {
    if (this.storePromise) await (await this.storePromise).close()
  }
}

export function __resetStoreShimForTests(): void {
  instances.clear()
  memoryFallback.clear()
}
