# YChat 共享契约 v1.1

这里保留最初的类型、建表语句和两次消息发送示例，供兼容性测试使用。当前接口见 [共享类型](../../src/shared/contracts/)，数据库升级见 [迁移脚本](../../src/main/storage/schema/)。

## 1. 领域类型

```ts
export type Id = string
export type Ms = number
export type Rev = number
export type Sha256 = string // 小写 hex，文件按原字节计算
export type Mode = "read" | "write"
export type Engine = "codex" | "antigravity"
export type Provider = Engine | "gemini-cli" | "claude-code" | "api" // 后三者预留
type Target =
  | {provider: Exclude<Provider,"api">; cliPath:string|null; apiBase:null; credentialRef:null}
  | {provider:"api"; cliPath:null; apiBase:string; credentialRef:Id}
export type ModelEndpoint = Target & {
  id:Id; model:string; configRev:Rev; rev:Rev
}
export type EndpointHealth = {
  endpointId:Id; configRev:Rev; checkedAt:Ms|null; version:string|null
  cli:"unknown"|"missing"|"present"|"unsupported"
  auth:"unknown"|"required"|"verified"
  protocol:"unknown"|"ok"|"failed"
  capabilities:("stream"|"cancel"|"resume"|"read"|"write")[]
}
export type ContactGroup = {id:Id; name:string; nameKey:string; sortKey:number; rev:Rev}
export type Contact = {
  id:Id; endpointId:Id; groupId:Id|null; displayName:string
  avatarAssetId:Id|null; sortKey:number; archivedAt:Ms|null; rev:Rev
}
export type DocPin = {docId:Id; version:number; sha256:Sha256}
export type Persona = {
  contactId:Id; profile:DocPin; memory:DocPin; rev:Rev
  p2?:{autoMemory:boolean}
}
export type Workspace = {
  id:Id; canonicalPath:string; displayPath:string; physicalKey:string
  grantRef:Id; bindingRev:Rev; rev:Rev
}
type Binding = {kind:"dm"; dmContactId:Id; workspaceId:null}
             | {kind:"project"; dmContactId:null; workspaceId:Id}
export type Conversation = Binding & {
  id:Id; title:string; memberRev:Rev; rev:Rev
  nextMsgSeq:number; nextEventSeq:number; lastReadMsgSeq:number
  p2?:{announcement:DocPin|null; fileIds:Id[]}
}
export type Member = {
  chatId:Id; contactId:Id; joinedSeq:number; leftSeq:number|null; rev:Rev
}
export type MessagePart =
  | {kind:"text"; text:string}
  | {kind:"mention"; contactId:Id}
  | {kind:"code"; language:string; text:string}
type P2Part = {kind:"attachment"; fileId:Id; index:number}
export type QuoteSnapshot = {
  sourceMessageId:Id; sourceMsgSeq:number; sourceRev:Rev
  authorContactId:Id|null; authorName:string; parts:MessagePart[]
  capturedAt:Ms; codeVersionId:Id|null
}
export type Message = {
  id:Id; chatId:Id; msgSeq:number; clientMsgId:Id|null
  authorContactId:Id|null; authorName:string; createdAt:Ms; rev:Rev
  state:"pending"|"streaming"|"complete"|"failed"|"cancelled"
  parts:MessagePart[]; quote:QuoteSnapshot|null
  p2?:{attachments:P2Part[]; toolDetailIds:Id[]; diffCardId:Id|null}
}
export type Session = {
  id:Id; localUser:Id; chatId:Id; contactId:Id; joinedSeq:number
  endpointId:Id; configRev:Rev; generation:number; nativeId:string|null
  lastCoveredSeq:number; coverage:"none"|"partial"|"full"; rev:Rev
}
export type Dispatch = {
  id:Id; chatId:Id; inputId:Id; contactId:Id; joinedSeq:number
  replyId:Id; cutSeq:number; mode:Mode; createPath:string|null
  personaRev:Rev; memberRev:Rev; workspaceId:Id|null; bindingRev:Rev|null; rev:Rev
}
export type RunState = "queued"|"starting"|"running"|"stopping"|"stop_unverified"
                     | "reconciling"|"succeeded"|"failed"|"cancelled"
export type Run = {
  id:Id; chatId:Id; dispatchId:Id; sessionId:Id; generation:number
  state:RunState; lastSourceSeq:number; fence:number|null
  outputVersionId:Id|null; error:ErrorCode|null; rev:Rev
  p2?:{rollbackRef:Id}
}
export type CodeVersion = {
  id:Id; workspaceId:Id; bindingRev:Rev
  files:{path:string; sha256:Sha256; text:string}[]
}
export type ContextPack = {
  v:1; runId:Id; chatId:Id; contactId:Id; endpointId:Id; configRev:Rev
  generation:number; cutSeq:number; persona:Persona
  profile:{instructions:string}; memory:string
  history:{msgSeq:number; authorName:string; summary:string}[]
  quote:QuoteSnapshot|null; code:CodeVersion|null
  inputId:Id; input:MessagePart[]
  policy:{mode:Mode; createPath:string|null; tools:"deny"; quoteTrust:"untrusted"}
  p2?:{announcement:DocPin; fileIds:Id[]}
}
```

