-- Phase 2. The migration runner owns BEGIN IMMEDIATE and verifies the old library before COMMIT.
CREATE UNIQUE INDEX claude_default ON endpoints(provider)
  WHERE provider='claude-code' AND model='default';

CREATE TABLE IF NOT EXISTS chat_files(
  chat_id TEXT NOT NULL REFERENCES conversations(id),
  kind TEXT NOT NULL CHECK(kind IN ('announcement','quote')),
  doc_id TEXT NOT NULL, version INTEGER NOT NULL, sha256 TEXT NOT NULL,
  relative_path TEXT NOT NULL UNIQUE, PRIMARY KEY(chat_id,kind,doc_id,version)
) STRICT;
CREATE UNIQUE INDEX one_announcement_version ON chat_files(chat_id,version)
  WHERE kind='announcement';
CREATE TRIGGER announcement_chain BEFORE INSERT ON chat_files WHEN NEW.kind='announcement'
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM conversations WHERE id=NEW.chat_id AND kind='project')
    OR NEW.version<>(SELECT coalesce(max(version),0)+1 FROM chat_files
      WHERE chat_id=NEW.chat_id AND kind='announcement')
    OR EXISTS(SELECT 1 FROM chat_files WHERE chat_id=NEW.chat_id
      AND kind='announcement' AND doc_id<>NEW.doc_id)
    THEN RAISE(ABORT,'announcement conflict') END;
END;

CREATE TABLE announcement_state(
  chat_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'announcement' CHECK(kind='announcement'),
  doc_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1),
  updated_at INTEGER CHECK(updated_at>=0), seen_rev INTEGER NOT NULL CHECK(seen_rev BETWEEN 0 AND version),
  FOREIGN KEY(chat_id,kind,doc_id,version) REFERENCES chat_files(chat_id,kind,doc_id,version)
) STRICT;
CREATE TRIGGER announcement_initial BEFORE INSERT ON announcement_state
WHEN NOT EXISTS(SELECT 1 FROM conversations WHERE id=NEW.chat_id AND kind='project')
  OR NEW.version<>(SELECT max(version) FROM chat_files WHERE chat_id=NEW.chat_id AND kind='announcement')
  OR EXISTS(SELECT 1 FROM chat_files WHERE chat_id=NEW.chat_id AND kind='announcement' AND doc_id<>NEW.doc_id)
BEGIN SELECT RAISE(ABORT,'invalid announcement state'); END;
INSERT INTO announcement_state(chat_id,doc_id,version,seen_rev)
  SELECT chat_id,doc_id,max(version),max(version) FROM chat_files
  WHERE kind='announcement' GROUP BY chat_id,doc_id;
CREATE TRIGGER announcement_advance BEFORE UPDATE ON announcement_state
WHEN NEW.chat_id<>OLD.chat_id OR NEW.doc_id<>OLD.doc_id OR NEW.seen_rev<OLD.seen_rev
  OR NEW.version NOT IN (OLD.version,OLD.version+1)
  OR NEW.version<>(SELECT max(version) FROM chat_files WHERE chat_id=NEW.chat_id AND kind='announcement')
  OR (NEW.version=OLD.version AND NEW.updated_at IS NOT OLD.updated_at)
  OR (NEW.version<>OLD.version AND NEW.updated_at IS NULL)
  OR (NEW.seen_rev<>OLD.seen_rev AND NEW.seen_rev<>NEW.version)
BEGIN SELECT RAISE(ABORT,'invalid announcement transition'); END;

