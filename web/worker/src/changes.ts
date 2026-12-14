// Journal of changes made outside the browser app (over MCP), so an open tab
// can show them. The desktop app gets this from its file watcher; the web
// build has no watcher, so the server remembers what it changed instead.

export type ChangeKind = "created" | "modified" | "deleted"
export interface ExternalChange {
  path: string
  kind: ChangeKind
  at: number
}

/** Only the newest changes are kept; a tab that was away longer is told there is a gap and refreshes everything. */
const KEEP = 500
type Row = Record<string, SqlStorageValue>

export class ChangeLog {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS external_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      rel TEXT NOT NULL,
      kind TEXT NOT NULL,
      at INTEGER NOT NULL
    )`)
    sql.exec("CREATE INDEX IF NOT EXISTS external_changes_project ON external_changes(project, seq)")
  }

  record(project: string, rel: string, kind: ChangeKind, now: number): void {
    this.sql.exec("INSERT INTO external_changes (project, rel, kind, at) VALUES (?, ?, ?, ?)", project, rel, kind, now)
    this.sql.exec("DELETE FROM external_changes WHERE seq <= (SELECT MAX(seq) FROM external_changes) - ?", KEEP)
  }

  /**
   * since = null: just the current cursor. `gap` is true when entries after
   * `since` were already trimmed, so the caller must refresh everything.
   */
  since(project: string, since: number | null): { seq: number; gap: boolean; changes: ExternalChange[] } {
    const r = this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS hi, COALESCE(MIN(seq), 0) AS lo FROM external_changes").one() as Row
    const seq = Number(r.hi)
    if (since === null) return { seq, gap: false, changes: [] }
    const gap = seq > 0 && since < Number(r.lo) - 1
    const rows = this.sql
      .exec("SELECT rel, kind, at FROM external_changes WHERE project = ? AND seq > ? AND seq <= ? ORDER BY seq", project, since, seq)
      .toArray() as Row[]
    return { seq, gap, changes: rows.map((row) => ({ path: row.rel as string, kind: row.kind as ChangeKind, at: Number(row.at) })) }
  }
}
