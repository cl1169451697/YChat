-- Frozen runtime tables from c1ed53d (storage/store.ts, runner/recovery.ts).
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

CREATE TABLE IF NOT EXISTS exit_proofs(
  run_id TEXT PRIMARY KEY REFERENCES runs(id), generation INTEGER NOT NULL,
  requested TEXT NOT NULL CHECK(requested IN ('succeeded','failed','cancelled')),
  delivery TEXT NOT NULL, error TEXT, recorded_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS shutdown_audits(
  run_id TEXT PRIMARY KEY REFERENCES runs(id), generation INTEGER NOT NULL,
  evidence TEXT NOT NULL CHECK(json_valid(evidence))
) STRICT;
