import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ErrorCode, isId, type RunEvent } from '@shared/contracts'
import { check } from './errors'
import { migrate, seedEndpoints } from './migrate'
import { openSqlite, type SqliteDriver, type SqlRow, type SqlValue } from './sqlite-driver'

export const providers = {
  codex: { enabled: true, command: ['codex', 'app-server'] },
  antigravity: { enabled: true, command: ['agy', 'acp'] },
  'gemini-cli': { enabled: false },
  'claude-code': { enabled: true, command: ['claude'], displayName: 'Claude Code' },
} as const

// Private indexes and recovery metadata. The v1 migration, public projections
// and reserved P2 columns stay unchanged.
const metadata = `
  CREATE TABLE IF NOT EXISTS owner(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), local_user TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS chat_files(
    chat_id TEXT NOT NULL REFERENCES conversations(id), kind TEXT NOT NULL CHECK(kind IN ('announcement','quote')),
    doc_id TEXT NOT NULL, version INTEGER NOT NULL, sha256 TEXT NOT NULL, relative_path TEXT NOT NULL UNIQUE,
    PRIMARY KEY(chat_id,kind,doc_id,version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS copy_watermarks(
    doc_id TEXT PRIMARY KEY, version INTEGER NOT NULL, sha256 TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS endpoint_evidence(
    endpoint_id TEXT NOT NULL REFERENCES endpoints(id), config_rev INTEGER NOT NULL,
    scope_hash TEXT, billing_source TEXT NOT NULL DEFAULT 'unknown' CHECK(billing_source='unknown'),
    PRIMARY KEY(endpoint_id,config_rev)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS mirror_status(
    doc_id TEXT PRIMARY KEY, fingerprint TEXT,
    mirror_pending_repair INTEGER NOT NULL DEFAULT 1,
    issue TEXT CHECK(issue IN ('conflict','damaged','io')), archive TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS diff_details(
    patch_id TEXT NOT NULL, pos INTEGER NOT NULL, spans TEXT, digest TEXT,
    PRIMARY KEY(patch_id,pos), FOREIGN KEY(patch_id,pos) REFERENCES patch_files(patch_id,pos)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_version_times(
    doc_id TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(doc_id,version), FOREIGN KEY(doc_id,version) REFERENCES document_versions(doc_id,version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_archives(
    doc_id TEXT NOT NULL, name TEXT NOT NULL, updated_at INTEGER, installation INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(doc_id,name)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS publication_checks(
    run_id TEXT PRIMARY KEY REFERENCES runs(id), baseline TEXT NOT NULL CHECK(json_valid(baseline)),
    after_hash TEXT, external TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(external))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS avatar_hashes(
    sha256 TEXT PRIMARY KEY, asset_id TEXT UNIQUE NOT NULL REFERENCES avatar_assets(id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS message_scope(
    message_id TEXT PRIMARY KEY REFERENCES messages(id), binding_rev INTEGER,
    accepted_event INTEGER NOT NULL, completed_event INTEGER, withdrawn INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS batch_evidence(
    input_id TEXT PRIMARY KEY REFERENCES messages(id), version_id TEXT REFERENCES code_versions(id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS last_activity ON events(chat_id,event_seq DESC)
    WHERE kind IN ('reply.delta','run.finished') OR (kind='chat.changed' AND json_extract(payload,'$.reason')='accepted');
  CREATE INDEX IF NOT EXISTS unread_replies ON messages(chat_id,msg_seq) WHERE author_contact_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS input_dispatch ON dispatches(input_id);
`

export interface Changes {
  events: RunEvent[]
  chats: Set<string>
  directory: boolean
  stop: { runId: string; generation: number }[]
}

function camel(row: SqlRow) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) =>
    [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]))
}

export type PublishPoint = 'version-synced' | 'pointer-committed' | 'mirror-before-archive' | 'mirror-before-link'
  | 'mirror-before-previous' | 'mirror-after-previous'
export interface StoreOptions {
  localUser?: string
  now?: () => number
  fault?: (point: PublishPoint) => void
}

const openRoots = new Set<string>()

/** One trusted, dedicated app-data directory per local user. Never open this
 * connection from a renderer, a second process, or a project picker. */
export class YxinStore {
  readonly root: string
  readonly localUser: string
  readonly now: () => number
  readonly db: SqliteDriver
  readonly listeners = new Set<(changes: Changes) => void>()
  private pending = Promise.resolve()
  private changes?: Changes
  private closing = false

