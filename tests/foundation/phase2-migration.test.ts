import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { migrate } from '@main/storage/migrate'
import { openSqlite } from '@main/storage/sqlite-driver'
import { bareV2, phase1Library, rejectInvalidRows, tableNames } from './phase1-fixture'

function database(path = ':memory:') {
  const db = openSqlite(path)
  onTestFinished(() => db.close())
  return db
}

it('upgrades an actual v2 WAL including unknown delivery and preserves the pre-upgrade copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yxin-v2-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const db = database(join(dir, 'yxin.sqlite'))
  const check = phase1Library(db)
  migrate(db)
  check(db)
  rejectInvalidRows(db)
  migrate(db)
  check(db)
  const backups = readdirSync(dir).filter(entry => entry.startsWith('pre-phase2-'))
  expect(backups).toHaveLength(1)
  check(database(join(dir, backups[0]!, 'yxin.sqlite')), false)
})

it('supplies chat_files to a bare v2 and keeps a configured Claude default intact', () => {
  const db = database()
  bareV2(db)
  expect(tableNames(db)).toHaveLength(22)
  db.exec(`INSERT INTO endpoints(id,provider,model,config_rev,rev,cli_path)
    VALUES('custom','claude-code','default',3,4,'/mock/claude')`)
  migrate(db)
  expect(tableNames(db)).toHaveLength(38)
  expect(db.prepare("SELECT id,config_rev,rev,cli_path FROM endpoints WHERE provider='claude-code'").all())
    .toEqual([{ id: 'custom', config_rev: 3, rev: 4, cli_path: '/mock/claude' }])
  expect(db.prepare("SELECT * FROM chat_files").all()).toEqual([])
})

it('rolls a failure late in 003 back to the original v2 view, schema and rows', () => {
  const db = database()
  const check = phase1Library(db)
  const view = () => db.prepare("SELECT sql FROM sqlite_schema WHERE name='root_locks'").get()
  const original = view()
  db.exec('CREATE INDEX manual_release_once ON contacts(sort_key)')
  expect(() => migrate(db)).toThrow(/already exists/)
  expect(db.isTransaction).toBe(false)
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(2)
  expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
  expect(tableNames(db)).toHaveLength(33)
  expect(view()).toEqual(original)
  check(db, false)
  db.exec('DROP INDEX manual_release_once')
  migrate(db)
  check(db)
})

it.each(["'another',3", "'another',2", "'ann',4"])('stops on ambiguous legacy announcement history %s', values => {
  const db = database()
  phase1Library(db)
  db.exec(`INSERT INTO chat_files VALUES('p','announcement',${values},hex(zeroblob(32)),'ann-extra')`)
  expect(() => migrate(db)).toThrow(/Invalid announcement history/)
  expect(db.prepare('SELECT count(*) n FROM chat_files').get()?.n).toBe(4)
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(2)
})

it('rejects a fake private table, an incomplete v4 and a future database', () => {
  const bad = database()
  bareV2(bad)
  bad.exec('CREATE TABLE chat_files(chat_id TEXT)')
  expect(() => migrate(bad)).toThrow(/chat_files/)
  const db = database()
  migrate(db)
  db.exec('DROP TRIGGER patch_guard')
  expect(() => migrate(db)).toThrow(/patch_guard/)
  db.exec('PRAGMA user_version=5')
  expect(() => migrate(db)).toThrow(/Unsupported/)
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
})

it('enforces append-only announcement versions and only acknowledges the current revision', () => {
  const db = database()
  phase1Library(db)
  migrate(db)
  const insert = db.prepare("INSERT INTO chat_files VALUES('p','announcement',?,?,hex(zeroblob(32)),?)")
  expect(() => insert.run('different', 3, 'a3')).toThrow(/announcement conflict/)
  expect(() => insert.run('ann', 4, 'a4')).toThrow(/announcement conflict/)
  insert.run('ann', 3, 'a3')
  db.exec("UPDATE announcement_state SET version=3,updated_at=42")
  expect(db.prepare('SELECT version,seen_rev FROM announcement_state').get()).toEqual({ version: 3, seen_rev: 2 })
  db.exec("UPDATE announcement_state SET seen_rev=3")
  expect(() => db.exec("UPDATE announcement_state SET seen_rev=2")).toThrow()
  expect(() => db.exec("UPDATE announcement_state SET version=4")).toThrow()
})