CREATE TABLE run_contexts(
  run_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  ann_kind TEXT NOT NULL DEFAULT 'announcement' CHECK(ann_kind='announcement'),
  ann_doc TEXT, ann_version INTEGER, ann_hash TEXT,
  patch_scope TEXT CHECK(patch_scope IS NULL OR
    (json_valid(patch_scope) AND json_type(patch_scope)='array' AND json_array_length(patch_scope) BETWEEN 1 AND 8)),
  baseline_hash TEXT CHECK(baseline_hash IS NULL OR length(baseline_hash)=64),
  CHECK((ann_doc IS NULL AND ann_version IS NULL AND ann_hash IS NULL) OR
    (ann_doc IS NOT NULL AND ann_version IS NOT NULL AND ann_version>=1
     AND ann_hash IS NOT NULL AND length(ann_hash)=64)),
  FOREIGN KEY(chat_id,run_id,generation) REFERENCES runs(chat_id,id,generation),
  FOREIGN KEY(chat_id,ann_kind,ann_doc,ann_version) REFERENCES chat_files(chat_id,kind,doc_id,version)
) STRICT;
-- Reject out-of-scope operations even if a malformed list bypasses IPC.
CREATE TRIGGER scope_guard BEFORE INSERT ON run_contexts
WHEN NEW.patch_scope IS NOT NULL AND EXISTS (
  SELECT 1 FROM json_each(NEW.patch_scope) AS item
  WHERE item.type<>'object' OR json_extract(item.value,'$.op') IS NULL
    OR json_extract(item.value,'$.op') NOT IN ('create','modify')
    OR json_type(item.value,'$.path') IS NOT 'text' OR length(json_extract(item.value,'$.path'))=0
    OR (SELECT count(*) FROM json_each(item.value))<>2)
BEGIN SELECT RAISE(ABORT,'invalid patch scope'); END;
CREATE TRIGGER run_context_fixed BEFORE UPDATE ON run_contexts
WHEN NEW.run_id<>OLD.run_id OR NEW.chat_id<>OLD.chat_id OR NEW.generation<>OLD.generation
  OR NEW.ann_doc IS NOT OLD.ann_doc OR NEW.ann_version IS NOT OLD.ann_version
  OR NEW.ann_hash IS NOT OLD.ann_hash OR NEW.patch_scope IS NOT OLD.patch_scope
  OR (OLD.baseline_hash IS NOT NULL AND NEW.baseline_hash IS NOT OLD.baseline_hash)
BEGIN SELECT RAISE(ABORT,'immutable run context'); END;

CREATE TABLE assets(
  id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  mime TEXT NOT NULL CHECK(mime IN ('image/png','text/plain')),
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 524288), content BLOB NOT NULL,
  CHECK(length(content)=bytes AND ((mime='text/plain' AND bytes<=65536)
    OR (mime='image/png' AND substr(content,1,8)=X'89504E470D0A1A0A')))
) STRICT;
CREATE TRIGGER asset_fixed BEFORE UPDATE ON assets
BEGIN SELECT RAISE(ABORT,'immutable asset'); END;

CREATE TABLE message_attachments(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, message_id TEXT NOT NULL,
  pos INTEGER NOT NULL CHECK(pos BETWEEN 0 AND 3), asset_id TEXT NOT NULL REFERENCES assets(id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 96),
  group_file_id TEXT, group_rev INTEGER, source_id TEXT, binding_rev INTEGER CHECK(binding_rev>=1),
  CHECK(group_file_id IS NULL OR source_id IS NULL),
  FOREIGN KEY(chat_id,source_id) REFERENCES message_attachments(chat_id,id),
  CHECK((group_file_id IS NULL AND group_rev IS NULL) OR
    (group_file_id IS NOT NULL AND group_rev IS NOT NULL AND group_rev>=1)),
  UNIQUE(chat_id,id), UNIQUE(message_id,pos),
  FOREIGN KEY(chat_id,message_id) REFERENCES messages(chat_id,id),
  FOREIGN KEY(chat_id,group_file_id) REFERENCES group_files(chat_id,id)
) STRICT;
CREATE INDEX asset_usage ON message_attachments(asset_id);
CREATE TABLE group_files(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, attachment_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, removed_at INTEGER, rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  UNIQUE(chat_id,id), FOREIGN KEY(chat_id,attachment_id) REFERENCES message_attachments(chat_id,id)
) STRICT;
CREATE UNIQUE INDEX group_source ON group_files(chat_id,attachment_id) WHERE removed_at IS NULL;
CREATE INDEX group_page ON group_files(chat_id,created_at DESC,id DESC) WHERE removed_at IS NULL;
CREATE TRIGGER group_origin BEFORE INSERT ON group_files
WHEN NOT EXISTS(SELECT 1 FROM message_attachments a JOIN conversations c ON c.id=a.chat_id
  JOIN messages m ON m.id=a.message_id WHERE a.id=NEW.attachment_id AND a.chat_id=NEW.chat_id
    AND c.kind='project' AND a.group_file_id IS NULL AND a.source_id IS NULL
    AND a.binding_rev=(SELECT binding_rev FROM workspaces WHERE id=c.workspace_id)
    AND m.author_contact_id IS NULL AND m.state='complete')
