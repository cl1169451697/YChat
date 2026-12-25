PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;
CREATE TABLE endpoints(
  id TEXT PRIMARY KEY, provider TEXT NOT NULL
    CHECK(provider IN ('codex','antigravity','gemini-cli','claude-code','api')),
  model TEXT NOT NULL, cli_path TEXT, api_base TEXT, credential_ref TEXT,
  config_rev INTEGER NOT NULL DEFAULT 1 CHECK(config_rev>=1),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  CHECK((provider='api' AND cli_path IS NULL AND api_base IS NOT NULL AND credential_ref IS NOT NULL)
     OR (provider<>'api' AND (cli_path IS NULL OR substr(cli_path,1,1)='/')
         AND api_base IS NULL AND credential_ref IS NULL))
) STRICT;
CREATE UNIQUE INDEX engine_default ON endpoints(provider)
  WHERE provider IN ('codex','antigravity') AND model='default';
INSERT INTO endpoints(id,provider,model) VALUES
  ('00000000-0000-4000-8000-000000000011','codex','default'),
  ('00000000-0000-4000-8000-000000000012','antigravity','default')
ON CONFLICT(provider) WHERE provider IN ('codex','antigravity') AND model='default' DO NOTHING;
CREATE TABLE endpoint_health(
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id), config_rev INTEGER NOT NULL CHECK(config_rev>=1),
  checked_at INTEGER NOT NULL, version TEXT,
  cli TEXT NOT NULL CHECK(cli IN ('unknown','missing','present','unsupported')),
  auth TEXT NOT NULL CHECK(auth IN ('unknown','required','verified')),
  protocol TEXT NOT NULL CHECK(protocol IN ('unknown','ok','failed')),
  capabilities TEXT NOT NULL CHECK(json_valid(capabilities) AND json_type(capabilities)='array'),
  PRIMARY KEY(endpoint_id,config_rev)
) STRICT;
CREATE TABLE contact_groups(
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE CHECK(name_key NOT IN ('','未分组')),
  sort_key INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1)
) STRICT;
CREATE TABLE avatar_assets(
  id TEXT PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)
    AND substr(id,9,1)='-' AND substr(id,14,1)='-' AND substr(id,19,1)='-' AND substr(id,24,1)='-'
    AND length(replace(id,'-',''))=32 AND replace(id,'-','') NOT GLOB '*[^0-9a-f]*'),
  kind TEXT NOT NULL CHECK(kind IN ('preset','picked')), png BLOB,
  CHECK((kind='preset' AND png IS NULL AND id IN
    ('00000000-0000-4000-8000-000000000033','00000000-0000-4000-8000-000000000034'))
    OR (kind='picked' AND png IS NOT NULL AND length(png) BETWEEN 9 AND 524288
        AND substr(png,1,8)=X'89504E470D0A1A0A'))
) STRICT;
INSERT INTO avatar_assets(id,kind) VALUES
  ('00000000-0000-4000-8000-000000000033','preset'),
  ('00000000-0000-4000-8000-000000000034','preset');
CREATE TABLE contacts(
  id TEXT PRIMARY KEY, endpoint_id TEXT NOT NULL REFERENCES endpoints(id),
  group_id TEXT REFERENCES contact_groups(id) ON DELETE RESTRICT,
  display_name TEXT NOT NULL CHECK(length(trim(display_name))>0),
  avatar_asset_id TEXT REFERENCES avatar_assets(id),
  sort_key INTEGER NOT NULL, archived_at INTEGER,
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1)
) STRICT;
CREATE INDEX address_book ON contacts(group_id,sort_key,id) WHERE archived_at IS NULL;
CREATE INDEX by_endpoint ON contacts(endpoint_id);
CREATE TABLE documents(
  id TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES contacts(id),
  kind TEXT NOT NULL CHECK(kind IN ('profile','memory')),
  UNIQUE(contact_id,kind), UNIQUE(contact_id,kind,id)
) STRICT;
CREATE TABLE document_versions(
  doc_id TEXT NOT NULL REFERENCES documents(id), version INTEGER NOT NULL CHECK(version>=1),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64), relative_path TEXT NOT NULL UNIQUE,
  PRIMARY KEY(doc_id,version)
) STRICT;
CREATE TRIGGER immutable_document_version BEFORE UPDATE ON document_versions
  BEGIN SELECT RAISE(ABORT,'immutable document version'); END;
