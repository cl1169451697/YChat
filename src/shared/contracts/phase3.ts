import type { ArchivedContactView, ContactView, EndpointHealth, EndpointView, Engine, Id, Ms, Rev, SnapshotV2 } from './domain'
import type { ApiV2, ContactChange, Edit, Method, New, Remove, Result } from './ipc'

export const HISTORY_PAGE_SIZE = 50
export const HISTORY_PAGE_MAX = 100
export const HISTORY_RADIUS = 25
export const HISTORY_RADIUS_MAX = 50
export const API_PRESETS = {
  openai: { apiBase: 'https://api.openai.com/v1', apiProtocol: 'openai-compatible' },
  deepseek: { apiBase: 'https://api.deepseek.com/v1', apiProtocol: 'openai-compatible' },
  anthropic: { apiBase: 'https://api.anthropic.com/v1', apiProtocol: 'anthropic' },
  'google-gemini': { apiBase: 'https://generativelanguage.googleapis.com/v1beta/openai', apiProtocol: 'openai-compatible' },
  openrouter: { apiBase: 'https://openrouter.ai/api/v1', apiProtocol: 'openai-compatible' },
  ollama: { apiBase: 'http://127.0.0.1:11434/v1', apiProtocol: 'openai-compatible' },
  custom: { apiBase: '', apiProtocol: 'openai-compatible' },
} as const
export type ApiPreset = keyof typeof API_PRESETS
export type ApiProtocol = 'openai-compatible' | 'anthropic' | 'gemini'
export type Access = 'https-key' | 'loopback-none'
export type BillingKind = 'local_subscription' | 'api_payg' | 'local_model'
export type ApiConfig = {
  label: string
  apiBase: string
  model: string
  apiPreset: ApiPreset
  apiProtocol: ApiProtocol
  access: Access
}
export type LocalDraft = ApiConfig & {
  access: 'loopback-none'
  apiPreset: 'ollama' | 'custom'
  apiProtocol: 'openai-compatible'
  secret: { op: 'none' }
}
export type CloudDraft = ApiConfig & { access: 'https-key' } & (
  | { apiPreset: 'custom' }
  | { apiPreset: 'anthropic'; apiProtocol: 'anthropic' }
  | { apiPreset: 'openai' | 'deepseek' | 'google-gemini' | 'openrouter'; apiProtocol: 'openai-compatible' }
)
export type Replace = { op: 'replace'; key: string }
export type CreateApi = LocalDraft | (CloudDraft & { secret: Replace })
export type ApiDraft = CreateApi | (CloudDraft & { secret: { op: 'keep' } })
export type ApiMutation = New<CreateApi> | Edit<ApiDraft>
export type ApiTest =
  | { endpointId: Id; configRev: Rev; draft?: never; existingEndpointId?: never }
  | { draft: CreateApi; existingEndpointId?: never; configRev?: never; endpointId?: never }
  | { draft: ApiDraft; existingEndpointId: Id; configRev: Rev; endpointId?: never }
export const SKIP_METADATA_MESSAGE = '该服务不支持免费连接测试，已跳过，可直接保存。'
export type TestResult =
  | { status: 'metadata_ok'; latencyMs: Ms; checkedAt: Ms }
  | { status: 'skipped_unsupported'; message: typeof SKIP_METADATA_MESSAGE; checkedAt: Ms }

export type ApiIssue = 'AUTH_REQUIRED' | 'NETWORK_ERROR' | 'RATE_LIMITED' | 'INVALID_URL'
  | 'KEYCHAIN_UNAVAILABLE' | 'PROBE_TIMEOUT' | 'PROTOCOL_ERROR' | 'MODEL_NOT_FOUND' | 'QUOTA_EXHAUSTED'
