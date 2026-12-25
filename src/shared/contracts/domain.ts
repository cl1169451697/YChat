import type { ErrorCode } from './ipc'

// contracts.md v1.1 §1
export type Id = string
export type Ms = number
export type Rev = number
export type Sha256 = string // 小写 hex，文件按原字节计算
export type Mode = "read" | "write"
export const ENGINE_COMMAND = { codex: 'codex', antigravity: 'agy', 'claude-code': 'claude' } as const
export type Engine = keyof typeof ENGINE_COMMAND
export type Provider = Engine | "gemini-cli" | "api" // 后两者预留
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
  capabilities:("stream"|"cancel"|"resume"|"read"|"write"|"image")[]
  probeIssue?: "timeout" | "unsafe_executable" | "handshake_failed" | "NOT_INSTALLED" | "AUTH_REQUIRED"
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

// Window projections (§3)
export type ContactView = Contact & {archivedAt:null; instructions:string}
export type ArchivedContactView = Pick<Contact,"id"|"displayName"|"avatarAssetId"> & {archivedAt:Ms}
export type MemoryView = {memory:string; rev:Rev} // Persona.rev
export type EndpointView = Pick<ModelEndpoint,"id"|"provider"|"model"|"configRev">
export type LockState = "idle"|"reading"|"writing"|"blocked"
export type WorkspaceView = Pick<Workspace,"id"|"displayPath"|"bindingRev"> & {lockState:LockState}
export type RunView = Pick<Run,"id"|"dispatchId"|"generation"|"state"|"outputVersionId"|"error">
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

export type ArchivedContactMin = ArchivedContactView

