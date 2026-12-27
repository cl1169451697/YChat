import type {
  ArchivedContactView, Contact, ContactGroup, ContactView, Conversation, EndpointHealth,
  Id, MemoryView, MessagePart, Mode, Ms, Rev, RunState, Snapshot,
  Chat, Person, AnnouncementView, FileMeta, Selected, StoredSelection, PreviewVariant, Preview,
  GroupChange, GroupFile, TargetRun, RunTrace, StopDecision, RunVerifyStop, DiffRef, DiffPage,
  RollbackCheck, RollbackResult, BlockQuery, WorkspaceBlockInspection, MemoryDecision, Resolve,
  MemoryRead, SnapshotV2, HealthV2, PathRequest, Drift
} from './domain'
import type { EventV2, RunEvent } from './events'

// contracts.md v1.1 §3
export enum ErrorCode {
  INVALID="INVALID", NOT_FOUND="NOT_FOUND", UNAUTHORIZED="UNAUTHORIZED",
  REV_CONFLICT="REV_CONFLICT", DUPLICATE_NAME="DUPLICATE_NAME",
  IDEMPOTENCY_CONFLICT="IDEMPOTENCY_CONFLICT", ENDPOINT_UNAVAILABLE="ENDPOINT_UNAVAILABLE",
  LOCK_CONFLICT="LOCK_CONFLICT", BASE_CHANGED="BASE_CHANGED", UNSAFE_PATH="UNSAFE_PATH",
  QUOTE_UNAVAILABLE="QUOTE_UNAVAILABLE", CONTEXT_LIMIT="CONTEXT_LIMIT",
  STALE_GENERATION="STALE_GENERATION", STOP_UNVERIFIED="STOP_UNVERIFIED",
  DELIVERY_UNKNOWN="DELIVERY_UNKNOWN", RESYNC_REQUIRED="RESYNC_REQUIRED",
  RUN_FAILED="RUN_FAILED", INTERNAL="INTERNAL",
  ASSET_REJECTED="ASSET_REJECTED", ASSET_LIMIT="ASSET_LIMIT", ATTACHMENT_UNSUPPORTED="ATTACHMENT_UNSUPPORTED",
  PATCH_INVALID="PATCH_INVALID", APPROVAL_EXPIRED="APPROVAL_EXPIRED", ROLLBACK_CONFLICT="ROLLBACK_CONFLICT",
  PUBLICATION_UNCERTAIN="PUBLICATION_UNCERTAIN", MEMORY_CONFLICT_STALE="MEMORY_CONFLICT_STALE",
  PROBE_TIMEOUT="PROBE_TIMEOUT",
  AUTH_REQUIRED="AUTH_REQUIRED", NETWORK_ERROR="NETWORK_ERROR", RATE_LIMITED="RATE_LIMITED",
  INVALID_URL="INVALID_URL", KEYCHAIN_UNAVAILABLE="KEYCHAIN_UNAVAILABLE", PROTOCOL_ERROR="PROTOCOL_ERROR",
  OUTPUT_TRUNCATED="OUTPUT_TRUNCATED",
  MODEL_NOT_FOUND="MODEL_NOT_FOUND", QUOTA_EXHAUSTED="QUOTA_EXHAUSTED", ENDPOINT_IN_USE="ENDPOINT_IN_USE"
}
export type AddedErrorCode =
  | "ASSET_REJECTED" | "ASSET_LIMIT" | "ATTACHMENT_UNSUPPORTED"
  | "PATCH_INVALID" | "APPROVAL_EXPIRED" | "ROLLBACK_CONFLICT"
  | "PUBLICATION_UNCERTAIN" | "MEMORY_CONFLICT_STALE" | "PROBE_TIMEOUT"

export type Failure = {
  ok:false; error:{
    message:string; retryable:boolean
    currentRev?:Rev; runId?:Id; generation?:number; heldMode?:Mode
  } & (
    | { code: Exclude<ErrorCode, ErrorCode.ROLLBACK_CONFLICT> }
    | { code: ErrorCode.ROLLBACK_CONFLICT; driftedFiles: Drift[] }
  )
}
export type Result<T> = {ok:true; data:T} | Failure
export type New<T> = {op:"create"; expectedRev:0; value:T}
export type Edit<T> = {op:"update"; id:Id; expectedRev:Rev; value:T}
export type Remove = {op:"delete"; id:Id; expectedRev:Rev}
export type GroupInput = Pick<ContactGroup,"name"|"sortKey">
export type ContactInput = Pick<Contact,"endpointId"|"groupId"|"displayName"|"avatarAssetId"|"sortKey">
  & {instructions:string}
export type ProjectInput = {title:string; memberIds:Id[]; pickId:Id}
export type ChatOp =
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
export type Method<I,O> = (input:I)=>Promise<Result<O>>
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