BEGIN SELECT RAISE(ABORT,'invalid group source'); END;
CREATE TRIGGER attachment_origin BEFORE INSERT ON message_attachments
WHEN NOT EXISTS(SELECT 1 FROM messages WHERE chat_id=NEW.chat_id AND id=NEW.message_id
  AND author_contact_id IS NULL AND state='complete')
  OR NOT EXISTS(SELECT 1 FROM conversations c LEFT JOIN workspaces w ON w.id=c.workspace_id
    WHERE c.id=NEW.chat_id AND w.binding_rev IS NEW.binding_rev)
  OR (NEW.source_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM message_attachments a JOIN quote_snapshots q
      ON q.chat_id=a.chat_id AND q.source_message_id=a.message_id
    WHERE a.id=NEW.source_id AND a.chat_id=NEW.chat_id AND q.message_id=NEW.message_id
      AND a.source_id IS NULL AND a.group_file_id IS NULL AND a.message_id<>NEW.message_id
      AND a.binding_rev IS NEW.binding_rev
      AND a.asset_id=NEW.asset_id AND a.name=NEW.name))
  OR (NEW.group_file_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM group_files g JOIN message_attachments a ON a.id=g.attachment_id
    WHERE g.id=NEW.group_file_id AND g.chat_id=NEW.chat_id AND g.removed_at IS NULL
      AND g.rev=NEW.group_rev AND a.binding_rev=NEW.binding_rev
      AND a.asset_id=NEW.asset_id AND a.name=NEW.name))
BEGIN SELECT RAISE(ABORT,'invalid attachment'); END;
CREATE TRIGGER attachment_fixed BEFORE UPDATE ON message_attachments
BEGIN SELECT RAISE(ABORT,'immutable attachment'); END;

CREATE TABLE tool_calls(
  run_id TEXT NOT NULL REFERENCES run_contexts(run_id), step INTEGER NOT NULL CHECK(step>=1),
  call_key TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('driver','host')),
  action TEXT NOT NULL CHECK(action IN ('prepare','inspect','generate','review','publish','restricted')),
  state TEXT NOT NULL CHECK(state IN ('running','done','failed','denied','interrupted')),
  file_count INTEGER CHECK(file_count BETWEEN 0 AND 8), rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  event_seq INTEGER NOT NULL CHECK(event_seq>=1),
  duration_ms INTEGER CHECK(duration_ms IS NULL OR (duration_ms>=0 AND state<>'running')),
  PRIMARY KEY(run_id,step), UNIQUE(run_id,call_key)
) STRICT;
CREATE TABLE diff_summaries(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES run_contexts(run_id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id), binding_rev INTEGER NOT NULL CHECK(binding_rev>=1),
  fence INTEGER NOT NULL CHECK(fence>=1), baseline_id TEXT NOT NULL REFERENCES code_versions(id),
  all_files_hash TEXT NOT NULL CHECK(length(all_files_hash)=64),
  stage TEXT NOT NULL CHECK(stage IN ('proposed','prepared','applying','applied','declined',
    'aborted','blocked','rolling_back','rolled_back','drifted')),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  FOREIGN KEY(run_id,fence) REFERENCES runs(id,fence), UNIQUE(id,workspace_id)
) STRICT;
CREATE INDEX diff_root ON diff_summaries(workspace_id,stage,fence);
CREATE TRIGGER patch_guard BEFORE INSERT ON diff_summaries
WHEN NEW.stage<>'proposed' OR NOT EXISTS(
  SELECT 1 FROM run_contexts x JOIN runs r ON r.id=x.run_id JOIN dispatches d ON d.id=r.dispatch_id
    JOIN leases l ON l.run_id=r.id JOIN workspaces w ON w.id=l.workspace_id
    JOIN code_versions b ON b.id=NEW.baseline_id
  WHERE r.id=NEW.run_id AND r.state='running' AND r.fence=NEW.fence AND l.fence=r.fence
    AND l.status='held' AND l.mode='write' AND d.mode='write' AND d.create_path=':patch:v3:'
    AND x.patch_scope IS NOT NULL AND x.baseline_hash IS NOT NULL
    AND w.id=NEW.workspace_id AND d.workspace_id=w.id AND b.workspace_id=w.id
    AND w.binding_rev=NEW.binding_rev AND d.binding_rev=w.binding_rev AND b.binding_rev=w.binding_rev)