CREATE TABLE personas(
  contact_id TEXT PRIMARY KEY REFERENCES contacts(id),
  profile_kind TEXT NOT NULL DEFAULT 'profile' CHECK(profile_kind='profile'),
  profile_doc TEXT NOT NULL, profile_version INTEGER NOT NULL,
  memory_kind TEXT NOT NULL DEFAULT 'memory' CHECK(memory_kind='memory'),
  memory_doc TEXT NOT NULL, memory_version INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), p2 TEXT CHECK(json_valid(p2) OR p2 IS NULL),
  FOREIGN KEY(contact_id,profile_kind,profile_doc) REFERENCES documents(contact_id,kind,id),
  FOREIGN KEY(contact_id,memory_kind,memory_doc) REFERENCES documents(contact_id,kind,id),
  FOREIGN KEY(profile_doc,profile_version) REFERENCES document_versions(doc_id,version),
  FOREIGN KEY(memory_doc,memory_version) REFERENCES document_versions(doc_id,version)
) STRICT;
CREATE TRIGGER persona_edit BEFORE UPDATE ON personas
WHEN NEW.contact_id<>OLD.contact_id OR NEW.profile_doc<>OLD.profile_doc OR NEW.memory_doc<>OLD.memory_doc
  OR NEW.rev<>OLD.rev+1 OR NOT (
       (NEW.memory_version=OLD.memory_version+1 AND NEW.profile_version=OLD.profile_version)
    OR (NEW.profile_version=OLD.profile_version+1 AND NEW.memory_version=OLD.memory_version))
  OR NOT EXISTS(SELECT 1 FROM contacts c WHERE c.id=OLD.contact_id AND c.archived_at IS NULL)
BEGIN SELECT RAISE(ABORT,'invalid persona edit'); END;
CREATE TABLE workspaces(
  id TEXT PRIMARY KEY, canonical_path TEXT NOT NULL, display_path TEXT NOT NULL,
  physical_key TEXT NOT NULL UNIQUE, grant_ref TEXT NOT NULL,
  binding_rev INTEGER NOT NULL DEFAULT 1 CHECK(binding_rev>=1),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  next_fence INTEGER NOT NULL DEFAULT 1 CHECK(next_fence>=1)
) STRICT;
CREATE TABLE conversations(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('dm','project')), title TEXT NOT NULL,
  dm_contact_id TEXT UNIQUE REFERENCES contacts(id), workspace_id TEXT REFERENCES workspaces(id),
  member_rev INTEGER NOT NULL DEFAULT 1 CHECK(member_rev>=1),
  next_msg_seq INTEGER NOT NULL DEFAULT 1 CHECK(next_msg_seq>=1),
  next_event_seq INTEGER NOT NULL DEFAULT 1 CHECK(next_event_seq>=1),
  last_read_msg_seq INTEGER NOT NULL DEFAULT 0 CHECK(last_read_msg_seq>=0 AND last_read_msg_seq<next_msg_seq),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), p2 TEXT CHECK(json_valid(p2) OR p2 IS NULL),
  CHECK((kind='dm' AND dm_contact_id IS NOT NULL AND workspace_id IS NULL)
     OR (kind='project' AND dm_contact_id IS NULL AND workspace_id IS NOT NULL))
) STRICT;
CREATE INDEX by_root ON conversations(workspace_id);
CREATE TABLE members(
  chat_id TEXT NOT NULL REFERENCES conversations(id), contact_id TEXT NOT NULL REFERENCES contacts(id),
  joined_seq INTEGER NOT NULL CHECK(joined_seq>=1), left_seq INTEGER CHECK(left_seq>=joined_seq),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  PRIMARY KEY(chat_id,contact_id,joined_seq)
) STRICT;
CREATE UNIQUE INDEX one_active_member ON members(chat_id,contact_id) WHERE left_seq IS NULL;
CREATE INDEX membership ON members(contact_id,chat_id) WHERE left_seq IS NULL;
CREATE INDEX member_order ON members(chat_id,joined_seq,contact_id) WHERE left_seq IS NULL;
CREATE VIEW avatar_members AS
  SELECT chat_id,contact_id,slot,member_count FROM (
    SELECT m.chat_id,m.contact_id,
      row_number() OVER (PARTITION BY m.chat_id ORDER BY m.joined_seq,m.contact_id) AS slot,
      count(*) OVER (PARTITION BY m.chat_id) AS member_count
    FROM members m JOIN contacts c ON c.id=m.contact_id
    WHERE m.left_seq IS NULL AND c.archived_at IS NULL
  ) WHERE slot<=9;
