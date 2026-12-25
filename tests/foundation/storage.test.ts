import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import initial from '@main/storage/schema/001_initial.sql?raw'
import { migrate } from '@main/storage/migrate'
import { hasWalResetFix, openSqlite, type SqliteDriver } from '@main/storage/sqlite-driver'

const codex = '00000000-0000-4000-8000-000000000011'
const avatar = '00000000-0000-4000-8000-000000000033'
let dir: string
let file: string
let db: SqliteDriver

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yxin-storage-'))
  file = join(dir, 'private.db')
  db = openSqlite(file)
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('checks the WAL fix by release series, including both backports', () => {
  for (const v of ['3.44.5', '3.45.0', '3.50.4', '3.51.2']) expect(hasWalResetFix(v)).toBe(false)
  for (const v of ['3.44.6', '3.50.7', '3.51.3', '3.54.1']) expect(hasWalResetFix(v)).toBe(true)
})

it('creates 36 strict tables and five views in a disk WAL, retaining edits on reconnect', () => {
  migrate(db)
  const tables = db.prepare("SELECT strict FROM pragma_table_list WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
  expect(tables).toHaveLength(36)
  expect(tables.every(row => row.strict === 1)).toBe(true)
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE type='view' ORDER BY name").all().map(row => row.name))
    .toEqual(['avatar_members', 'bound_roots', 'mentions', 'root_locks', 'run_summary'])
  expect(statSync(file + '-wal').size).toBeGreaterThan(32)
  expect(db.prepare('SELECT provider, model, cli_path FROM endpoints ORDER BY id').all()).toEqual([
    { provider: 'codex', model: 'default', cli_path: null },
    { provider: 'antigravity', model: 'default', cli_path: null },
    { provider: 'claude-code', model: 'default', cli_path: null },
  ])
  expect(db.prepare('SELECT * FROM endpoint_health').all()).toHaveLength(0)
  expect(db.prepare("SELECT * FROM avatar_assets WHERE kind='preset'").all()).toHaveLength(6)
  db.prepare('UPDATE endpoints SET cli_path=?, rev=2, config_rev=2 WHERE id=?').run('/mock/path', codex)
  db.close()
  db = openSqlite(file)
  migrate(db)
  expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
  expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
  expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
  expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 })
  expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 3 })
  expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  expect(db.prepare('SELECT cli_path,rev FROM endpoints WHERE id=?').get(codex)).toEqual({ cli_path: '/mock/path', rev: 2 })
})

it('rolls back a partial migration and refuses a future schema', () => {
  db.exec('CREATE TABLE contacts (id TEXT PRIMARY KEY)')
  expect(() => migrate(db)).toThrow(/contacts already exists/)
  expect(db.isTransaction).toBe(false)
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(0)
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([{ name: 'contacts' }])
  db.exec('PRAGMA user_version=4')
  expect(() => migrate(db)).toThrow(/Unsupported/)
})

it('enforces foreign keys, unique defaults, reserved group names and avatar constraints', () => {
  migrate(db)
  const contact = db.prepare('INSERT INTO contacts(id,endpoint_id,display_name,avatar_asset_id,sort_key) VALUES(?,?,?,?,?)')
  expect(() => contact.run('a', 'missing', '张', avatar, 1)).toThrow(/FOREIGN KEY/)
  expect(() => contact.run('a', codex, '张', 'missing', 1)).toThrow(/FOREIGN KEY/)
  expect(() => contact.run('a', codex, '  ', avatar, 1)).toThrow(/CHECK/)
  expect(() => db.exec("INSERT INTO endpoints(id,provider,model) VALUES('dup','codex','default')")).toThrow(/UNIQUE/)
  expect(() => db.exec("INSERT INTO contact_groups(id,name,name_key,sort_key) VALUES('g','未分组','未分组',1)")).toThrow(/CHECK/)
  expect(() => db.exec("INSERT INTO avatar_assets(id,kind) VALUES('../etc','preset')")).toThrow(/CHECK/)
  expect(() => db.prepare("INSERT INTO avatar_assets VALUES(?,'picked',x'000000000000000000')")
    .run('00000000-0000-4000-8000-000000000035')).toThrow(/CHECK/)
})

