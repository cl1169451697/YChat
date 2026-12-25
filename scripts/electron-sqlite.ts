import assert from 'node:assert/strict'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { hasWalResetFix, openSqlite } from '../src/main/storage/sqlite-driver'
import { migrate } from '../src/main/storage/migrate'
import { phase1Library, rejectInvalidRows, tableNames } from '../tests/foundation/phase1-fixture'

function verify(): void {
  assert.equal(process.type, 'browser')
  const { electron, node } = process.versions
  assert.equal(electron, '45.8.2')
  const path = join(__dirname, 'yxin.sqlite')
  const db = openSqlite(path)
  const sql = (text: string) => Object.values(db.prepare(text).get() ?? {})[0]
  let check: ReturnType<typeof phase1Library>
  try {
    const sqlite = String(sql('SELECT sqlite_version()'))
    assert(hasWalResetFix(sqlite))
    check = phase1Library(db)
    assert(statSync(path + '-wal').size > 32)
    assert.equal(sql('SELECT count(*) FROM endpoints'), 2)
    migrate(db)
    check(db)
    const backup = readdirSync(__dirname).find(name => name.startsWith('pre-phase2-'))
    assert(backup)
    const copy = openSqlite(join(__dirname, backup, 'yxin.sqlite'))
    try {
      assert.equal(copy.prepare('PRAGMA user_version').get()?.user_version, 2)
      check(copy, false)
    } finally { copy.close() }
    rejectInvalidRows(db)
    db.exec("INSERT INTO assets VALUES('new',hex(zeroblob(32)),'text/plain',1,x'61')")
    migrate(db)
    check(db)
    const tables = tableNames(db).length
    const views = sql("SELECT count(*) FROM sqlite_schema WHERE type='view'")
    assert.equal(tables, 46)
    assert.equal(views, 5)
    assert.equal(sql("SELECT count(*) FROM avatar_assets WHERE kind='preset'"), 6)
    assert.equal(sql('PRAGMA journal_mode'), 'wal')
    assert.equal(sql('PRAGMA foreign_keys'), 1)
    assert.equal(sql('PRAGMA synchronous'), 2)
    assert.equal(sql('PRAGMA busy_timeout'), 5000)
    assert.equal(sql('SELECT count(*) FROM endpoints'), 3)
    assert.equal(sql('SELECT count(*) FROM endpoint_health'), 1)
    assert.equal(sql("SELECT json_valid('{}')"), 1)
    const walBytes = statSync(path + '-wal').size
    assert(walBytes > 32)
    console.log({ electron, node, arch: process.arch, process: process.type, sqlite, oldTables: 33, tables, views,
      journal: sql('PRAGMA journal_mode'), walBytes, foreignKeys: sql('PRAGMA foreign_keys'),
      synchronous: sql('PRAGMA synchronous'), busyTimeout: sql('PRAGMA busy_timeout') })
  } finally { db.close() }

  const reopened = openSqlite(path)
  try {
    migrate(reopened)
    check(reopened)
    assert.equal(reopened.prepare('SELECT hex(content) data FROM assets').get()?.data, '61')
    assert.equal(reopened.prepare('SELECT display_name FROM contacts').get()?.display_name, '老张')
  } finally { reopened.close() }
  console.log('PASS: v2 backup, all 33 old tables unchanged, v3 constraints, WAL, blocked lease and reopen')
}

app.whenReady().then(() => {
  verify()
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