CREATE TABLE code_versions(
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  binding_rev INTEGER NOT NULL CHECK(binding_rev>=1),
  files TEXT NOT NULL CHECK(json_valid(files) AND json_type(files)='array')
) STRICT;
CREATE TRIGGER freeze_code BEFORE UPDATE ON code_versions
  BEGIN SELECT RAISE(ABORT,'frozen version'); END;
CREATE TRIGGER keep_code BEFORE DELETE ON code_versions
  BEGIN SELECT RAISE(ABORT,'frozen version'); END;
CREATE TABLE messages(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id),
  msg_seq INTEGER NOT NULL CHECK(msg_seq>=1), client_msg_id TEXT, request_hash TEXT,
  author_contact_id TEXT REFERENCES contacts(id), author_name TEXT NOT NULL, created_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','streaming','complete','failed','cancelled')),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), p2 TEXT CHECK(json_valid(p2) OR p2 IS NULL),
  UNIQUE(chat_id,id), UNIQUE(chat_id,msg_seq), UNIQUE(chat_id,client_msg_id),
  UNIQUE(chat_id,id,author_contact_id), UNIQUE(chat_id,id,msg_seq),
  CHECK((author_contact_id IS NULL AND client_msg_id IS NOT NULL AND request_hash IS NOT NULL AND state='complete')
     OR (author_contact_id IS NOT NULL AND client_msg_id IS NULL AND request_hash IS NULL))
) STRICT;
CREATE TABLE message_parts(
  message_id TEXT NOT NULL REFERENCES messages(id), pos INTEGER NOT NULL CHECK(pos>=0),
  kind TEXT NOT NULL CHECK(kind IN ('text','code','mention')),
  text TEXT, language TEXT, contact_id TEXT REFERENCES contacts(id), PRIMARY KEY(message_id,pos),
  CHECK((kind='mention' AND contact_id IS NOT NULL AND text IS NULL AND language IS NULL)
     OR (kind='text' AND contact_id IS NULL AND text IS NOT NULL AND language IS NULL)
     OR (kind='code' AND contact_id IS NULL AND text IS NOT NULL AND language IS NOT NULL))
) STRICT;
CREATE INDEX mention_targets ON message_parts(contact_id,message_id) WHERE kind='mention';
CREATE VIEW mentions AS SELECT DISTINCT message_id,contact_id FROM message_parts WHERE kind='mention';
CREATE TABLE quote_snapshots(
  message_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, source_message_id TEXT NOT NULL,
  source_msg_seq INTEGER NOT NULL, source_rev INTEGER NOT NULL CHECK(source_rev>=1),
  author_contact_id TEXT REFERENCES contacts(id), author_name TEXT NOT NULL,
  parts TEXT NOT NULL CHECK(json_valid(parts) AND json_type(parts)='array'),
  captured_at INTEGER NOT NULL, code_version_id TEXT REFERENCES code_versions(id),
  CHECK(message_id<>source_message_id),
  FOREIGN KEY(chat_id,message_id) REFERENCES messages(chat_id,id),
  FOREIGN KEY(chat_id,source_message_id,source_msg_seq) REFERENCES messages(chat_id,id,msg_seq)
) STRICT;
CREATE TRIGGER quote_fixed BEFORE UPDATE ON quote_snapshots
  BEGIN SELECT RAISE(ABORT,'frozen quote'); END;
CREATE TRIGGER quote_keep BEFORE DELETE ON quote_snapshots
  BEGIN SELECT RAISE(ABORT,'frozen quote'); END;