function project() {
  migrate(db)
  db.prepare("INSERT INTO contacts(id,endpoint_id,display_name,sort_key) VALUES('a',?,'老张',1)").run(codex)
  db.exec(`
    INSERT INTO workspaces(id,canonical_path,display_path,physical_key,grant_ref) VALUES('w','/mock','…/mock','physical','g');
    INSERT INTO conversations(id,kind,title,workspace_id) VALUES('p','project','甲','w'),('q','project','乙','w');
    INSERT INTO members(chat_id,contact_id,joined_seq) VALUES('p','a',1),('q','a',1);
    INSERT INTO code_versions VALUES('base','w',1,'[]');
  `)
}

it('counts all active members while returning only nine ordered avatar slots', () => {
  project()
  for (let i = 10; i <= 21; i++) {
    db.prepare("INSERT INTO contacts(id,endpoint_id,display_name,sort_key) VALUES(?,?,'林',?)").run(String(i), codex, i)
    db.prepare("INSERT INTO members(chat_id,contact_id,joined_seq) VALUES('p',?,2)").run(String(i))
  }
  db.exec("UPDATE contacts SET archived_at=1 WHERE id='10'; UPDATE members SET left_seq=2 WHERE contact_id='11'")
  const rows = db.prepare("SELECT * FROM avatar_members WHERE chat_id='p' ORDER BY slot").all()
  expect(rows.map(row => row.contact_id)).toEqual(['a', '12', '13', '14', '15', '16', '17', '18', '19'])
  expect(rows.every(row => row.member_count === 11)).toBe(true)
  expect(() => db.exec("INSERT INTO members(chat_id,contact_id,joined_seq) VALUES('p','a',3)")).toThrow(/UNIQUE/)
})

it('rejects stale or archived persona edits and immutable version changes', () => {
  project()
  db.exec(`
    INSERT INTO documents VALUES('pr','a','profile'),('me','a','memory');
    INSERT INTO document_versions VALUES('pr',1,hex(zeroblob(32)),'p1'),('me',1,hex(zeroblob(32)),'m1'),
      ('me',2,hex(zeroblob(32)),'m2'),('me',3,hex(zeroblob(32)),'m3');
    INSERT INTO personas(contact_id,profile_doc,profile_version,memory_doc,memory_version) VALUES('a','pr',1,'me',1);
  `)
  const cas = db.prepare("UPDATE personas SET memory_version=?,rev=rev+1 WHERE contact_id='a' AND rev=?")
  expect(() => cas.run(3, 1)).toThrow(/invalid persona edit/)
  expect(cas.run(2, 1).changes).toBe(1)
  expect(cas.run(3, 1).changes).toBe(0)
  db.exec("UPDATE contacts SET archived_at=2 WHERE id='a'")
  expect(() => cas.run(3, 2)).toThrow(/invalid persona edit/)
  expect(() => db.exec("UPDATE document_versions SET relative_path='x'")).toThrow(/immutable/)
  expect(() => db.exec("UPDATE code_versions SET files='[]'")).toThrow(/frozen/)
})

function queue(n: number, chat: string, mode: 'read' | 'write') {
  const run = 'run' + n
  const input = 'i' + n
  const reply = 'r' + n
  db.prepare(`INSERT INTO messages(id,chat_id,msg_seq,client_msg_id,request_hash,author_name,created_at,state)
    VALUES(?,?,?,?,'hash','我',1,'complete')`).run(input, chat, n * 2 - 1, input)
  db.prepare(`INSERT INTO messages(id,chat_id,msg_seq,author_contact_id,author_name,created_at,state)
    VALUES(?,?,?,'a','张',1,'pending')`).run(reply, chat, n * 2)
  db.prepare(`INSERT INTO dispatches(id,chat_id,input_id,contact_id,joined_seq,reply_id,cut_seq,mode,create_path,
    persona_rev,member_rev,workspace_id,binding_rev) VALUES(?,?,?,'a',1,?,?,?,?,1,1,'w',1)`)
    .run(run, chat, input, reply, n * 2 - 2, mode, mode === 'write' ? 'limit.ts' : null)
  db.prepare(`INSERT INTO sessions(id,local_user,chat_id,contact_id,joined_seq,endpoint_id,config_rev,generation,coverage)
    VALUES(?,'user',?,'a',1,?,1,?,'none')`).run(run, chat, codex, n)
  db.prepare(`INSERT INTO runs(id,chat_id,contact_id,joined_seq,dispatch_id,session_id,generation,state)
    VALUES(?,?,'a',1,?,?,?,'queued')`).run(run, chat, run, run, n)
  db.prepare("INSERT INTO leases(workspace_id,run_id,mode,status) VALUES('w',?,?,'waiting')").run(run, mode)
}