// §5.1 lists possible edges. The supervisor still needs evidence for each transition.
export const RUN_TRANSITIONS = {
  queued: ['starting', 'cancelled', 'failed'],
  starting: ['running', 'failed', 'stopping', 'reconciling'],
  running: ['succeeded', 'failed', 'stopping', 'reconciling'],
  stopping: ['cancelled', 'stop_unverified', 'reconciling'],
  stop_unverified: ['reconciling'],
  reconciling: ['succeeded', 'failed', 'cancelled', 'stop_unverified'],
  succeeded: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<RunState, readonly RunState[]>

// Phase 2 §2.1. The host retains pins and immutable versions. Only views cross IPC.
export type HealthV2 = EndpointHealth
export type AnnouncementState = { chatId: Id; docId: Id; version: Rev; updatedAt: Ms | null; seenRev: Rev }
export type Announcement = { chatId: Id; rev: Rev; pin: DocPin | null; text: string }
export type Mime = "text/plain" | "image/png"
export type Asset = { id: Id; sha256: Sha256; mime: Mime; bytes: number }
export type FileMeta = { name: string; bytes: number; ext: string } & (
  | { kind: "file"; mime: "text/plain" }
  | { kind: "image"; mime: "image/png"; width: number; height: number }
)
export type Attachment = FileMeta & { attachmentId: Id; index: number }
export type GroupFile = FileMeta & {
  id: Id; chatId: Id; messageId: Id; attachmentId: Id; rev: Rev; createdAt: Ms; uploader: "我"
}
export type StoredSelection =
  | { kind: "message"; attachmentId: Id }
  | { kind: "group"; groupFileId: Id; expectedRev: Rev }
export type Selected = StoredSelection | { kind: "picked"; pickId: Id }
export type PathRequest = { op: "create" | "modify"; path: string }
export type RunKey = { runId: Id; generation: number }
export type TargetRun = RunKey & { chatId: Id }
export type EvidenceFile = Asset & { index: number; attachmentId: Id; name: string }
export type PackV2 = Omit<ContextPack, "p2" | "policy"> & {
  p2: { announcement: Announcement | null; attachments: EvidenceFile[] }
  policy: { tools: "deny"; quoteTrust: "untrusted" } & (
    | { mode: "read"; createPath: null }
    | { mode: "write"; files: PathRequest[]; scopeHash: Sha256
        writeEvidence: CodeVersion; response: "singleText" | "proposal" }
  )
}
export type Proposal = { files: (PathRequest & { text: string })[] }
export type Delta = { added: number; deleted: number }
export type PatchItem = PathRequest & Delta & {
  before: null | { versionId: Id; sha256: Sha256 }
  candidate: { versionId: Id; sha256: Sha256 }
  afterSha256: Sha256 | null
}
export type Patch = TargetRun & {
  id: Id; workspaceId: Id; bindingRev: Rev; fence: number
  baselineId: Id; baselineHash: Sha256; allFilesHash: Sha256; items: PatchItem[]
}
export type Rollback = {
  id: Id; patchId: Id; workspaceId: Id; fence: number; rev: Rev
  stage: "checking" | "prechecked" | "prepared" | "applying" | "blocked" | "declined" | "refused" | "rolled_back"
}
export type StepState = "running" | "done" | "failed" | "denied" | "interrupted"
export type ToolCall = {
  step: number; source: "driver" | "host"
  action: "prepare" | "inspect" | "generate" | "review" | "publish" | "restricted"
  state: StepState; fileCount: number | null; rev: Rev; durationMs: number | null
}
export type ExecutionStepView = {
  step: number; kind: "read" | "check" | "write" | "other"; label: string
  status: "running" | "done" | "failed"; durationMs: number | null; summary: string | null
}
export type ExecutionSummary = {
  totalSteps: number; state: RunState; rev: Rev; activeLabel: string | null
  doneSummary: string | null; hasFailure: boolean
}
export type DiffSummary = Delta & {
  id: Id; runId: Id; generation: number; bindingRev: Rev; rev: Rev; fileCount: number
  state: "proposed" | "prepared" | "applying" | "applied" | "declined" | "aborted"
       | "blocked" | "rolling_back" | "rolled_back" | "drifted"
  files: ((PathRequest & Delta & { index: number; restricted: false })
        | { index: number; restricted: true })[]
  canRollback: boolean
}
export const MEMORY_PHRASES = {
  zh: ['默认用中文回复', '请用中文回答'],
  en: ['默认用英文回复', '请用英文回答'],
  brief: ['默认简短回答', '回答请简洁'],
  detailed: ['默认详细回答', '回答请详细'],
} as const
export type Preference = keyof typeof MEMORY_PHRASES
export type Phrase = typeof MEMORY_PHRASES[Preference][number]
export type MemorySuggestion = {
  id: Id; contactId: Id; inputId: Id; personaRev: Rev; rev: Rev
  status: "pending"
} & { [P in Preference]: { preference: P; content: typeof MEMORY_PHRASES[P][number] } }[Preference]
export type MessageV2 = Omit<Message, "p2"> & {
  attachments: Attachment[]
  quotedAttachments: Attachment[]
  executionSummary: ExecutionSummary | null
  diffSummary: DiffSummary | null
  suggestion: MemorySuggestion | null
}
type Timeline = NonNullable<Snapshot["timeline"]>
export type ChatSummaryV2 = ChatSummary & {
  announcementPreview: string | null; hasUnreadAnnouncement: boolean
}
export type SnapshotV2 = Omit<Snapshot, "timeline" | "health" | "chats"> & {
  chats: ChatSummaryV2[]
  health: HealthV2[]
  timeline: null | (Omit<Timeline, "messages" | "dispatches" | "runs"> & {
    announcement: { rev: number; updatedAt: Ms | null; preview: string | null } | null
    groupFileCount: number; messages: MessageV2[]
    dispatches: (Dispatch & { patch: boolean })[]
    runs: (Timeline["runs"][number] & { manuallyReviewed: boolean })[]
  })
}
export type Chat = { chatId: Id }
export type Person = { contactId: Id }
export type AnnouncementView = Chat & { chatRev: Rev; rev: number; content: string; updatedAt: Ms | null }
export type PreviewVariant = "thumb" | "full"
export type Preview = { kind: "text"; text: string }
  | { kind: "image"; variant: PreviewVariant; previewId: Id; expiresAt: Ms }
export type GroupChange = Chat & (
  | { op: "save"; attachmentId: Id }
  | { op: "remove"; groupFileId: Id; expectedRev: Rev }
)
export type MemoryConflict = {
  conflictId: Id; externalContent: string; expiresAt: Ms
  yxinUpdatedAt: Ms | null; externalUpdatedAt: Ms | null
}
export type Conflict = MemoryConflict
export type MemoryRead = { memory: string; rev: Rev; conflict: MemoryConflict | null }
export type Resolve = Person & { conflictId: Id; expectedRev: Rev } & (
  | { choice: "keep" | "external" }
  | { choice: "merge"; memory: string }
)
export type MemoryDecision = Person & { suggestionId: Id; expectedRev: Rev; expectedPersonaRev: Rev } & (
  | { action: "remember"; editedContent?: Phrase }
  | { action: "dismiss" }
)
export type DiffRef = TargetRun & { diffId: Id; expectedRev: Rev; expectedBindingRev: Rev }
export type DiffLine = {
  kind: "add" | "remove" | "context" | "omitted"
  oldLine: number | null; newLine: number | null; text: string
}
export type DiffPage = {
  index: number; rev: Rev; isBinary: false; truncated: boolean; next: number | null
  hunks: { oldStart: number; newStart: number; lines: DiffLine[] }[]
}
export type Drift = { index: number | null; reason: "changed" | "missing" | "later" | "unsafe" | "unverified" }
export type RollbackCheck =
  | { canRollback: true; checkId: Id; expiresAt: Ms; affectedFiles: {
      index: number; action: "restore" | "remove_created"
    }[] }
  | { canRollback: false; driftedFiles: Drift[] }
export type RootRef = { workspaceId: Id; expectedBindingRev: Rev }
export type BlockQuery = Chat & RootRef & (
  | { mode: "inspect" }
  | ({ mode: "recheck" } & RunKey)
)
export type WorkspaceBlockInspection = {
  blocked: boolean; target: RunKey | null; contactName: string | null; providerLabel: string | null
  interruptedAt: Ms | null; actionSummary: string | null; unexpectedPaths: string[]
  processState: "checking" | "alive" | "exited" | "unknown"
  reason: "clear" | "unavailable" | "pending" | "alive" | "drift" | "evidence_missing" | "ready"
} & (
  | { canConfirm: false }
  | { canConfirm: true; reviewId: Id; expiresAt: Ms; target: RunKey; processState: "exited"; reason: "ready" }
)
export type BlockView = WorkspaceBlockInspection
export type StopDecision = TargetRun & (
  | (RootRef & { reviewId: Id })
  | { workspaceId: null }
)
export type RunTrace = { steps: ExecutionStepView[]; next: number | null; rev: Rev }
export type RunVerifyStop = { state: "cancelled" | "failed"; lockState: LockState | null }
export type RollbackResult = { diffId: Id; rev: Rev; state: "rolled_back" }