export type ApiHealth = {
  endpointId: Id; configRev: Rev; checkedAt: Ms | null
  state: 'untested' | 'metadata-ok' | 'ready' | 'unsupported' | 'failed'
  issue: ApiIssue | null
}
export type ApiView = ApiConfig & {
  id: Id; provider: 'api'; rev: Rev; configRev: Rev; health: ApiHealth; archivedAt: Ms | null
} & (
  | { access: 'loopback-none'; billingKind: 'local_model'; secretPreview: null; hasKey: false }
  | { access: 'https-key'; billingKind: 'api_payg'; secretPreview: `…${string}` | null; hasKey: boolean }
)
export type CliView = EndpointView & {
  provider: Engine; label: string; rev: Rev
  billingKind: 'local_subscription'; optional: true; previouslyVerified: boolean
}
export type EndpointViewV3 = CliView | ApiView
export type ContactViewV3 = ContactView & { endpointRemoved: boolean }
export type Disposition = 'archive' | 'delete'
export type DeleteReview = {
  endpointId: Id; rev: Rev; reviewId: Id; expiresAt: Ms; disposition: Disposition
  affectedCount: number; affectedContacts: Pick<ContactView, 'id' | 'displayName' | 'avatarAssetId'>[]
  hasAlternativeReadyEndpoint: boolean
}
export type DeleteApi = { endpointId: Id; expectedRev: Rev; reviewId: Id; disposition: Disposition }
export type ApiRemoved = { op: Disposition; id: Id; cleanup: 'done' | 'pending' }
export type ApiChange = { op: 'create' | 'update'; endpoint: ApiView }

export type Scan = { status: 'idle' | 'running' | 'done'; items: EndpointHealth[] }
export type Onboarding = { required: boolean; completedAt: Ms | null; version: number; scan: Scan }
export type Completion = { mode: 'enter' | 'enter_with_samples' | 'skip' }
export type Completed = { completed: true; createdContactIds?: [Id, Id] }

export type Bounds = {
  hasMoreBefore: boolean; hasMoreAfter: boolean
  oldestLoadedMsgSeq: number | null; newestLoadedMsgSeq: number | null
}
export type TimelineV3 = NonNullable<SnapshotV2['timeline']> & Bounds
export type HistoryPage = Pick<TimelineV3, 'messages' | 'dispatches' | 'runs' | 'throughEventSeq'>
  & Bounds & { chatId: Id; archivedContacts: SnapshotV2['archivedContacts'] }
export type SnapshotV3 = Omit<SnapshotV2, 'endpoints' | 'contacts' | 'timeline'> & {
  onboarding: Onboarding; endpoints: EndpointViewV3[]; contacts: ContactViewV3[]
  timeline: TimelineV3 | null
}
export type SnapshotInput = { chatId: Id; limit?: number } | { chatId?: never; limit?: never }
export type Platform = 'darwin' | 'win32' | 'linux'
export type WindowState = { isMaximized: boolean }
export type AppInfo = WindowState & { platform: Platform; version: string; packaged: boolean }
export const MENU_ACTIONS = ['open-services', 'open-add-api', 'open-about', 'recheck-services'] as const
export type MenuAction = typeof MENU_ACTIONS[number]
type Subscribe<T> = (listener: (event: T) => void) => Promise<Result<() => void>>
type NoArgs<T> = () => Promise<Result<T>>
export type Phase3Additions = {
  onboarding: {
    read: NoArgs<Onboarding>
    detectCli: Method<Record<string, never>, Scan>
    complete: Method<Completion, Completed>
  }
  endpoint: {
    listApi: NoArgs<ApiView[]>
    apply: Method<ApiMutation, ApiChange>
    inspectDelete: Method<{ endpointId: Id }, DeleteReview>
    deleteApi: Method<DeleteApi, ApiRemoved>
    testApi: Method<ApiTest, TestResult>
  }
  messages: {
    listBefore: Method<{ chatId: Id; beforeMsgSeq: number; limit?: number }, HistoryPage>
    loadAround: Method<{ chatId: Id; targetMsgSeq: number; radius?: number }, HistoryPage>
  }
  app: { info: NoArgs<AppInfo>; onMenuAction: Subscribe<MenuAction> }
  window: {
    minimize: NoArgs<void>
    toggleMaximize: NoArgs<void>
    close: NoArgs<void>
    onStateChanged: Subscribe<WindowState>
  }
}
export type ApiV3 = Omit<ApiV2, 'snapshot' | 'contacts'> & Phase3Additions & {
  snapshot: Method<SnapshotInput, SnapshotV3>
  contacts: Omit<ApiV2['contacts'], 'apply'> & {
    apply: Method<ContactChange, ContactViewV3> & Method<Remove, ArchivedContactView>
  }
}