BEGIN SELECT RAISE(ABORT,'patch not authorized'); END;
CREATE TRIGGER no_legacy_intent BEFORE INSERT ON write_intents
WHEN EXISTS(SELECT 1 FROM run_contexts WHERE run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'legacy intent disabled'); END;
CREATE TABLE patch_files(
  patch_id TEXT NOT NULL REFERENCES diff_summaries(id), pos INTEGER NOT NULL CHECK(pos BETWEEN 0 AND 7),
  path TEXT NOT NULL, path_key TEXT NOT NULL, op TEXT NOT NULL CHECK(op IN ('create','modify')),
  before_id TEXT UNIQUE, before_hash TEXT, before_meta TEXT,
  candidate_id TEXT NOT NULL UNIQUE, candidate_hash TEXT NOT NULL CHECK(length(candidate_hash)=64),
  after_hash TEXT, after_meta TEXT, added INTEGER NOT NULL CHECK(added>=0), deleted INTEGER NOT NULL CHECK(deleted>=0),
  PRIMARY KEY(patch_id,pos), UNIQUE(patch_id,path_key),
  CHECK((op='create' AND before_id IS NULL AND before_hash IS NULL AND before_meta IS NULL) OR
    (op='modify' AND before_id IS NOT NULL AND before_hash IS NOT NULL AND length(before_hash)=64
      AND before_meta IS NOT NULL AND json_valid(before_meta))),
  CHECK((after_hash IS NULL AND after_meta IS NULL) OR
    (after_hash IS NOT NULL AND after_hash=candidate_hash AND after_meta IS NOT NULL AND json_valid(after_meta)))
) STRICT;
CREATE INDEX changed_path ON patch_files(path_key,patch_id);
CREATE TRIGGER patch_file_fixed BEFORE UPDATE ON patch_files
WHEN NEW.patch_id<>OLD.patch_id OR NEW.pos<>OLD.pos OR NEW.path<>OLD.path OR NEW.path_key<>OLD.path_key
  OR NEW.op<>OLD.op OR NEW.before_id IS NOT OLD.before_id OR NEW.before_hash IS NOT OLD.before_hash
  OR NEW.before_meta IS NOT OLD.before_meta OR NEW.candidate_id<>OLD.candidate_id
  OR NEW.candidate_hash<>OLD.candidate_hash OR NEW.added<>OLD.added OR NEW.deleted<>OLD.deleted
  OR OLD.after_hash IS NOT NULL OR NEW.after_hash IS NULL
BEGIN SELECT RAISE(ABORT,'immutable patch file'); END;

CREATE TABLE rollbacks(
  id TEXT PRIMARY KEY, patch_id TEXT NOT NULL, workspace_id TEXT NOT NULL, fence INTEGER NOT NULL CHECK(fence>=1),
  stage TEXT NOT NULL CHECK(stage IN ('checking','prechecked','prepared','applying','blocked','declined','refused','rolled_back')),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), created_at INTEGER NOT NULL, UNIQUE(workspace_id,fence),
  FOREIGN KEY(patch_id,workspace_id) REFERENCES diff_summaries(id,workspace_id), UNIQUE(patch_id,id)
) STRICT;
CREATE UNIQUE INDEX maintenance_writer ON rollbacks(workspace_id)
  WHERE stage IN ('checking','prepared','applying','blocked');
CREATE UNIQUE INDEX once_reverted ON rollbacks(patch_id) WHERE stage='rolled_back';
CREATE TRIGGER rollback_guard BEFORE INSERT ON rollbacks
WHEN NEW.stage<>'checking' OR NOT EXISTS(
    SELECT 1 FROM diff_summaries d JOIN runs r ON r.id=d.run_id JOIN workspaces w ON w.id=d.workspace_id
    WHERE d.id=NEW.patch_id AND d.workspace_id=NEW.workspace_id AND d.stage='applied'
      AND r.state='succeeded' AND r.output_version_id IS NOT NULL AND d.binding_rev=w.binding_rev
      AND w.next_fence=NEW.fence+1 AND NEW.fence>d.fence)
  OR EXISTS(SELECT 1 FROM leases WHERE workspace_id=NEW.workspace_id
    AND (status<>'released' OR fence=NEW.fence))
  OR EXISTS(SELECT 1 FROM diff_summaries WHERE workspace_id=NEW.workspace_id AND stage='blocked')
  OR EXISTS(SELECT 1 FROM rollbacks WHERE patch_id=NEW.patch_id AND stage='rolled_back')
