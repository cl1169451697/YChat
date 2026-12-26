import type { SqliteDriver } from './sqlite-driver'

// Private indexes and recovery metadata. The v1 migration, public projections
// and reserved P2 columns stay unchanged.
const metadata = `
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
  CREATE TABLE IF NOT EXISTS diff_details(
    patch_id TEXT NOT NULL, pos INTEGER NOT NULL, spans TEXT, digest TEXT,
    PRIMARY KEY(patch_id,pos), FOREIGN KEY(patch_id,pos) REFERENCES patch_files(patch_id,pos)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_version_times(
    doc_id TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(doc_id,version), FOREIGN KEY(doc_id,version) REFERENCES document_versions(doc_id,version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_archives(
    doc_id TEXT NOT NULL, name TEXT NOT NULL, updated_at INTEGER, installation INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(doc_id,name)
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
`

export function ensureRuntimeSchema(db: SqliteDriver) {
  db.exec(metadata)
  // Private v2/v3 libraries already have this table. Keep the original
  // endpoint_health row shape and its JSON capability array unchanged.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('endpoint_evidence') WHERE name='probe_issue'").get())
    db.exec(`ALTER TABLE endpoint_evidence ADD COLUMN probe_issue TEXT
      CHECK(probe_issue IN ('PROBE_TIMEOUT','unsafe_executable','handshake_failed','NOT_INSTALLED','AUTH_REQUIRED'))`)
}
