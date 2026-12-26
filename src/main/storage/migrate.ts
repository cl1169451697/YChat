import { serialize } from 'node:v8'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import initial from './schema/001_initial.sql?raw'
import presets from './schema/002_preset_avatars.sql?raw'
import phase2 from './schema/003_phase2.sql?raw'
import phase3 from './schema/004_phase3.sql?raw'
import type { SqliteDriver } from './sqlite-driver'

function version(db: SqliteDriver) {
  return db.prepare('PRAGMA user_version').get()?.user_version
}

function verify(db: SqliteDriver) {
  if (db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') {
    throw new Error('SQLite integrity check failed')
  }
}

// Use SQLite's consistent view (including committed WAL frames). Never copy
// the live main file or overwrite a previous backup. Private document files
// and conflict archives are retained in place and untouched by the migration.
function backup(db: SqliteDriver, oldVersion: number) {
  const file = db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get()?.file
  if (!file) return // in-memory database
  const dir = mkdtempSync(join(dirname(String(file)), oldVersion === 3 ? 'pre-phase3-' : 'pre-phase2-'))
  const path = join(dir, 'yxin.sqlite')
  db.prepare('VACUUM main INTO ?').run(path)
  const copy = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  try {
    if (version(copy) !== oldVersion) throw new Error('Backup version mismatch')
    verify(copy)
  } finally { copy.close() }
}

// Derive the canonical definitions from the packaged scripts once. Ignore
// optional runtime tables but require every core table, index, trigger and view.
function schema(db: SqliteDriver) {
  const rows = db.prepare("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all()
  return new Map(rows.map(({ name, sql }) => [String(name), String(sql).replace(/'[^']*'|\s+/g,
    token => token.startsWith("'") ? token : '')]))
}
let reference: Record<3 | 4, Map<string, string>> | undefined
function expectedSchema(target: 3 | 4 = 3) {
  if (!reference) {
    const sample = new DatabaseSync(':memory:')
    try {
      sample.exec(initial)
      sample.exec('PRAGMA foreign_keys=OFF')
      sample.exec(presets)
      sample.exec('PRAGMA foreign_keys=ON')
      sample.exec(phase2)
      const v3 = schema(sample)
      sample.exec(phase3)
      reference = { 3: v3, 4: schema(sample) }
    } finally { sample.close() }
  }
  return reference[target]
}

function verifyVersion(db: SqliteDriver, target: 3 | 4) {
  const actual = schema(db)
  if (version(db) !== target) throw new Error('Incomplete migration')
  for (const [name, definition] of expectedSchema(target)) {
    if (actual.get(name) !== definition) throw new Error('Incompatible database schema: ' + name)
  }
  if (target === 4 && !db.prepare('SELECT 1 FROM app_state WHERE singleton=1').get())
    throw new Error('Missing onboarding state')
  verify(db)
}

export function seedEndpoints(db: SqliteDriver) {
  const lookup = db.prepare("SELECT 1 FROM endpoints WHERE provider=? AND model='default'")
  const insert = db.prepare("INSERT INTO endpoints(id,provider,model) VALUES(?,?,'default')")
  for (const [provider, suffix] of [['codex', '11'], ['antigravity', '12'], ['claude-code', '13']] as const) {
    if (lookup.get(provider)) continue
    const id = '00000000-0000-4000-8000-0000000000' + suffix
    insert.run(db.prepare('SELECT 1 FROM endpoints WHERE id=?').get(id) ? randomUUID() : id, provider)
  }
}

function upgradeV2(db: SqliteDriver) {
  db.exec('BEGIN IMMEDIATE')
  if (version(db) !== 2 || db.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 1)
    throw new Error('Migration precondition failed')

  const actual = schema(db)
  if (actual.has('chat_files')) {
    if (actual.get('chat_files') !== expectedSchema().get('chat_files'))
      throw new Error('Incompatible chat_files schema')
    const invalid = db.prepare(`SELECT 1 FROM chat_files f LEFT JOIN conversations c ON c.id=f.chat_id
      WHERE f.kind='announcement' GROUP BY f.chat_id
      HAVING c.kind IS NOT 'project' OR count(DISTINCT f.doc_id)<>1 OR min(version)<>1
        OR count(*)<>count(DISTINCT version) OR max(version)<>count(*) LIMIT 1`).get()
    if (invalid) throw new Error('Invalid announcement history')
  }
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
  const counts = tables.map(({ name }) => {
    const query = db.prepare('SELECT count(*) n FROM "' + String(name).replaceAll('"', '""') + '"')
    return { query, before: query.get()?.n }
  })
  db.exec(phase2)
  if (counts.some(({ query, before }) => query.get()?.n !== before)) throw new Error('Legacy row count changed')
  seedEndpoints(db)
  verifyVersion(db, 3)
  db.exec('COMMIT')
}

// Compare every pre-existing table, including runtime-only and extension
// tables. Stream one row at a time so large assets don't pin the full DB.
function tableDigests(db: SqliteDriver) {
  const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
  const result = new Map<string, string>()
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) {
    const table = String(name)
    const keys = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all(table)
    const order = keys.map(key => quote(String(key.name))).join(',') || 'rowid'
    const query = db.prepare('SELECT * FROM ' + quote(table) + ' ORDER BY ' + order)
    query.setReadBigInts(true)
    const hash = createHash('sha256')
    for (const row of query.iterate()) hash.update(serialize(Object.values(row)))
    result.set(table, hash.digest('hex'))
  }
  return result
}

function upgradeV3(db: SqliteDriver) {
  db.exec('BEGIN IMMEDIATE')
  if (db.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 1) throw new Error('Foreign keys disabled')
  verifyVersion(db, 3)
  const objects = schema(db)
  const before = tableDigests(db)
  db.exec(phase3)
  verifyVersion(db, 4)
  const current = schema(db)
  for (const [name, definition] of objects) {
    if (current.get(name) !== definition) throw new Error('Legacy schema changed')
  }
  const after = tableDigests(db)
  for (const [name, digest] of before) {
    if (after.get(name) !== digest) throw new Error('Legacy rows changed')
  }
  db.exec('COMMIT')
}

export function migrate(db: SqliteDriver): void {
  if (db.isTransaction) throw new Error('Migration requires an idle connection')
  const old = version(db)
  if (old !== 0 && old !== 1 && old !== 2 && old !== 3 && old !== 4) throw new Error('Unsupported database version')
  db.exec('PRAGMA foreign_keys=ON')
  if (old === 4) return verifyVersion(db, 4)
  if (old !== 0) backup(db, old)
  try {
    if (old === 0) db.exec(initial) // 001 owns its transaction.
    if (version(db) === 1) {
      db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
      db.exec(presets)
      verify(db)
      db.exec('COMMIT; PRAGMA foreign_keys=ON')
    }
    if (version(db) === 2) upgradeV2(db)
    upgradeV3(db)
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  } finally {
    db.exec('PRAGMA foreign_keys=ON')
    if (db.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 1) throw Error('Foreign keys disabled')
  }
}