BEGIN SELECT RAISE(ABORT,'LOCK_CONFLICT'); END;
CREATE TRIGGER rollback_transition BEFORE UPDATE ON rollbacks
WHEN NEW.id<>OLD.id OR NEW.workspace_id<>OLD.workspace_id OR NEW.patch_id<>OLD.patch_id
  OR NEW.fence<>OLD.fence OR NEW.rev<>OLD.rev+1 OR NOT (
    (OLD.stage='checking' AND NEW.stage IN ('prechecked','prepared','declined','refused','blocked')) OR
    (OLD.stage='prepared' AND NEW.stage IN ('applying','refused','blocked')) OR
    (OLD.stage='applying' AND NEW.stage IN ('rolled_back','blocked')))
BEGIN SELECT RAISE(ABORT,'invalid rollback transition'); END;
CREATE TRIGGER maintenance_guard BEFORE UPDATE OF status ON leases
WHEN NEW.status='held' AND (
  EXISTS(SELECT 1 FROM rollbacks WHERE workspace_id=NEW.workspace_id
    AND (stage IN ('checking','prepared','applying','blocked') OR fence=NEW.fence))
  OR EXISTS(SELECT 1 FROM diff_summaries WHERE workspace_id=NEW.workspace_id AND stage='blocked'))
BEGIN SELECT RAISE(ABORT,'LOCK_CONFLICT'); END;
DROP VIEW root_locks;
CREATE VIEW root_locks AS
  WITH locks(workspace_id,priority) AS (
    SELECT workspace_id,CASE WHEN status='blocked' THEN 3 WHEN mode='write' THEN 2 ELSE 1 END
      FROM leases WHERE status IN ('held','blocked')
    UNION ALL SELECT workspace_id,CASE WHEN stage='blocked' THEN 3 ELSE 2 END
      FROM rollbacks WHERE stage IN ('checking','prepared','applying','blocked')
    UNION ALL SELECT workspace_id,3 FROM diff_summaries WHERE stage='blocked'
  )
  SELECT b.id AS workspace_id,CASE max(l.priority) WHEN 3 THEN 'blocked' WHEN 2 THEN 'writing'
    WHEN 1 THEN 'reading' ELSE 'idle' END AS lock_state
  FROM bound_roots b LEFT JOIN locks l ON l.workspace_id=b.id GROUP BY b.id;

