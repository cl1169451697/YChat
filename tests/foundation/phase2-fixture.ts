import assert from 'node:assert/strict'
import { seedEndpoints } from '../../src/main/storage/migrate'
import { ensureRuntimeSchema } from '../../src/main/storage/runtime-schema'
import phase2 from '../../src/main/storage/schema/003_phase2.sql?raw'
import type { SqliteDriver } from '../../src/main/storage/sqlite-driver'
import { phase1Library, tableNames } from './phase1-fixture'

// Start from the historical DDL, never downgrade a fresh v4 by changing its version.
export function phase2Library(db: SqliteDriver, full: boolean) {
  phase1Library(db)
  db.exec(phase2)
  seedEndpoints(db)
  db.exec("INSERT INTO assets VALUES('new',hex(zeroblob(32)),'text/plain',1,x'61')")
  if (full) {
    ensureRuntimeSchema(db)
    db.exec(`INSERT INTO memory_version_times VALUES('mem',1,1);
      INSERT INTO memory_archives VALUES('mem','conflict.md',1,1,0)`)
  }
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 3)
  const names = tableNames(db)
  assert.equal(names.length, full ? 49 : 46)
  const tables = names.map(name => {
    const sql = 'SELECT * FROM ' + name + ' ORDER BY rowid'
    return { sql, rows: db.prepare(sql).all() }
  })
  const objects = db.prepare("SELECT name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").all()
  return {
    oldTables: names.length,
    oldRows: tables.reduce((sum, table) => sum + table.rows.length, 0),
    check(current: SqliteDriver, version = 4) {
      assert.equal(current.prepare('PRAGMA user_version').get()?.user_version, version)
      assert.equal(tableNames(current).length, names.length + (version === 4 ? 2 : 0))
      for (const { sql, rows } of tables) assert.deepEqual(current.prepare(sql).all(), rows, sql)
      for (const obj of objects)
        assert.deepEqual(current.prepare('SELECT name, sql FROM sqlite_schema WHERE name=?').get(String(obj.name)), obj)
      assert.equal(current.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='view'").get()?.n, 5)
      assert.equal(current.prepare('SELECT lock_state FROM root_locks').get()?.lock_state, 'blocked')
      assert.equal(current.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
      assert.deepEqual(current.prepare('PRAGMA foreign_key_check').all(), [])
      if (version === 4)
        assert.equal(current.prepare('SELECT onboarding_version FROM app_state').get()?.onboarding_version, 1)
    },
  }
}

export function rejectInvalidSettings(db: SqliteDriver) {
  db.exec('SAVEPOINT invalid_settings')
  try {
    const add = db.prepare(`INSERT INTO api_endpoint_settings VALUES(?, 'Local','ollama','openai','loopback-none',NULL,NULL)`)
    assert.throws(() => add.run('missing'), /invalid api endpoint/)
    const cli = db.prepare("SELECT id FROM endpoints WHERE provider='codex'").get()
    assert.throws(() => add.run(String(cli?.id)), /invalid api endpoint/)
    db.exec(`INSERT INTO endpoints(id,provider,model,api_base,credential_ref)
      VALUES('local','api','mock','http://127.0.0.1:11434/v1','placeholder')`)
    add.run('local')
    assert.throws(() => db.exec("DELETE FROM endpoints WHERE id='local'"), /FOREIGN KEY/)
    assert.throws(() => db.exec("UPDATE api_endpoint_settings SET secret_preview='plain'"), /CHECK/)
  } finally { db.exec('ROLLBACK TO invalid_settings; RELEASE invalid_settings') }
}
