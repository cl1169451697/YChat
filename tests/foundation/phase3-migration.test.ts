import { expect, it, onTestFinished } from 'vitest'
import { migrate } from '@main/storage/migrate'
import { openSqlite } from '@main/storage/sqlite-driver'
import phase2 from '@main/storage/schema/003_phase2.sql?raw'
import { bareV2 } from './phase1-fixture'
import { phase2Library, rejectInvalidSettings } from './phase2-fixture'

function database() {
  const db = openSqlite(':memory:')
  onTestFinished(() => db.close())
  return db
}

it.each([false, true])('preserves every v3 row and optional runtime table (full=%s)', full => {
  const db = database()
  const fixture = phase2Library(db, full)
  migrate(db)
  fixture.check(db)
  rejectInvalidSettings(db)
  migrate(db)
  fixture.check(db)
})

it('leaves an unused library pending until a single irreversible completion', () => {
  const db = database()
  migrate(db)
  const read = () => db.prepare('SELECT * FROM app_state').get()
  expect(read()).toEqual({ singleton: 1, onboarding_completed_at: null, onboarding_version: 0 })
  expect(() => db.exec('UPDATE app_state SET onboarding_version=1')).toThrow(/CHECK/)
  db.exec('UPDATE app_state SET onboarding_version=1, onboarding_completed_at=10')
  expect(() => db.exec('UPDATE app_state SET onboarding_completed_at=11')).toThrow(/already complete/)
  expect(() => db.exec('DELETE FROM app_state')).toThrow(/keep onboarding/)
  expect(() => db.exec('INSERT OR REPLACE INTO app_state VALUES(1,NULL,0)')).toThrow(/keep onboarding/)
  migrate(db)
  expect(read()?.onboarding_completed_at).toBe(10)
})

it.each([
  "INSERT INTO contacts(id,endpoint_id,display_name,sort_key,archived_at) SELECT 'c',id,'曾用',1,1 FROM endpoints LIMIT 1",
  `INSERT INTO workspaces VALUES('w','/mock','…/mock','dev:ino','grant',1,1,2);
   INSERT INTO conversations VALUES('p','project','旧群',NULL,'w',1,1,1,0,1,NULL)`,
])('recognizes even archived contacts or a conversation alone (%#)', sql => {
  const db = database()
  bareV2(db)
  db.exec(phase2)
  db.exec(sql)
  migrate(db)
  expect(db.prepare('SELECT onboarding_version FROM app_state').get()?.onboarding_version).toBe(1)
})

it('rolls back a late DDL conflict without changing the old version, rows or foreign keys', () => {
  const db = database()
  const fixture = phase2Library(db, true)
  db.exec('CREATE INDEX api_active_labels ON contacts(sort_key)')
  expect(() => migrate(db)).toThrow(/already exists/)
  expect(db.isTransaction).toBe(false)
  expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
  fixture.check(db, 3)
  db.exec('DROP INDEX api_active_labels')
  migrate(db)
  fixture.check(db)
  db.exec('DROP TRIGGER api_archive_keep')
  expect(() => migrate(db)).toThrow(/api_archive_keep/)
})

it('rejects an incomplete v3 before applying 004', () => {
  const db = database()
  phase2Library(db, false)
  db.exec('DROP TRIGGER patch_guard')
  expect(() => migrate(db)).toThrow(/patch_guard/)
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(3)
})

it('retains referenced API records and archived contacts without credentials in settings', () => {
  const db = database()
  migrate(db)
  db.exec(`INSERT INTO endpoints(id,provider,model,api_base,credential_ref) VALUES('e','api','model','https://example.org/v1','ref');
    INSERT INTO contacts(id,endpoint_id,display_name,sort_key,archived_at) VALUES('c','e','历史',1,4)`)
  const add = db.prepare("INSERT INTO api_endpoint_settings VALUES('e','API','anthropic',?,'https-key',?,NULL)")
  expect(() => add.run('openai', '…1234')).toThrow(/CHECK/)
  expect(() => add.run('anthropic', 'full-value')).toThrow(/CHECK/)
  add.run('anthropic', '…1234')
  expect(() => db.exec('DELETE FROM api_endpoint_settings')).toThrow(/archive referenced/)
  expect(() => db.exec('UPDATE api_endpoint_settings SET archived_at=5')).toThrow(/CHECK/)
  db.exec('UPDATE api_endpoint_settings SET archived_at=5,secret_preview=NULL')
  expect(() => db.exec('UPDATE api_endpoint_settings SET archived_at=NULL')).toThrow(/archived api/)
  expect(db.prepare('SELECT endpoint_id FROM contacts').get()?.endpoint_id).toBe('e')
})
