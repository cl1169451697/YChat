import assert from 'node:assert/strict'
import initial from '../../src/main/storage/schema/001_initial.sql?raw'
import presets from '../../src/main/storage/schema/002_preset_avatars.sql?raw'
import type { SqliteDriver } from '../../src/main/storage/sqlite-driver'
import metadata from './phase1-private.sql?raw'

export const newTables = [
  'announcement_state', 'assets', 'change_log', 'diff_summaries', 'group_files', 'memory_resolutions',
  'memory_suggestions', 'message_attachments', 'patch_files', 'rollbacks', 'run_contexts', 'stop_reviews', 'tool_calls',
]

export function tableNames(db: SqliteDriver) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map(row => String(row.name))
}

export function bareV2(db: SqliteDriver) {
  db.exec(initial)
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
  db.exec(presets)
  db.exec('COMMIT; PRAGMA foreign_keys=ON')
}

export function phase1Library(db: SqliteDriver) {
  bareV2(db)
  db.exec(metadata)
  db.exec(`
    BEGIN IMMEDIATE;
    INSERT INTO owner VALUES(1,'00000000-0000-4000-8000-000000000004');
    UPDATE endpoints SET cli_path='/mock/bin/codex',rev=2,config_rev=2 WHERE provider='codex';
    INSERT INTO endpoint_health SELECT id,config_rev,10,'mock','present','verified','ok','["read"]'
      FROM endpoints WHERE provider='codex';
    INSERT INTO endpoint_evidence SELECT id,config_rev,'old-scope','unknown' FROM endpoints WHERE provider='codex';
    INSERT INTO contact_groups VALUES('g','开发组','开发组',1,3);
    INSERT INTO avatar_assets VALUES('00000000-0000-4000-8000-000000000099','picked',x'89504E470D0A1A0A01');
    INSERT INTO avatar_hashes SELECT lower(hex(zeroblob(32))),id FROM avatar_assets WHERE kind='picked';
    INSERT INTO contacts SELECT 'a',id,'g','老张','00000000-0000-4000-8000-000000000099',1,NULL,2
      FROM endpoints WHERE provider='codex';
    INSERT INTO documents VALUES('profile','a','profile'),('mem','a','memory');
    INSERT INTO document_versions VALUES('profile',1,hex(zeroblob(32)),'p1'),('mem',1,hex(zeroblob(32)),'m1'),
      ('mem',2,hex(zeroblob(32)),'m2');
    INSERT INTO personas(contact_id,profile_doc,profile_version,memory_doc,memory_version,rev,p2)
      VALUES('a','profile',1,'mem',2,2,'{"autoMemory":false}');
    INSERT INTO copy_watermarks VALUES('mem',1,hex(zeroblob(32)));
    INSERT INTO mirror_status VALUES('mem','{}',1,'conflict','memory.conflict-test.md');
    INSERT INTO workspaces VALUES('w','/mock','…/mock','dev:ino','grant',1,1,2);
    INSERT INTO conversations VALUES('p','project','旧群',NULL,'w',1,4,3,1,2,'{"old":true}');
    INSERT INTO members VALUES('p','a',1,NULL,1);
    INSERT INTO chat_files VALUES('p','announcement','ann',1,hex(zeroblob(32)),'ann1'),
      ('p','announcement','ann',2,hex(zeroblob(32)),'ann2'),('p','quote','i',1,hex(zeroblob(32)),'quote1');
    INSERT INTO code_versions VALUES('base','w',1,'[]');
    INSERT INTO messages VALUES
      ('old','p',1,'client1','h1',NULL,'我',1,'complete',1,NULL),
      ('i','p',2,'client2','h2',NULL,'我',2,'complete',1,'{"preserved":true}'),
      ('reply','p',3,NULL,NULL,'a','老张',2,'streaming',2,NULL);
    INSERT INTO message_parts VALUES('old',0,'text','原文',NULL,NULL),('i',0,'mention',NULL,NULL,'a'),
      ('i',1,'text','新建文件',NULL,NULL),('reply',0,'text','待核实',NULL,NULL);
    INSERT INTO message_scope VALUES('old',1,1,1,0),('i',1,2,2,0),('reply',1,2,NULL,0);
    INSERT INTO batch_evidence VALUES('i','base');
    INSERT INTO quote_snapshots VALUES('i','p','old',1,1,NULL,'我','[{"kind":"text","text":"原文"}]',2,NULL);
    INSERT INTO events VALUES('p',1,1,NULL,NULL,NULL,'chat.changed','{"reason":"accepted","rev":1}',1),
      ('p',2,1,NULL,NULL,NULL,'chat.changed','{"reason":"accepted","rev":2}',2);
    INSERT INTO sessions SELECT 's',local_user,'p','a',1,id,2,1,NULL,0,'none',1
      FROM owner CROSS JOIN endpoints WHERE provider='codex';
    INSERT INTO dispatches VALUES('d','p','i','a',1,'reply',1,'write','limit.ts',2,1,'w',1,1);
    INSERT INTO runs VALUES('r','p','a',1,'d','s',1,'queued',0,NULL,NULL,NULL,1,'{"legacy":1}');
    INSERT INTO leases(workspace_id,run_id,mode,status) VALUES('w','r','write','waiting');
    UPDATE runs SET fence=1,state='running' WHERE id='r';
    UPDATE leases SET fence=1,status='held' WHERE run_id='r';
    INSERT INTO write_intents VALUES('r',1,'limit.ts','base',1,hex(zeroblob(32)),'prepared',1);
    INSERT INTO publication_checks VALUES('r','{}',NULL,'[]');
    UPDATE leases SET status='blocked' WHERE run_id='r';
    UPDATE runs SET state='reconciling',error='STOP_UNVERIFIED' WHERE id='r';
    INSERT INTO outbox VALUES('r','unknown',NULL,'{}',2);
    INSERT INTO exit_proofs VALUES('r',1,'failed','unknown','STOP_UNVERIFIED',3);
    INSERT INTO shutdown_audits VALUES('r',1,'{"delivery":"unknown","drained":true}');
    COMMIT;
  `)
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2)
  const names = tableNames(db)
  assert.equal(names.length, 33)
  const rows = names.map(name => ({ name, before: db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all() }))
  assert(rows.every(row => row.before.length > 0))
  return (current: SqliteDriver, upgraded = true) => {
    for (const { name, before } of rows) {
      const clause = upgraded && name === 'endpoints' ? " WHERE provider<>'claude-code'" : ''
      const after = current.prepare('SELECT * FROM ' + name + clause + ' ORDER BY rowid').all()
      assert.deepEqual(after, before, 'Phase 1 row mismatch: ' + name)
    }
    assert.equal(current.prepare('SELECT lock_state FROM root_locks').get()?.lock_state, 'blocked')
    assert.deepEqual(current.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(current.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
    if (!upgraded) return
    assert.equal(current.prepare('PRAGMA user_version').get()?.user_version, 4)
    assert.deepEqual(tableNames(current).filter(name => !names.includes(name)),
      [...newTables, 'api_endpoint_settings', 'app_state'].sort())
    assert.equal(current.prepare("SELECT count(*) n FROM endpoints WHERE provider='claude-code' AND model='default' AND cli_path IS NULL").get()?.n, 1)
    assert.equal(current.prepare("SELECT count(*) n FROM announcement_state WHERE version=2 AND seen_rev=2 AND updated_at IS NULL").get()?.n, 1)
  }
}

// Run the same negative cases in both Node and the packaged Electron SQLite.
export function rejectInvalidRows(db: SqliteDriver) {
  assert.throws(() => db.exec("INSERT INTO contacts(id,endpoint_id,display_name,sort_key) VALUES('b','invalid','甲',1)"), /FOREIGN KEY/)
  assert.throws(() => db.exec("INSERT INTO run_contexts(run_id,chat_id,generation) VALUES('r','p',2)"), /FOREIGN KEY/)
  assert.throws(() => db.exec("INSERT INTO tool_calls(run_id,step,call_key,source,action,state,event_seq) VALUES('bad',1,'c','host','inspect','done',1)"), /FOREIGN KEY/)
  assert.throws(() => db.exec("UPDATE announcement_state SET seen_rev=1"), /invalid announcement transition/)
  assert.throws(() => db.exec("INSERT INTO assets VALUES('bad',hex(zeroblob(32)),'image/png',1,x'01')"), /CHECK/)
  assert.throws(() => db.exec(`INSERT INTO run_contexts(run_id,chat_id,generation,patch_scope)
    VALUES('r','p',1,'[{"op":"delete","path":"a.ts"}]')`), /invalid patch scope/)
  assert.throws(() => db.exec("INSERT INTO endpoints(id,provider,model) VALUES('dup','claude-code','default')"), /UNIQUE/)
}