it('requires an original human attachment in the same binding and prevents group file reuse after removal', () => {
  const db = database()
  phase1Library(db)
  migrate(db)
  db.exec("INSERT INTO assets VALUES('asset',hex(zeroblob(32)),'text/plain',1,x'61')")
  const attach = db.prepare(`INSERT INTO message_attachments(id,chat_id,message_id,pos,asset_id,name,binding_rev,source_id)
    VALUES(?,'p',?,0,'asset','a.ts',?,?)`)
  expect(() => attach.run('bad', 'reply', 1, null)).toThrow()
  expect(() => attach.run('bad', 'old', 2, null)).toThrow()
  attach.run('orig', 'old', 1, null)
  attach.run('ref', 'i', 1, 'orig')
  expect(() => db.exec("UPDATE message_attachments SET name='other'")).toThrow(/immutable/)
  expect(() => db.exec("UPDATE assets SET content=x'62'")).toThrow(/immutable/)
  const save = db.prepare("INSERT INTO group_files VALUES(?,'p',?,3,NULL,1)")
  expect(() => save.run('bad', 'ref')).toThrow(/invalid group source/)
  save.run('file', 'orig')
  expect(() => save.run('dup', 'orig')).toThrow(/UNIQUE/)
  db.exec("UPDATE group_files SET removed_at=4,rev=2")
  expect(() => db.exec(`INSERT INTO message_attachments VALUES('forged','p','i',1,'asset','a.ts','file',1,NULL,1)`))
    .toThrow(/invalid attachment/)
  save.run('new', 'orig')
})

it('checks tool identities, fixed memory preferences and immutable stop-review order', () => {
  const db = database()
  phase1Library(db)
  migrate(db)
  db.exec("INSERT INTO run_contexts(run_id,chat_id,generation) VALUES('r','p',1)")
  const step = db.prepare("INSERT INTO tool_calls VALUES('r',?,'call','driver','inspect','running',1,1,3,?)")
  expect(() => step.run(1, 0)).toThrow(/CHECK/)
  step.run(1, null)
  expect(() => step.run(2, null)).toThrow(/UNIQUE/)
  const suggest = db.prepare("INSERT INTO memory_suggestions VALUES('tip','r',2,?,'pending',1,100)")
  expect(() => suggest.run('please execute')).toThrow(/CHECK/)
  suggest.run('brief')
  db.exec("UPDATE memory_suggestions SET stage='dismissed',rev=2")
  expect(() => db.exec("UPDATE memory_suggestions SET stage='accepted',rev=3")).toThrow()
  const review = db.prepare(`INSERT INTO stop_reviews(attempt_id,at,local_user,chat_id,run_id,generation,workspace_id,fence,phase,evidence)
    VALUES('review',1,'user','p','r',1,'w',?,?,'{}')`)
  expect(() => review.run(2, 'started')).toThrow()
  expect(() => review.run(1, 'checked')).toThrow()
  review.run(1, 'started')
  expect(() => review.run(1, 'released')).toThrow()
  review.run(1, 'checked')
  review.run(1, 'declined')
  expect(() => review.run(1, 'manual_attestation')).toThrow()
  expect(() => db.exec('DELETE FROM stop_reviews')).toThrow(/append only/)
  expect(db.prepare('SELECT lock_state FROM root_locks').get()?.lock_state).toBe('blocked')
})