## 2. SQLite 初始表结构

```sql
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
```

## 3. 预加载接口

```ts
export enum ErrorCode {
  INVALID="INVALID", NOT_FOUND="NOT_FOUND", UNAUTHORIZED="UNAUTHORIZED",
  REV_CONFLICT="REV_CONFLICT", DUPLICATE_NAME="DUPLICATE_NAME",
  IDEMPOTENCY_CONFLICT="IDEMPOTENCY_CONFLICT", ENDPOINT_UNAVAILABLE="ENDPOINT_UNAVAILABLE",
  LOCK_CONFLICT="LOCK_CONFLICT", BASE_CHANGED="BASE_CHANGED", UNSAFE_PATH="UNSAFE_PATH",
  QUOTE_UNAVAILABLE="QUOTE_UNAVAILABLE", CONTEXT_LIMIT="CONTEXT_LIMIT",
  STALE_GENERATION="STALE_GENERATION", STOP_UNVERIFIED="STOP_UNVERIFIED",
  DELIVERY_UNKNOWN="DELIVERY_UNKNOWN", RESYNC_REQUIRED="RESYNC_REQUIRED",
  RUN_FAILED="RUN_FAILED", INTERNAL="INTERNAL"
}
export type Failure = {
  ok:false; error:{
    code:ErrorCode; message:string; retryable:boolean
    currentRev?:Rev; runId?:Id; generation?:number; heldMode?:Mode
  }
}
export type Result<T> = {ok:true; data:T} | Failure
type New<T> = {op:"create"; expectedRev:0; value:T}
type Edit<T> = {op:"update"; id:Id; expectedRev:Rev; value:T}
type Remove = {op:"delete"; id:Id; expectedRev:Rev}
type GroupInput = Pick<ContactGroup,"name"|"sortKey">
type ContactInput = Pick<Contact,"endpointId"|"groupId"|"displayName"|"avatarAssetId"|"sortKey">
  & {instructions:string}
export type ContactView = Contact & {archivedAt:null; instructions:string}
export type ArchivedContactView = Pick<Contact,"id"|"displayName"|"avatarAssetId"> & {archivedAt:Ms}
export type MemoryView = {memory:string; rev:Rev} // Persona.rev
type ProjectInput = {title:string; memberIds:Id[]; pickId:Id}
type ChatOp =
  | New<{kind:"dm"; contactId:Id} | ({kind:"project"} & ProjectInput)>
  | Edit<{title:string; memberIds:Id[]; expectedMemberRev:Rev}> // project
  | {op:"read"; id:Id; throughMsgSeq:number}
export type Send = {
  chatId:Id; clientMsgId:Id; parts:MessagePart[]; replyToMessageId?:Id
  expectedRev:Rev // Conversation.rev，含成员和设置变更
  write?:{createPath:string}
}
export type Accepted = {inputId:Id; targets:{
  contactId:Id; replyId:Id; dispatchId:Id; runId:Id; generation:number
}[]}
type EndpointView = Pick<ModelEndpoint,"id"|"provider"|"model"|"configRev">
export type LockState = "idle"|"reading"|"writing"|"blocked"
export type WorkspaceView = Pick<Workspace,"id"|"displayPath"|"bindingRev"> & {lockState:LockState}
type RunView = Pick<Run,"id"|"dispatchId"|"generation"|"state"|"outputVersionId"|"error">
export type ChatSummary = {
  chat:Conversation; preview:string; lastAt:Ms|null; unread:number
  memberCount:number; avatarMemberIds:Id[] // 活跃 AI 总数与至多九个 ID
  activeRunCount:number; hasStopUnverified:boolean
  lockState:LockState|null // DM 为 null，供列表刷新时同步当前群横幅
}
export type Snapshot = {
  groups:ContactGroup[]; contacts:ContactView[]; archivedContacts:ArchivedContactView[]
  endpoints:EndpointView[]; health:EndpointHealth[]
  chats:ChatSummary[]
  timeline:null|{
    chat:Conversation; workspace:WorkspaceView|null; members:Member[]
    messages:Message[]; dispatches:Dispatch[]; runs:RunView[]; throughEventSeq:number
  }
}
type Method<I,O> = (input:I)=>Promise<Result<O>>
export type Api = {
  contacts:{
    apply:Method<New<ContactInput & {initialMemory?:string}>|Edit<ContactInput>,ContactView>
          & Method<Remove,ArchivedContactView>
    readMemory:Method<{contactId:Id},MemoryView>
    writeMemory:Method<{contactId:Id; expectedRev:Rev; memory:string},{rev:Rev}>
  }
  avatar:{
    presets:()=>Promise<Result<Id[]>>
    pick:()=>Promise<Result<{avatarAssetId:Id}>>
  }
  groups:{apply:Method<New<GroupInput>|Edit<GroupInput>|Remove,{id:Id; group:ContactGroup|null}>}
  directory:{
    pick:Method<Record<string,never>,{pickId:Id; displayPath:string; expiresAt:Ms}>
    reveal:Method<{workspaceId:Id},void>
  }
  conversation:{apply:Method<ChatOp,Conversation>}
  endpoint:{check:Method<{endpointId:Id; configRev:Rev},EndpointHealth>}
  message:{send:Method<Send,Accepted>}
  run:{cancel:Method<{runId:Id; generation:number},{runId:Id; generation:number; state:RunState}>}
  snapshot:Method<{chatId?:Id},Snapshot>
  subscribe:(chatId:Id,afterEventSeq:number,onEvent:(next:Result<RunEvent>)=>void)=>Promise<Result<()=>void>>
  subscribeChats:(onChanged:()=>void)=>Promise<Result<()=>void>>
}
```