  constructor(root: string, readonly options: StoreOptions = {}) {
    check(isAbsolute(root))
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const info = lstatSync(root)
    check(info.isDirectory() && !(info.mode & 0o077), ErrorCode.UNSAFE_PATH, '请选择私有数据目录。')
    this.root = realpathSync(root)
    check(!openRoots.has(this.root), ErrorCode.LOCK_CONFLICT, '私有库已打开，请复用当前连接。')
    this.now = options.now ?? Date.now
    const file = join(this.root, 'yxin.sqlite')
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const stat = lstatSync(file + suffix, { throwIfNoEntry: false })
      check(!stat || (stat.isFile() && stat.nlink === 1), ErrorCode.UNSAFE_PATH)
    }
    this.db = openSqlite(file)
    try {
      migrate(this.db)
      this.localUser = this.tx(() => {
        this.db.exec(metadata)
        // Private v2/v3 libraries already have this table. Keep the original
        // endpoint_health row shape and its JSON capability array unchanged.
        if (!this.get("SELECT 1 FROM pragma_table_info('endpoint_evidence') WHERE name='probe_issue'"))
          this.db.exec(`ALTER TABLE endpoint_evidence ADD COLUMN probe_issue TEXT
            CHECK(probe_issue IN ('PROBE_TIMEOUT','unsafe_executable','handshake_failed','NOT_INSTALLED','AUTH_REQUIRED'))`)
        const user = options.localUser ?? this.get<{ localUser: string }>('SELECT local_user FROM owner')?.localUser ?? randomUUID()
        check(isId(user))
        this.run('INSERT INTO owner VALUES(1,?) ON CONFLICT DO NOTHING', user)
        check(this.get('SELECT 1 FROM owner WHERE local_user=?', user), ErrorCode.UNAUTHORIZED)
        seedEndpoints(this.db)
        return user
      })
      openRoots.add(this.root)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  get<T = SqlRow>(sql: string, ...args: SqlValue[]): T | undefined {
    const row = this.db.prepare(sql).get(...args)
    return row && camel(row) as T
  }

  one<T>(sql: string, ...args: SqlValue[]): T {
    const row = this.get<T>(sql, ...args)
    check(row, ErrorCode.NOT_FOUND, '记录不存在。')
    return row
  }

  all<T>(sql: string, ...args: SqlValue[]): T[] {
    return this.db.prepare(sql).all(...args).map(row => camel(row) as T)
  }

  run(sql: string, ...args: SqlValue[]) {
    return Number(this.db.prepare(sql).run(...args).changes)
  }

  /** Serialize work including file staging. Never await user input or a runner here. */
  enqueue<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Store closed'))
    const task = this.pending.then(fn)
    this.pending = task.then(() => {}, () => {})
    return task
  }

  write<T>(fn: () => T) { return this.enqueue(() => this.tx(fn)) }

  tx<T>(fn: () => T, readOnly = false): T {
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
    const changes: Changes = { events: [], chats: new Set(), directory: false, stop: [] }
    this.changes = changes
    let value: T
    try {
      value = fn()
      if (value instanceof Promise) throw new Error('Async transaction')
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    } finally {
      delete this.changes
    }
    if (changes.directory || changes.chats.size || changes.events.length || changes.stop.length) {
      for (const listener of [...this.listeners]) {
        try { listener(changes) } catch { /* a detached observer cannot undo a commit */ }
      }
    }
    return value
  }

  get effects() {
    check(this.changes, ErrorCode.INTERNAL)
    return this.changes
  }

  /** Only invalidate other windows if their effective root projection changed.
   * Never replicate a run event into a different chat. */
  changeLock(workspaceId: string | null, update: () => void) {
    if (!workspaceId) return update()
    const lock = () => this.get('SELECT lock_state FROM root_locks WHERE workspace_id=?', workspaceId)?.lockState
    const before = lock()
    update()
    if (before !== lock()) {
      for (const { id } of this.all<{ id: string }>('SELECT id FROM conversations WHERE workspace_id=?', workspaceId)) {
        this.effects.chats.add(id)
      }
    }
  }

  async close() {
    if (this.closing) return
    this.closing = true
    await this.pending
    this.listeners.clear()
    this.db.close()
    openRoots.delete(this.root)
  }
}