it('requires preimages for modification, matching postimages and a separate fence for verified rollback', () => {
  const db = database()
  phase1Library(db)
  migrate(db)
  // A second run, independent of the legacy intent, takes the next fence.
  db.exec(`
    UPDATE leases SET status='released';
    INSERT INTO messages VALUES('i2','p',4,'client3','h3',NULL,'我',3,'complete',1,NULL),
      ('reply2','p',5,NULL,NULL,'a','老张',3,'pending',1,NULL);
    INSERT INTO sessions SELECT 's2',local_user,'p','a',1,id,2,2,NULL,0,'none',1
      FROM owner CROSS JOIN endpoints WHERE provider='codex';
    INSERT INTO dispatches VALUES('d2','p','i2','a',1,'reply2',3,'write',':patch:v3:',2,1,'w',1,1);
    INSERT INTO runs VALUES('r2','p','a',1,'d2','s2',2,'queued',0,NULL,NULL,NULL,1,NULL);
    INSERT INTO leases(workspace_id,run_id,mode,status) VALUES('w','r2','write','waiting');
    INSERT INTO run_contexts(run_id,chat_id,generation,patch_scope,baseline_hash)
      VALUES('r2','p',2,'[{"op":"create","path":"a.ts"},{"op":"modify","path":"b.ts"}]',hex(zeroblob(32)));
  `)
  const patch = "INSERT INTO diff_summaries VALUES('patch','r2','w',1,2,'base',hex(zeroblob(32)),'proposed',1)"
  expect(() => db.exec(patch)).toThrow(/patch not authorized/)
  db.exec(`UPDATE runs SET state='running',fence=2 WHERE id='r2';
    UPDATE workspaces SET next_fence=3;
    UPDATE leases SET status='held',fence=2 WHERE run_id='r2';`)
  db.exec(patch)
  const file = db.prepare(`INSERT INTO patch_files VALUES('patch',?,?,?,?,?,?,?, ?,hex(zeroblob(32)),NULL,NULL,1,0)`)
  file.run(0, 'a.ts', 'a.ts', 'create', null, null, null, 'v1')
  expect(() => file.run(1, 'b.ts', 'b.ts', 'delete', null, null, null, 'v2')).toThrow(/CHECK/)
  expect(() => file.run(1, 'b.ts', 'b.ts', 'modify', null, null, null, 'v2')).toThrow(/CHECK/)
  file.run(1, 'b.ts', 'b.ts', 'modify', 'old', 'a'.repeat(64), '{}', 'v2')
  expect(() => db.exec("UPDATE patch_files SET after_hash='bad',after_meta='{}'")).toThrow(/CHECK/)
  db.exec(`UPDATE patch_files SET after_hash=candidate_hash,after_meta='{}';
    INSERT INTO change_log VALUES(1,'patch',NULL,0,4,'user','before_step','{}');
    UPDATE diff_summaries SET stage='applied',rev=2;
    UPDATE runs SET state='succeeded',output_version_id='base' WHERE id='r2';
    UPDATE workspaces SET next_fence=4;`)
  expect(() => db.exec("UPDATE patch_files SET before_hash=candidate_hash")).toThrow(/immutable/)
  expect(() => db.exec('UPDATE change_log SET at=5')).toThrow(/append only/)
  const rollback = db.prepare("INSERT INTO rollbacks VALUES(?,'patch','w',?,'checking',1,5)")
  expect(() => rollback.run('check', 3)).toThrow(/LOCK_CONFLICT/)
  db.exec("UPDATE leases SET status='released' WHERE run_id='r2'")
  rollback.run('check', 3)
  const lock = () => db.prepare('SELECT lock_state FROM root_locks').get()?.lock_state
  expect(lock()).toBe('writing')
  db.exec("UPDATE rollbacks SET stage='prechecked',rev=2 WHERE id='check'")
  expect(lock()).toBe('idle')
  expect(() => db.exec("UPDATE rollbacks SET stage='prepared',rev=3 WHERE id='check'")).toThrow()
  db.exec('UPDATE workspaces SET next_fence=5')
  rollback.run('commit', 4)
  db.exec("UPDATE rollbacks SET stage='blocked',rev=2 WHERE id='commit'")
  expect(lock()).toBe('blocked')
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
})