export type SendV2 = Omit<Send, "write"> & {
  attachments?: Selected[]
  write?: { createPath: string } | { files: PathRequest[] }
}
export type Additions = {
  announcement: {
    read: Method<Chat & { seenRev?: Rev }, AnnouncementView>
    update: Method<Chat & { expectedChatRev: Rev; expectedRev: number; content: string }, AnnouncementView>
  }
  asset: {
    pick: Method<Chat & { kind: "image" | "text" }, FileMeta & { pickId: Id; expiresAt: Ms }>
    preview: Method<Chat & Selected & { variant: PreviewVariant | "text" }, Preview>
    saveAs: Method<Chat & StoredSelection, { saved: boolean }>
  }
  groupFile: {
    list: Method<Chat & { filter: "all" | "image" | "file"; query?: string; afterId?: Id },
      { items: GroupFile[]; next: Id | null; total: number }>
    apply: Method<GroupChange, { id: Id; rev: Rev; removed: boolean }>
  }
  run: {
    getTrace: Method<TargetRun & { afterStep: number; expectedRev: Rev }, RunTrace>
    verifyStop: Method<StopDecision, RunVerifyStop>
  }
  diff: {
    getDetail: Method<DiffRef & { index: number; offset: number }, DiffPage>
    checkRollback: Method<DiffRef, RollbackCheck>
    rollback: Method<DiffRef & { checkId: Id }, RollbackResult>
  }
  workspace: { inspectBlock: Method<BlockQuery, WorkspaceBlockInspection> }
  contacts: {
    decideSuggestion: Method<MemoryDecision, { rev: Rev; status: "accepted" | "dismissed" }>
    resolveMemoryConflict: Method<Resolve, { memory: string; rev: Rev; remaining: boolean }>
  }
}
type ExtendedApi = Omit<Api, "run" | "contacts" | "message" | "snapshot" | "endpoint" | "subscribe">
export type ApiV2 = ExtendedApi & Additions & {
  run: Api["run"] & Additions["run"]
  contacts: Omit<Api["contacts"], "readMemory"> & Additions["contacts"] & {
    readMemory: Method<Person, MemoryRead>
  }
  message: { send: Method<SendV2, Accepted> }
  snapshot: Method<{ chatId?: Id }, SnapshotV2>
  endpoint: { check: Method<{ endpointId: Id; configRev: Rev }, HealthV2> }
  subscribe: (chatId: Id, afterEventSeq: number,
    onEvent: (next: ResultV2<EventV2>) => void) => ReturnType<Api["subscribe"]>
}

// No authorization or implicit downgrade while a service is not mounted.
export async function phase2Unavailable(): Promise<Failure> {
  return { ok: false, error: { code: ErrorCode.INTERNAL, message: 'NOT_IMPLEMENTED', retryable: false } }
}

export function phase2Stubs(): Additions {
  return {
    announcement: { read: phase2Unavailable, update: phase2Unavailable },
    asset: { pick: phase2Unavailable, preview: phase2Unavailable, saveAs: phase2Unavailable },
    groupFile: { list: phase2Unavailable, apply: phase2Unavailable },
    run: { getTrace: phase2Unavailable, verifyStop: phase2Unavailable },
    diff: { getDetail: phase2Unavailable, checkRollback: phase2Unavailable, rollback: phase2Unavailable },
    workspace: { inspectBlock: phase2Unavailable },
    contacts: { decideSuggestion: phase2Unavailable, resolveMemoryConflict: phase2Unavailable },
  }
}

export function isLegacySend(input: SendV2): input is Send {
  return input.attachments === undefined && (!input.write || !('files' in input.write))
}

export type ResultV2<T> = Result<T>
export type IpcResult<T> = Result<T>
export type YxinError = Failure['error']
export type ContactChange = New<ContactInput & { initialMemory?: string }> | Edit<ContactInput>

// The public API never accepts channel names. The final five are internal to the bridge.
export const IPC = {
  contacts: {
    apply: 'contacts.apply',
    readMemory: 'contacts.readMemory',
    writeMemory: 'contacts.writeMemory',
    decideSuggestion: 'contacts.decideSuggestion',
    resolveMemoryConflict: 'contacts.resolveMemoryConflict',
  },
  avatar: { presets: 'avatar.presets', pick: 'avatar.pick' },
  groups: { apply: 'groups.apply' },
  directory: { pick: 'directory.pick', reveal: 'directory.reveal' },
  conversation: { apply: 'conversation.apply' },
  onboarding: { read: 'onboarding.read', detectCli: 'onboarding.detectCli', complete: 'onboarding.complete' },
  endpoint: {
    check: 'endpoint.check', listApi: 'endpoint.listApi', apply: 'endpoint.apply', testApi: 'endpoint.testApi',
    inspectDelete: 'endpoint.inspectDelete', deleteApi: 'endpoint.deleteApi',
  },
  messages: { listBefore: 'messages.listBefore', loadAround: 'messages.loadAround' },
  app: { info: 'app.info', onMenuAction: 'app.onMenuAction' },
  window: {
    minimize: 'window.minimize', toggleMaximize: 'window.toggleMaximize',
    close: 'window.close', onStateChanged: 'window.onStateChanged',
  },
  message: { send: 'message.send' },
  run: { cancel: 'run.cancel', getTrace: 'run.getTrace', verifyStop: 'run.verifyStop' },
  announcement: { read: 'announcement.read', update: 'announcement.update' },
  asset: { pick: 'asset.pick', preview: 'asset.preview', saveAs: 'asset.saveAs' },
  groupFile: { list: 'groupFile.list', apply: 'groupFile.apply' },
  diff: { getDetail: 'diff.getDetail', checkRollback: 'diff.checkRollback', rollback: 'diff.rollback' },
  workspace: { inspectBlock: 'workspace.inspectBlock' },
  snapshot: 'snapshot',
  subscribe: 'subscribe',
  subscribeChats: 'subscribeChats',
  menuAction: 'yxin:menu-action',
  windowState: 'yxin:window-state',
  unsubscribe: 'yxin:unsubscribe',
  runEvent: 'yxin:run-event',
  chatsChanged: 'yxin:chats-changed',
} as const