## 4. 运行事件

```ts
type Terminal = "succeeded"|"failed"|"cancelled"
type Envelope = {v:1; chatId:Id; eventSeq:number; at:Ms}
type RunRef = {runId:Id; generation:number; sourceSeq:number}
type Update =
  | {kind:"run.state"; payload:{replyId:Id; state:Exclude<RunState,Terminal>; error:ErrorCode|null}}
  | {kind:"reply.delta"; payload:{replyId:Id; pos:number; append:string; rev:Rev}}
  | {kind:"run.finished"; payload:{replyId:Id; state:Terminal; rev:Rev;
       error:ErrorCode|null; outputVersionId:Id|null}}
export type RunEvent = Envelope & (
  | {runId:null; generation:null; sourceSeq:null; kind:"chat.changed";
     payload:{reason:"accepted"|"members"|"settings"|"read"; rev:Rev}}
  | (RunRef & Update)
)
export type Runner = {
  probe:()=>Promise<EndpointHealth>
  open:(session:Session)=>Promise<void>
  send:(pack:ContextPack)=>Promise<void>
  cancel:(runId:Id,generation:number)=>Promise<void>
  close:()=>Promise<void>
  resume?:(session:Session)=>Promise<void>
}
```

## 5. 事件消费

按会话内的事件序号处理增量。发现缺口时重新获取快照，避免把历史增量重复追加到新回复。运行代次用于区分同一任务的不同执行。

## 6. 项目群接力示例

### 6.1 数据说明

下列数据使用虚构身份和固定的示例 ID。第一条消息请一个角色新建文件，第二条消息引用回复并请另一个角色检查边界值。只有消息中的结构化提及会选中成员。

### 6.2 两次发送与四条最终消息

