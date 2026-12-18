// Abuse bookkeeping kept inside the Durable Object: the session signing
// secret, the failed-login counter and the limits on OAuth endpoints anyone
// can call. All live in SQLite so they survive restarts and are shared by
// every Worker isolate. (DO row writes are plentiful on the free plan; KV
// writes are not, so these limits sit in front of the KV-backed OAuth store.)

export const LOGIN_WINDOW_MS = 15 * 60 * 1000
/** Failed sign-ins allowed per key (an address, or a known device) in one window. */
export const LOGIN_LIMIT_PER_KEY = 10
/** Failed sign-ins allowed from all addresses together in one window. Known devices are not counted or blocked by it. */
export const LOGIN_LIMIT_TOTAL = 100
/** Sign-in keys for known devices start with this; other keys are addresses. */
export const DEVICE_KEY_PREFIX = "d:"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Client registrations (each one is a KV write) per address per hour, and in total per day. */
export const REGISTER_LIMIT_PER_KEY = 5
export const REGISTER_LIMIT_TOTAL = 30
/** Failed token requests per address per hour before the address is refused. */
export const TOKEN_FAILURE_LIMIT_PER_KEY = 30

export type RateKind = "register" | "token-failure" | "skill-upload-failure"
/** Wrong skill-upload keys allowed per address per hour (skill-upload.ts). */
export const SKILL_UPLOAD_FAILURE_LIMIT = 10
interface RateRule {
  perKey: number
  perKeyWindowMs: number
  total?: number
  totalWindowMs?: number
}
const RULES: Record<RateKind, RateRule> = {
  register: { perKey: REGISTER_LIMIT_PER_KEY, perKeyWindowMs: HOUR_MS, total: REGISTER_LIMIT_TOTAL, totalWindowMs: DAY_MS },
  "token-failure": { perKey: TOKEN_FAILURE_LIMIT_PER_KEY, perKeyWindowMs: HOUR_MS },
  "skill-upload-failure": { perKey: SKILL_UPLOAD_FAILURE_LIMIT, perKeyWindowMs: HOUR_MS },
}

export interface Gate {
  allowed: boolean
  retryAfterSeconds: number
}

type Row = Record<string, SqlStorageValue>

export class Guard {
  constructor(private readonly sql: SqlStorage) {
    sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    sql.exec("CREATE TABLE IF NOT EXISTS login_failures (ip TEXT NOT NULL, at INTEGER NOT NULL)")
    sql.exec("CREATE INDEX IF NOT EXISTS login_failures_at ON login_failures(at)")
    sql.exec("CREATE TABLE IF NOT EXISTS rate_events (kind TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL)")
    sql.exec("CREATE INDEX IF NOT EXISTS rate_events_kind_at ON rate_events(kind, at)")
  }

  /** Random 256-bit secret, created on first use and never returned to a browser. */
  sessionSecret(): string {
    const rows = this.sql.exec("SELECT value FROM meta WHERE key = 'session_secret'").toArray() as Row[]
    if (rows.length) return rows[0].value as string
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const value = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
    this.sql.exec("INSERT INTO meta (key, value) VALUES ('session_secret', ?)", value)
    return value
  }

  private prune(now: number): void {
    this.sql.exec("DELETE FROM login_failures WHERE at <= ?", now - LOGIN_WINDOW_MS)
  }

  /**
   * Whether another password attempt may be checked right now. A known device
   * has only its own limit, so strangers filling the total limit cannot lock
   * the owner's browser out.
   */
  loginAllowed(key: string, now: number): Gate {
    this.prune(now)
    const mine = this.sql.exec("SELECT COUNT(*) AS n, MIN(at) AS first FROM login_failures WHERE ip = ?", key).one() as Row
    if (Number(mine.n) >= LOGIN_LIMIT_PER_KEY) return blocked(Number(mine.first), LOGIN_WINDOW_MS, now)
    if (key.startsWith(DEVICE_KEY_PREFIX)) return OPEN
    const all = this.sql
      .exec("SELECT COUNT(*) AS n, MIN(at) AS first FROM login_failures WHERE substr(ip, 1, 2) <> ?", DEVICE_KEY_PREFIX)
      .one() as Row
    if (Number(all.n) >= LOGIN_LIMIT_TOTAL) return blocked(Number(all.first), LOGIN_WINDOW_MS, now)
    return OPEN
  }

  loginFailed(key: string, now: number): void {
    this.sql.exec("INSERT INTO login_failures (ip, at) VALUES (?, ?)", key, now)
  }

  loginSucceeded(key: string): void {
    this.sql.exec("DELETE FROM login_failures WHERE ip = ?", key)
  }

  /** Whether `key` is under the limits for `kind` right now. */
  rateAllowed(kind: RateKind, key: string, now: number): Gate {
    const rule = RULES[kind]
    this.sql.exec("DELETE FROM rate_events WHERE kind = ? AND at <= ?", kind, now - Math.max(rule.perKeyWindowMs, rule.totalWindowMs ?? 0))
    const mine = this.sql
      .exec("SELECT COUNT(*) AS n, MIN(at) AS first FROM rate_events WHERE kind = ? AND key = ? AND at > ?", kind, key, now - rule.perKeyWindowMs)
      .one() as Row
    if (Number(mine.n) >= rule.perKey) return blocked(Number(mine.first), rule.perKeyWindowMs, now)
    if (rule.total !== undefined && rule.totalWindowMs !== undefined) {
      const all = this.sql
        .exec("SELECT COUNT(*) AS n, MIN(at) AS first FROM rate_events WHERE kind = ? AND at > ?", kind, now - rule.totalWindowMs)
        .one() as Row
      if (Number(all.n) >= rule.total) return blocked(Number(all.first), rule.totalWindowMs, now)
    }
    return OPEN
  }

  rateRecord(kind: RateKind, key: string, now: number): void {
    this.sql.exec("INSERT INTO rate_events (kind, key, at) VALUES (?, ?, ?)", kind, key, now)
  }

  /** Check and count in one step (the Durable Object runs one request at a time). */
  rateTake(kind: RateKind, key: string, now: number): Gate {
    const gate = this.rateAllowed(kind, key, now)
    if (gate.allowed) this.rateRecord(kind, key, now)
    return gate
  }
}

const OPEN: Gate = { allowed: true, retryAfterSeconds: 0 }

function blocked(firstAt: number, windowMs: number, now: number): Gate {
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((firstAt + windowMs - now) / 1000)) }
}