CREATE TABLE sessions(
  id TEXT PRIMARY KEY, local_user TEXT NOT NULL, chat_id TEXT NOT NULL, contact_id TEXT NOT NULL,
  joined_seq INTEGER NOT NULL, endpoint_id TEXT NOT NULL REFERENCES endpoints(id),
  config_rev INTEGER NOT NULL CHECK(config_rev>=1), generation INTEGER NOT NULL CHECK(generation>=1),
  native_id TEXT, last_covered_seq INTEGER NOT NULL DEFAULT 0 CHECK(last_covered_seq>=0),
  coverage TEXT NOT NULL CHECK(coverage IN ('none','partial','full')),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  FOREIGN KEY(chat_id,contact_id,joined_seq) REFERENCES members(chat_id,contact_id,joined_seq),
  UNIQUE(local_user,chat_id,contact_id,endpoint_id,generation),
  UNIQUE(chat_id,contact_id,joined_seq,id,generation)
) STRICT;
CREATE TABLE dispatches(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, input_id TEXT NOT NULL, contact_id TEXT NOT NULL,
  joined_seq INTEGER NOT NULL, reply_id TEXT NOT NULL UNIQUE, cut_seq INTEGER NOT NULL CHECK(cut_seq>=0),
  mode TEXT NOT NULL CHECK(mode IN ('read','write')), create_path TEXT,
  persona_rev INTEGER NOT NULL CHECK(persona_rev>=1), member_rev INTEGER NOT NULL CHECK(member_rev>=1),
  workspace_id TEXT REFERENCES workspaces(id), binding_rev INTEGER CHECK(binding_rev>=1),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  CHECK((workspace_id IS NULL)=(binding_rev IS NULL)),
  CHECK((mode='read' AND create_path IS NULL)
     OR (mode='write' AND create_path IS NOT NULL AND workspace_id IS NOT NULL)),
  CHECK(input_id<>reply_id), UNIQUE(chat_id,input_id,contact_id),
  UNIQUE(chat_id,contact_id,joined_seq,id),
  FOREIGN KEY(chat_id,input_id) REFERENCES messages(chat_id,id),
  FOREIGN KEY(chat_id,reply_id,contact_id) REFERENCES messages(chat_id,id,author_contact_id),
  FOREIGN KEY(chat_id,contact_id,joined_seq) REFERENCES members(chat_id,contact_id,joined_seq)
) STRICT;
CREATE TABLE runs(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, contact_id TEXT NOT NULL, joined_seq INTEGER NOT NULL,
  dispatch_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','starting','running','stopping','stop_unverified',
    'reconciling','succeeded','failed','cancelled')),
  last_source_seq INTEGER NOT NULL DEFAULT 0 CHECK(last_source_seq>=0),
  fence INTEGER CHECK(fence>=1), output_version_id TEXT REFERENCES code_versions(id),
  error TEXT, rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), p2 TEXT CHECK(json_valid(p2) OR p2 IS NULL),
  UNIQUE(chat_id,id,generation), UNIQUE(id,fence),
  FOREIGN KEY(chat_id,contact_id,joined_seq,dispatch_id)
    REFERENCES dispatches(chat_id,contact_id,joined_seq,id),
  FOREIGN KEY(chat_id,contact_id,joined_seq,session_id,generation)
    REFERENCES sessions(chat_id,contact_id,joined_seq,id,generation)
) STRICT;
CREATE INDEX run_activity ON runs(chat_id,state);
CREATE INDEX live_run_summary ON runs(chat_id,state,error)
  WHERE state NOT IN ('succeeded','failed','cancelled');
CREATE VIEW run_summary AS
  SELECT chat_id,count(*) AS active_run_count,
    max(CASE WHEN state='stop_unverified'
      OR (state='reconciling' AND error='STOP_UNVERIFIED') THEN 1 ELSE 0 END) AS has_stop_unverified
  FROM runs WHERE state NOT IN ('succeeded','failed','cancelled') GROUP BY chat_id;
CREATE TABLE outbox(
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  stage TEXT NOT NULL CHECK(stage IN ('ready','sending','acked','unknown','closed')),
  receipt TEXT, pack TEXT CHECK(pack IS NULL OR json_valid(pack)),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1)
) STRICT;
CREATE TABLE events(
  chat_id TEXT NOT NULL REFERENCES conversations(id), event_seq INTEGER NOT NULL CHECK(event_seq>=1),
  v INTEGER NOT NULL CHECK(v=1), run_id TEXT, generation INTEGER, source_seq INTEGER,
  kind TEXT NOT NULL CHECK(kind IN ('chat.changed','run.state','reply.delta','run.finished')),
  payload TEXT NOT NULL CHECK(json_valid(payload)), at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,event_seq), UNIQUE(run_id,generation,source_seq),
  FOREIGN KEY(chat_id,run_id,generation) REFERENCES runs(chat_id,id,generation),
  CHECK((kind='chat.changed' AND run_id IS NULL AND generation IS NULL AND source_seq IS NULL)
     OR (kind<>'chat.changed' AND run_id IS NOT NULL AND generation IS NOT NULL
         AND source_seq IS NOT NULL AND source_seq>=1))
) STRICT;
CREATE TABLE leases(
  ticket INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id), mode TEXT NOT NULL CHECK(mode IN ('read','write')),
  status TEXT NOT NULL CHECK(status IN ('waiting','held','blocked','released')),
  fence INTEGER CHECK(fence>=1), rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  UNIQUE(workspace_id,fence), FOREIGN KEY(run_id,fence) REFERENCES runs(id,fence),
  CHECK((status='waiting' AND fence IS NULL) OR status='released'
     OR (status IN ('held','blocked') AND fence IS NOT NULL))
) STRICT;
CREATE INDEX lock_queue ON leases(workspace_id,status,ticket);
CREATE VIEW bound_roots AS
  SELECT w.id FROM workspaces w WHERE EXISTS(
    SELECT 1 FROM conversations c WHERE c.kind='project' AND c.workspace_id=w.id
  );