CREATE TABLE change_log(
  seq INTEGER PRIMARY KEY, patch_id TEXT NOT NULL REFERENCES diff_summaries(id),
  rollback_id TEXT, pos INTEGER, at INTEGER NOT NULL, local_user TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('proposed','approved','declined','refused','prechecked','prepared',
    'before_step','after_step','applied','blocked','rolled_back')),
  evidence TEXT NOT NULL CHECK(json_valid(evidence) AND json_type(evidence)='object'),
  FOREIGN KEY(patch_id,rollback_id) REFERENCES rollbacks(patch_id,id),
  FOREIGN KEY(patch_id,pos) REFERENCES patch_files(patch_id,pos),
  CHECK((phase IN ('before_step','after_step'))=(pos IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX one_step_fact ON change_log(patch_id,ifnull(rollback_id,''),pos,phase)
  WHERE pos IS NOT NULL;
CREATE TRIGGER change_log_fixed BEFORE UPDATE ON change_log
BEGIN SELECT RAISE(ABORT,'append only'); END;
CREATE TRIGGER change_log_keep BEFORE DELETE ON change_log
BEGIN SELECT RAISE(ABORT,'append only'); END;

CREATE TABLE memory_suggestions(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES run_contexts(run_id),
  persona_rev INTEGER NOT NULL CHECK(persona_rev>=1),
  preference TEXT NOT NULL CHECK(preference IN ('zh','en','brief','detailed')),
  stage TEXT NOT NULL CHECK(stage IN ('pending','accepted','dismissed','expired')),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), expires_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER suggestion_decision BEFORE UPDATE ON memory_suggestions
WHEN OLD.stage<>'pending' OR NEW.stage='pending' OR NEW.rev<>OLD.rev+1
  OR OLD.id<>NEW.id OR OLD.run_id<>NEW.run_id OR OLD.persona_rev<>NEW.persona_rev
  OR OLD.preference<>NEW.preference OR OLD.expires_at<>NEW.expires_at
BEGIN SELECT RAISE(ABORT,'invalid suggestion decision'); END;
CREATE TABLE memory_resolutions(
  id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'memory' CHECK(kind='memory'),
  doc_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=2), at INTEGER NOT NULL,
  choice TEXT NOT NULL CHECK(choice IN ('keep','external','merge')),
  archive_id TEXT NOT NULL, backup_id TEXT NOT NULL, fingerprint TEXT NOT NULL CHECK(json_valid(fingerprint)),
  stage TEXT NOT NULL CHECK(stage IN ('pending','installed','conflict')),
  UNIQUE(doc_id,version), FOREIGN KEY(contact_id,kind,doc_id) REFERENCES documents(contact_id,kind,id),
  FOREIGN KEY(doc_id,version) REFERENCES document_versions(doc_id,version)
) STRICT;
CREATE TABLE stop_reviews(
  seq INTEGER PRIMARY KEY, attempt_id TEXT NOT NULL, at INTEGER NOT NULL, local_user TEXT NOT NULL,
  chat_id TEXT NOT NULL, run_id TEXT NOT NULL, generation INTEGER NOT NULL,
  workspace_id TEXT REFERENCES workspaces(id), fence INTEGER,
  phase TEXT NOT NULL CHECK(phase IN ('started','checked','declined','expired','refused','manual_attestation','released')),
  evidence TEXT NOT NULL CHECK(json_valid(evidence) AND json_type(evidence)='object'),
  FOREIGN KEY(chat_id,run_id,generation) REFERENCES runs(chat_id,id,generation),
  FOREIGN KEY(run_id,fence) REFERENCES runs(id,fence),
  CHECK((workspace_id IS NULL)=(fence IS NULL)), UNIQUE(attempt_id,phase)
) STRICT;
CREATE UNIQUE INDEX manual_release_once ON stop_reviews(run_id) WHERE phase='released';
CREATE TRIGGER stop_review_target BEFORE INSERT ON stop_reviews
WHEN EXISTS(SELECT 1 FROM runs r JOIN dispatches d ON d.id=r.dispatch_id
  WHERE r.id=NEW.run_id AND r.chat_id=NEW.chat_id AND r.generation=NEW.generation
    AND (d.workspace_id IS NOT NEW.workspace_id OR r.fence IS NOT NEW.fence))
  OR EXISTS(SELECT 1 FROM stop_reviews s WHERE s.attempt_id=NEW.attempt_id
    AND (s.local_user<>NEW.local_user OR s.run_id<>NEW.run_id OR s.generation<>NEW.generation
      OR s.chat_id<>NEW.chat_id OR s.workspace_id IS NOT NEW.workspace_id OR s.fence IS NOT NEW.fence))
BEGIN SELECT RAISE(ABORT,'invalid review target'); END;
CREATE TRIGGER stop_review_gate BEFORE INSERT ON stop_reviews
WHEN NEW.phase IN ('checked','manual_attestation','released')
  AND EXISTS(SELECT 1 FROM runs WHERE id=NEW.run_id AND chat_id=NEW.chat_id AND generation=NEW.generation)
  AND (NOT EXISTS(SELECT 1 FROM stop_reviews s WHERE s.attempt_id=NEW.attempt_id
    AND s.phase=CASE NEW.phase WHEN 'released' THEN 'manual_attestation' WHEN 'checked' THEN 'started' ELSE 'checked' END)
    OR EXISTS(SELECT 1 FROM stop_reviews s WHERE s.attempt_id=NEW.attempt_id
      AND s.phase IN ('declined','expired','refused')))
BEGIN SELECT RAISE(ABORT,'invalid review sequence'); END;
CREATE TRIGGER stop_review_fixed BEFORE UPDATE ON stop_reviews
BEGIN SELECT RAISE(ABORT,'append only'); END;
CREATE TRIGGER stop_review_keep BEFORE DELETE ON stop_reviews
BEGIN SELECT RAISE(ABORT,'append only'); END;
PRAGMA user_version=3;