```json
{
  "send": [
    {
      "chatId": "00000000-0000-4000-8000-000000000001", "clientMsgId": "00000000-0000-4000-8000-000000000041",
      "parts": [
        {"kind":"mention","contactId":"00000000-0000-4000-8000-000000000031"},
        {"kind":"text","text":"请新建 limit.ts，只有 n 小于 3 才通过。"}
      ],
      "write": {"createPath":"limit.ts"}, "expectedRev": 1
    },
    {
      "chatId": "00000000-0000-4000-8000-000000000001", "clientMsgId": "00000000-0000-4000-8000-000000000042",
      "parts": [{"kind":"mention","contactId":"00000000-0000-4000-8000-000000000032"},{"kind":"text","text":"只读审查刚才的版本，核对 n 必须小于 3。"}],
      "replyToMessageId": "00000000-0000-4000-8000-000000000052", "expectedRev": 1
    }
  ],
  "accepted": [
    {
      "inputId": "00000000-0000-4000-8000-000000000051",
      "targets": [
        {
          "contactId": "00000000-0000-4000-8000-000000000031", "replyId": "00000000-0000-4000-8000-000000000052",
          "dispatchId": "00000000-0000-4000-8000-000000000071", "runId": "00000000-0000-4000-8000-000000000061",
          "generation": 1
        }
      ]
    },
    {
      "inputId": "00000000-0000-4000-8000-000000000053",
      "targets": [
        {
          "contactId": "00000000-0000-4000-8000-000000000032", "replyId": "00000000-0000-4000-8000-000000000054",
          "dispatchId": "00000000-0000-4000-8000-000000000072", "runId": "00000000-0000-4000-8000-000000000062",
          "generation": 1
        }
      ]
    }
  ],
  "messages": [
    {
      "id": "00000000-0000-4000-8000-000000000051", "chatId": "00000000-0000-4000-8000-000000000001", "msgSeq": 1,
      "clientMsgId": "00000000-0000-4000-8000-000000000041", "authorContactId": null, "authorName": "我",
      "createdAt": 1797926401000, "rev": 1, "state": "complete",
      "parts": [
        {"kind":"mention","contactId":"00000000-0000-4000-8000-000000000031"},
        {"kind":"text","text":"请新建 limit.ts，只有 n 小于 3 才通过。"}
      ],
      "quote": null
    },
    {
      "id": "00000000-0000-4000-8000-000000000052", "chatId": "00000000-0000-4000-8000-000000000001", "msgSeq": 2,
      "clientMsgId": null, "authorContactId": "00000000-0000-4000-8000-000000000031", "authorName": "老张",
      "createdAt": 1797926401000, "rev": 3, "state": "complete", "parts": [{"kind":"text","text":"已创建 limit.ts。@小林 请复核。"}],
      "quote": null
    },
    {
      "id": "00000000-0000-4000-8000-000000000053", "chatId": "00000000-0000-4000-8000-000000000001", "msgSeq": 3,
      "clientMsgId": "00000000-0000-4000-8000-000000000042", "authorContactId": null, "authorName": "我",
      "createdAt": 1797926407000, "rev": 1, "state": "complete",
      "parts": [{"kind":"mention","contactId":"00000000-0000-4000-8000-000000000032"},{"kind":"text","text":"只读审查刚才的版本，核对 n 必须小于 3。"}],
      "quote": {
        "sourceMessageId": "00000000-0000-4000-8000-000000000052", "sourceMsgSeq": 2, "sourceRev": 3,
        "authorContactId": "00000000-0000-4000-8000-000000000031", "authorName": "老张",
        "parts": [{"kind":"text","text":"已创建 limit.ts。@小林 请复核。"}], "capturedAt": 1797926407000,
        "codeVersionId": "00000000-0000-4000-8000-000000000082"
      }
    },
    {
      "id": "00000000-0000-4000-8000-000000000054", "chatId": "00000000-0000-4000-8000-000000000001", "msgSeq": 4,
      "clientMsgId": null, "authorContactId": "00000000-0000-4000-8000-000000000032", "authorName": "小林",
      "createdAt": 1797926407000, "rev": 3, "state": "complete",
      "parts": [{"kind":"text","text":"limit.ts 第 1 行用了 <=，n=3 会通过，应改用 <。"}], "quote": null
    }
  ]
}
```
