import { DatabaseSync } from 'node:sqlite'

export type SqlValue = null | number | bigint | string | Uint8Array
export type SqlRow = Record<string, SqlValue>

export interface SqlStatement {
  run(...args: SqlValue[]): { changes: number | bigint; lastInsertRowid: number | bigint }
  get(...args: SqlValue[]): SqlRow | undefined
  setReadBigInts(enabled: boolean): void
  iterate(...args: SqlValue[]): Iterable<SqlRow>
  all(...args: SqlValue[]): SqlRow[]
}

export interface SqliteDriver {
  exec(sql: string): void
  prepare(sql: string): SqlStatement
  readonly isTransaction: boolean
  close(): void
}

// SQLite WAL §11. A higher minor than a backport alone does not guarantee the fix.
export function hasWalResetFix(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  return major > 3 || (major === 3 && (
    minor > 51 || (minor === 51 && patch >= 3) ||
    (minor === 50 && patch >= 7) || (minor === 44 && patch >= 6)
  ))
}

// Owned by one serialized storage queue. Never share a file between app processes.
export function openSqlite(filename: string): SqliteDriver {
  const db = new DatabaseSync(filename, {
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
  })
  try {
    const version = db.prepare('SELECT sqlite_version() AS version').get()?.version
    if (process.versions.electron && !hasWalResetFix(String(version))) {
      throw new Error('Electron SQLite lacks the WAL reset fix')
    }
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
    for (const [key, expected] of Object.entries({
      foreign_keys: 1, journal_mode: filename === ':memory:' ? 'memory' : 'wal',
      synchronous: 2, busy_timeout: 5000,
    })) {
      if (Object.values(db.prepare(`PRAGMA ${key}`).get() ?? {})[0] !== expected) {
        throw new Error(`SQLite refused PRAGMA ${key}`)
      }
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