CREATE VIEW root_locks AS
  SELECT b.id AS workspace_id,
    CASE max(CASE WHEN l.status='blocked' THEN 3 WHEN l.mode='write' THEN 2
                  WHEN l.mode='read' THEN 1 ELSE 0 END)
      WHEN 3 THEN 'blocked' WHEN 2 THEN 'writing' WHEN 1 THEN 'reading' ELSE 'idle' END AS lock_state
  FROM bound_roots b LEFT JOIN leases l
    ON l.workspace_id=b.id AND l.status IN ('held','blocked') GROUP BY b.id;
CREATE UNIQUE INDEX single_writer ON leases(workspace_id)
  WHERE mode='write' AND status IN ('held','blocked');
CREATE TRIGGER admit_queued_only BEFORE INSERT ON leases
WHEN NEW.status<>'waiting' OR NOT EXISTS(
  SELECT 1 FROM runs r JOIN dispatches d ON d.id=r.dispatch_id
  WHERE r.id=NEW.run_id AND d.workspace_id=NEW.workspace_id AND d.mode=NEW.mode
    AND r.state='queued'
)
BEGIN SELECT RAISE(ABORT,'invalid lease request'); END;
CREATE TRIGGER lease_transition BEFORE UPDATE ON leases
WHEN NEW.ticket<>OLD.ticket OR NEW.run_id<>OLD.run_id OR NEW.mode<>OLD.mode
  OR NEW.workspace_id<>OLD.workspace_id OR (OLD.fence IS NOT NULL AND NEW.fence IS NOT OLD.fence)
  OR NOT ((OLD.status='waiting' AND NEW.status IN ('held','released'))
       OR (OLD.status='held' AND NEW.status IN ('blocked','released'))
       OR (OLD.status='blocked' AND NEW.status='released'))
BEGIN SELECT RAISE(ABORT,'invalid lease transition'); END;
CREATE TRIGGER exclusive_root BEFORE UPDATE OF status ON leases WHEN NEW.status='held'
BEGIN
  SELECT CASE WHEN OLD.status<>'waiting' OR EXISTS(
    SELECT 1 FROM leases l WHERE l.workspace_id=NEW.workspace_id AND l.ticket<>NEW.ticket AND (
      l.status='blocked' OR (l.status='held' AND (l.mode='write' OR NEW.mode='write'))
      OR (l.status='waiting' AND l.ticket<NEW.ticket AND (l.mode='write' OR NEW.mode='write'))
    )) THEN RAISE(ABORT,'LOCK_CONFLICT') END;
END;
CREATE TABLE write_intents(
  run_id TEXT PRIMARY KEY, fence INTEGER NOT NULL, path TEXT NOT NULL,
  base_version_id TEXT NOT NULL REFERENCES code_versions(id), before_absent INTEGER NOT NULL CHECK(before_absent=1),
  candidate_sha256 TEXT NOT NULL CHECK(length(candidate_sha256)=64),
  stage TEXT NOT NULL CHECK(stage IN ('prepared','applied','aborted','unknown')),
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1),
  FOREIGN KEY(run_id,fence) REFERENCES runs(id,fence)
) STRICT;
CREATE TRIGGER write_guard BEFORE INSERT ON write_intents
WHEN NEW.stage<>'prepared' OR NOT EXISTS(
  SELECT 1 FROM leases l JOIN runs r ON r.id=l.run_id
    JOIN dispatches d ON d.id=r.dispatch_id JOIN workspaces w ON w.id=l.workspace_id
    JOIN code_versions b ON b.id=NEW.base_version_id
  WHERE l.run_id=NEW.run_id AND l.fence=NEW.fence AND l.mode='write' AND l.status='held'
    AND r.state='running' AND d.create_path=NEW.path AND b.workspace_id=w.id
    AND b.binding_rev=w.binding_rev AND d.binding_rev=w.binding_rev
)
BEGIN SELECT RAISE(ABORT,'write not authorized'); END;
PRAGMA user_version=1;
COMMIT;