it('rejects cross-chat quotes, duplicate inputs, malformed message parts and stale events', () => {
  project()
  queue(1, 'p', 'read')
  queue(2, 'q', 'read')
  expect(() => db.exec(`INSERT INTO quote_snapshots VALUES('i2','q','i1',1,1,NULL,'我','[]',1,NULL)`)).toThrow(/FOREIGN KEY/)
  expect(() => db.exec(`INSERT INTO messages(id,chat_id,msg_seq,client_msg_id,request_hash,author_name,created_at,state)
    VALUES('dup','p',3,'i1','new','我',2,'complete')`)).toThrow(/UNIQUE/)
  expect(() => db.exec("INSERT INTO message_parts VALUES('i1',0,'mention','@a',NULL,'a')")).toThrow(/CHECK/)
  const event = db.prepare("INSERT INTO events VALUES('p',?,1,'run1',?,1,'run.state','{}',1)")
  expect(() => event.run(1, 2)).toThrow(/FOREIGN KEY/)
  event.run(1, 1)
  expect(() => event.run(2, 1)).toThrow(/UNIQUE/)
})

it('enforces writer priority, fence checks and stop-unverified blocking across chats', () => {
  project()
  queue(1, 'p', 'read')
  queue(2, 'q', 'write')
  queue(3, 'p', 'read')
  const hold = (n: number) => {
    db.prepare('UPDATE runs SET fence=? WHERE id=?').run(n, 'run' + n)
    db.prepare("UPDATE leases SET status='held', fence=? WHERE run_id=?").run(n, 'run' + n)
  }
  const lock = () => db.prepare('SELECT lock_state FROM root_locks').get()?.lock_state
  expect(lock()).toBe('idle')
  hold(1)
  expect(lock()).toBe('reading')
  expect(() => hold(2)).toThrow(/LOCK_CONFLICT/)
  expect(() => hold(3)).toThrow(/LOCK_CONFLICT/)
  db.exec("UPDATE leases SET status='released' WHERE run_id='run1'")
  hold(2)
  expect(lock()).toBe('writing')
  const intent = db.prepare("INSERT INTO write_intents VALUES('run2',?,'limit.ts','base',1,hex(zeroblob(32)),'prepared',1)")
  expect(() => intent.run(2)).toThrow(/write not authorized/)
  db.exec("UPDATE runs SET state='running' WHERE id='run2'")
  expect(() => intent.run(1)).toThrow(/write not authorized/)
  intent.run(2)
  db.exec(`
    UPDATE leases SET status='blocked' WHERE run_id='run2';
    UPDATE runs SET state='reconciling', error='STOP_UNVERIFIED' WHERE id='run2'
  `)
  expect(lock()).toBe('blocked')
  expect(() => hold(3)).toThrow(/LOCK_CONFLICT/)
  expect(db.prepare('SELECT * FROM run_summary ORDER BY chat_id').all()).toEqual([
    { chat_id: 'p', active_run_count: 2, has_stop_unverified: 0 },
    { chat_id: 'q', active_run_count: 1, has_stop_unverified: 1 },
  ])
})

it('upgrades the two-preset v1 library without breaking an imported avatar or a contact', () => {
  db.exec(initial)
  expect(db.prepare("SELECT id FROM avatar_assets WHERE kind='preset'").all()).toHaveLength(2)
  const custom = '00000000-0000-4000-8000-000000000099'
  db.prepare("INSERT INTO avatar_assets VALUES(?,'picked',x'89504E470D0A1A0A01')").run(custom)
  db.prepare("INSERT INTO contacts(id,endpoint_id,avatar_asset_id,display_name,sort_key) VALUES('a',?,?,'甲',1)").run(codex, custom)
  migrate(db)
  expect(db.prepare('SELECT hex(png) image FROM contacts c JOIN avatar_assets a ON a.id=c.avatar_asset_id').get()?.image)
    .toBe('89504E470D0A1A0A01')
  expect(db.prepare("SELECT id FROM avatar_assets WHERE kind='preset'").all()).toHaveLength(6)
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
})
