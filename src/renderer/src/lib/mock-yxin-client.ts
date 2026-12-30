import {
  API_PRESETS,
  ErrorCode,
  HISTORY_PAGE_MAX,
  HISTORY_PAGE_SIZE,
  HISTORY_RADIUS,
  HISTORY_RADIUS_MAX,
  MEMORY_PHRASES,
  SKIP_METADATA_MESSAGE,
  type Accepted,
  type AnnouncementView,
  type ApiDraft,
  type ApiIssue,
  type ApiV3 as Api,
  type ApiView,
  type AppInfo,
  type ArchivedContactView,
  type Attachment,
  type ChatSummaryV2 as ChatSummary,
  type ChatsChangedListener,
  type CliView,
  type ContactChange,
  type ContactGroup,
  type ContactView,
  type ContactViewV3,
  type Conversation,
  type CreateApi,
  type DeleteReview,
  type DiffPage,
  type DiffSummary,
  type Dispatch,
  type Disposition,
  type Drift,
  type EndpointHealth,
  type EndpointViewV3,
  type ExecutionStepView,
  type ExecutionSummary,
  type Failure,
  type FileMeta,
  type GroupFile,
  type HistoryPage,
  type Id,
  type LockState,
  type Member,
  type MemoryConflict,
  type MemorySuggestion,
  type MenuAction,
  type MessagePart,
  type MessageV2,
  type Onboarding,
  type Phrase,
  type Platform,
  type Preference,
  type PreviewVariant,
  type QuoteSnapshot,
  type Remove,
  type Result,
  type Rev,
  type RunEvent,
  type RunEventListener,
  type RunState,
  type RunView,
  type Scan,
  type SnapshotV3 as Snapshot,
  type TestResult,
  type WindowState,
  type WorkspaceBlockInspection,
  type WorkspaceView,
} from '@shared/contracts'
import type { MockImageArtKind } from '@renderer/components/AttachmentVisual'
import {
  normalizeGroupNameKey,
  partsToPlainText,
  utf8ByteLength,
  validateRelativeCreatePath,
} from './format'

export const MOCK_PRESET_AVATARS: readonly Id[] = [
  '00000000-0000-4000-8000-000000000033',
  '00000000-0000-4000-8000-000000000034',
  '00000000-0000-4000-8000-000000000035',
  '00000000-0000-4000-8000-000000000036',
  '00000000-0000-4000-8000-000000000037',
  '00000000-0000-4000-8000-000000000038',
]

export type MockWriteConfirmRequest = {
  chatTitle: string
  displayPath: string
  createPath: string
  files?: { op: 'create' | 'modify'; path: string }[]
  targetContactName: string
  providerLabel: string
  previewText: string
}

export const MOCK_LONG_CHAT_ID: Id = '00000000-0000-4000-8000-000000000601'
export const MOCK_API_DEEPSEEK_ID: Id = '00000000-0000-4000-8000-000000000014'
export const MOCK_API_OLLAMA_ID: Id = '00000000-0000-4000-8000-000000000015'
export const MOCK_CONTACT_DEEPSEEK_ID: Id = '00000000-0000-4000-8000-000000000137'

export type MockWriteConfirmHandler = (request: MockWriteConfirmRequest) => Promise<boolean>

export type MockScenario =
  | 'default'
  | 'unlogged'
  | 'empty'
  | 'onboarding'
  | 'onboarding-empty'
  | 'long'

type InternalDispatch = Dispatch & { patch: boolean }
type InternalRun = RunView & { manuallyReviewed: boolean }

type InternalAnnouncement = {
  rev: number
  seenRev: number
  content: string
  updatedAt: number | null
}

type InternalAttachmentPayload = {
  meta: FileMeta
  textContent?: string
  artKind?: MockImageArtKind
}

type InternalPickedAsset = {
  pickId: Id
  chatId: Id
  expiresAt: number
  payload: InternalAttachmentPayload
}

type InternalDiffDetail = {
  diffId: Id
  chatId: Id
  runId: Id
  generation: number
  bindingRev: Rev
  pagesByIndex: Map<number, DiffPage>
  driftedFiles: Drift[] | null
}

type InternalBlockSimulation = {
  mode: 'exited' | 'alive' | 'drift' | 'evidence_missing'
  actionSummary: string
  interruptedAt: number
  unexpectedPaths: string[]
}

type InternalChat = {
  chat: Conversation
  workspaceId: Id | null
  members: Member[]
  messages: MessageV2[]
  dispatches: InternalDispatch[]
  runs: InternalRun[]
  events: RunEvent[]
  lastAt: number | null
  announcement: InternalAnnouncement | null
  groupFiles: (GroupFile & { removedAt: number | null })[]
}

type InternalMemory = {
  memory: string
  rev: Rev
  conflict: MemoryConflict | null
}

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

function fail(
  code: Exclude<ErrorCode, ErrorCode.ROLLBACK_CONFLICT>,
  message: string,
  retryable = false,
  extra?: Partial<Omit<Failure['error'], 'code'>>,
): Failure {
  return { ok: false, error: { code, message, retryable, ...extra } }
}

function failRollbackConflict(driftedFiles: Drift[]): Failure {
  return {
    ok: false,
    error: {
      code: ErrorCode.ROLLBACK_CONFLICT,
      message: '文件已变化或无法验证，不能安全撤回。',
      retryable: false,
      driftedFiles,
    },
  }
}

let mockUuidSeq = 500
function makeMockId(): Id {
  mockUuidSeq += 1
  const tail = mockUuidSeq.toString(16).padStart(12, '0')
  return `00000000-0000-4000-8000-${tail}`
}

function makeAnnouncementPreview(content: string): string | null {
  const collapsed = content.replace(/\s+/g, ' ').trim()
  if (!collapsed) return null
  const chars = [...collapsed]
  return chars.length > 80 ? chars.slice(0, 80).join('') : collapsed
}

function detectLocalPreference(text: string): { preference: Preference; content: Phrase } | null {
  const trimmed = text.trim()
  if (/中文/.test(trimmed) && /(默认|以后|请用|用中文)/.test(trimmed)) {
    return { preference: 'zh', content: MEMORY_PHRASES.zh[0] }
  }
  if (/英文|英语/.test(trimmed) && /(默认|以后|请用|用英文)/.test(trimmed)) {
    return { preference: 'en', content: MEMORY_PHRASES.en[0] }
  }
  if (/(简短|简洁)/.test(trimmed) && /(默认|以后|偏好|请)/.test(trimmed)) {
    return { preference: 'brief', content: MEMORY_PHRASES.brief[0] }
  }
  if (/详细/.test(trimmed) && /(默认|以后|偏好|请)/.test(trimmed)) {
    return { preference: 'detailed', content: MEMORY_PHRASES.detailed[0] }
  }
  return null
}

function validateApiUrl(apiBase: string, access: 'https-key' | 'loopback-none'): boolean {
  const trimmed = apiBase.trim()
  if (!trimmed || trimmed !== apiBase || /[?#\\%]/.test(trimmed) || !/^[\x21-\x7e]{1,2048}$/.test(trimmed)) {
    return false
  }
  if (access === 'loopback-none') {
    if (!/^http:\/\/(?:localhost|127\.0\.0\.1):[1-9]\d{0,4}(?:\/|$)/i.test(trimmed)) return false
  } else {
    const lanHttp =
      /^http:\/\/(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}):[1-9]\d{0,4}(?:\/|$)/.test(trimmed)
    const publicHttps =
      /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[1-9]\d{0,4})?(?:\/|$)/i.test(trimmed)
    if (!lanHttp && !publicHttps) return false
  }
  try {
    const url = new URL(trimmed)
    if (/\.(localhost|local|internal|home|lan)$/.test(url.hostname)) return false
    return /^([/][a-zA-Z0-9_~-][a-zA-Z0-9_.~-]*)*[/]?$/.test(url.pathname)
  } catch {
    return false
  }
}

export class MockYxinClient implements Api {
  private cliEndpoints: CliView[] = []
  private apiEndpoints: ApiView[] = []
  private archivedApiIds = new Set<Id>()
  private health = new Map<Id, EndpointHealth>()
  private onboardingState: Onboarding = {
    required: false,
    completedAt: Date.now() - 86_400_000,
    version: 1,
    scan: { status: 'done', items: [] },
  }
  private groupList: ContactGroup[] = []
  private contactList: ContactView[] = []
  private archivedContacts: ArchivedContactView[] = []
  private memories = new Map<Id, InternalMemory>()
  private workspaces = new Map<Id, WorkspaceView>()
  private chats = new Map<Id, InternalChat>()
  private pendingPicks = new Map<Id, { displayPath: string; expiresAt: number }>()
  private pickedAssets = new Map<Id, InternalPickedAsset>()
  private attachmentPayloads = new Map<Id, InternalAttachmentPayload>()
  private previewArtById = new Map<Id, MockImageArtKind>()
  private runTraces = new Map<Id, ExecutionStepView[]>()
  private diffDetails = new Map<Id, InternalDiffDetail>()
  private rollbackChecks = new Map<Id, { diffId: Id; expiresAt: number }>()
  private stopReviewTickets = new Map<Id, { chatId: Id; runId: Id; generation: number; workspaceId: Id; expiresAt: number }>()
  private deleteReviews = new Map<Id, { endpointId: Id; rev: Rev; disposition: Disposition; expiresAt: number }>()
  private blockSimulations = new Map<Id, InternalBlockSimulation>()
  private chatListeners = new Map<Id, Set<RunEventListener>>()
  private globalListeners = new Set<ChatsChangedListener>()
  private menuActionListeners = new Set<(action: MenuAction) => void>()
  private windowStateListeners = new Set<(state: WindowState) => void>()
  private activeTimers = new Map<Id, ReturnType<typeof setTimeout>[]>()
  private writeConfirmHandler: MockWriteConfirmHandler | null = null
  private apiTestOverride: ((target: { apiBase: string; model: string; hasBadKey?: boolean }) => Result<TestResult> | null) | null = null
  private pickCursor = 0
  private dirPickCursor = 0
  private assetPickCursor = 0
  private readonly streamDelayMs: number
  private platform: Platform
  private isMaximized = false
  private readonly version = '0.2.0'
  private windowActionLog: ('minimize' | 'toggleMaximize' | 'close')[] = []

  constructor(options?: { scenario?: MockScenario; platform?: Platform; streamDelayMs?: number }) {
    this.streamDelayMs = options?.streamDelayMs ?? 240
    this.platform = options?.platform ?? 'darwin'
    this.seed(options?.scenario ?? 'default')
  }

  public getInitialPlatform(): Platform {
    return this.platform
  }

  public getWindowActionsForTest(): readonly ('minimize' | 'toggleMaximize' | 'close')[] {
    return [...this.windowActionLog]
  }

  public emitMenuActionForTest(action: MenuAction): void {
    for (const listener of this.menuActionListeners) {
      listener(action)
    }
  }

  public setWindowMaximizedForTest(next: boolean): void {
    this.isMaximized = next
    for (const listener of this.windowStateListeners) {
      listener({ isMaximized: next })
    }
  }

  public setApiTestOverrideForTest(
    override: ((target: { apiBase: string; model: string; hasBadKey?: boolean }) => Result<TestResult> | null) | null,
  ): void {
    this.apiTestOverride = override
  }

  /** Test/demo helper: push a new peer message to a chat (e.g., to test unseen capsule while scrolled up). */
  public pushIncomingMessageForTest(chatId: Id, text: string, authorContactId?: Id): MessageV2 | null {
    const entry = this.chats.get(chatId)
    if (!entry) return null
    const contact = authorContactId
      ? this.contactList.find((c) => c.id === authorContactId)
      : this.contactList[0]
    const msgSeq = entry.chat.nextMsgSeq
    const now = Date.now()
    entry.chat = { ...entry.chat, nextMsgSeq: msgSeq + 1 }
    const msg: MessageV2 = {
      id: makeMockId(),
      chatId,
      msgSeq,
      clientMsgId: null,
      authorContactId: contact?.id ?? null,
      authorName: contact?.displayName ?? '老张',
      createdAt: now,
      rev: 1,
      state: 'complete',
      parts: [{ kind: 'text', text }],
      quote: null,
      attachments: [],
      quotedAttachments: [],
      executionSummary: null,
      diffSummary: null,
      suggestion: null,
    }
    entry.messages.push(msg)
    entry.lastAt = now
    const eventSeq = entry.chat.nextEventSeq
    this.emitChatEvent(chatId, {
      v: 1,
      chatId,
      eventSeq,
      at: now,
      runId: null,
      generation: null,
      sourceSeq: null,
      kind: 'chat.changed',
      payload: { reason: 'accepted', rev: entry.chat.rev },
    })
    this.notifyGlobal()
    return msg
  }

  private get allActiveEndpoints(): EndpointViewV3[] {
    return [
      ...this.cliEndpoints,
      ...this.apiEndpoints.filter((ep) => ep.archivedAt === null),
    ]
  }

  private projectContact(c: ContactView): ContactViewV3 {
    const endpointRemoved =
      this.archivedApiIds.has(c.endpointId) ||
      !this.allActiveEndpoints.some((ep) => ep.id === c.endpointId)
    return { ...c, endpointRemoved }
  }

  public setWriteConfirmHandler(handler: MockWriteConfirmHandler | null): void {
    this.writeConfirmHandler = handler
  }

  public getMockImageArtKind(previewId: Id | null): MockImageArtKind {
    if (!previewId) return 'ui-mockup'
    return this.previewArtById.get(previewId) ?? 'ui-mockup'
  }

  /** Test/demo helper: advance a contact's memory rev externally. */
  public bumpMemoryRevForTest(contactId: Id, nextMemory?: string): Rev {
    const existing = this.memories.get(contactId) ?? { memory: '', rev: 1, conflict: null }
    const updated: InternalMemory = {
      ...existing,
      memory: nextMemory ?? existing.memory,
      rev: existing.rev + 1,
    }
    this.memories.set(contactId, updated)
    return updated.rev
  }

  /** Test/demo helper: trigger external-edit memory conflict for a contact. */
  public setMemoryConflictForTest(contactId: Id, externalContent: string | null): void {
    const existing = this.memories.get(contactId) ?? { memory: '', rev: 1, conflict: null }
    const now = Date.now()
    this.memories.set(contactId, {
      ...existing,
      conflict: externalContent === null
        ? null
        : {
            conflictId: makeMockId(),
            externalContent,
            expiresAt: now + 5 * 60_000,
            yxinUpdatedAt: now - 180_000,
            externalUpdatedAt: now - 30_000,
          },
    })
  }

  /** Test/demo helper: bump a conversation rev to simulate concurrent updates. */
  public bumpChatRevForTest(chatId: Id): Rev {
    const entry = this.chats.get(chatId)
    if (!entry) return 1
    entry.chat = { ...entry.chat, rev: entry.chat.rev + 1, memberRev: entry.chat.memberRev + 1 }
    this.notifyGlobal()
    return entry.chat.rev
  }

  /** Test/demo helper: simulate concurrent announcement update. */
  public bumpAnnouncementRevForTest(chatId: Id, content: string): number {
    const entry = this.chats.get(chatId)
    if (!entry) return 0
    const nextRev = (entry.announcement?.rev ?? 0) + 1
    entry.announcement = {
      rev: nextRev,
      seenRev: entry.announcement?.seenRev ?? 0,
      content,
      updatedAt: Date.now(),
    }
    entry.chat = { ...entry.chat, rev: entry.chat.rev + 1 }
    this.notifyGlobal()
    return nextRev
  }

  /** Test/demo helper: simulate drifted rollback state for a diff card. */
  public setDiffDriftedForTest(diffId: Id, driftedFiles: Drift[] | null): void {
    const detail = this.diffDetails.get(diffId)
    if (detail) {
      detail.driftedFiles = driftedFiles
    }
  }

  /** Test/demo helper: control block recheck state (alive / exited / drift / evidence_missing). */
  public setBlockProcessStateForTest(
    workspaceId: Id,
    mode: InternalBlockSimulation['mode'],
    unexpectedPaths: string[] = [],
  ): void {
    const existing = this.blockSimulations.get(workspaceId)
    this.blockSimulations.set(workspaceId, {
      mode,
      actionSummary: existing?.actionSummary ?? '尝试更新 theme-check.ts',
      interruptedAt: existing?.interruptedAt ?? Date.now() - 880_000,
      unexpectedPaths,
    })
  }

  /** Test/demo helper: override an endpoint's health status. */
  public setEndpointHealthForTest(endpointId: Id, next: EndpointHealth): void {
    this.health.set(endpointId, { ...next, capabilities: [...next.capabilities] })
    this.notifyGlobal()
  }

  private seed(scenario: MockScenario): void {
    const now = Date.now()
    const epCodexId = '00000000-0000-4000-8000-000000000011'
    const epAgyId = '00000000-0000-4000-8000-000000000012'
    const epClaudeId = '00000000-0000-4000-8000-000000000013'

    this.cliEndpoints = [
      {
        id: epCodexId,
        provider: 'codex',
        model: 'default',
        configRev: 2,
        rev: 2,
        label: 'Codex',
        billingKind: 'local_subscription',
        optional: true,
        previouslyVerified: scenario !== 'unlogged' && scenario !== 'onboarding-empty',
      },
      {
        id: epAgyId,
        provider: 'antigravity',
        model: 'default',
        configRev: 2,
        rev: 2,
        label: 'Antigravity',
        billingKind: 'local_subscription',
        optional: true,
        previouslyVerified: scenario !== 'unlogged' && scenario !== 'onboarding-empty',
      },
      {
        id: epClaudeId,
        provider: 'claude-code',
        model: 'default',
        configRev: 1,
        rev: 1,
        label: 'Claude Code',
        billingKind: 'local_subscription',
        optional: true,
        previouslyVerified: false,
      },
    ]

    if (scenario === 'unlogged' || scenario === 'onboarding-empty') {
      this.health.set(epCodexId, {
        endpointId: epCodexId,
        configRev: 2,
        checkedAt: scenario === 'onboarding-empty' ? now - 10_000 : null,
        version: null,
        cli: scenario === 'onboarding-empty' ? 'missing' : 'unknown',
        auth: 'unknown',
        protocol: 'unknown',
        capabilities: [],
        ...(scenario === 'onboarding-empty' ? { probeIssue: 'NOT_INSTALLED' as const } : {}),
      })
      this.health.set(epAgyId, {
        endpointId: epAgyId,
        configRev: 2,
        checkedAt: now - 60_000,
        version: '1.5.8',
        cli: 'present',
        auth: 'required',
        protocol: 'unknown',
        capabilities: [],
      })
      this.health.set(epClaudeId, {
        endpointId: epClaudeId,
        configRev: 1,
        checkedAt: now - 60_000,
        version: null,
        cli: 'missing',
        auth: 'unknown',
        protocol: 'unknown',
        capabilities: [],
        probeIssue: 'NOT_INSTALLED',
      })
    } else {
      this.health.set(epCodexId, {
        endpointId: epCodexId,
        configRev: 2,
        checkedAt: now - 120_000,
        version: '0.42.0',
        cli: 'present',
        auth: 'verified',
        protocol: 'ok',
        capabilities: ['stream', 'cancel', 'read', 'write', 'image'],
      })
      this.health.set(epAgyId, {
        endpointId: epAgyId,
        configRev: 2,
        checkedAt: now - 120_000,
        version: '1.5.8',
        cli: 'present',
        auth: 'verified',
        protocol: 'ok',
        capabilities: ['stream', 'cancel', 'read', 'write', 'image'],
      })
      this.health.set(epClaudeId, {
        endpointId: epClaudeId,
        configRev: 1,
        checkedAt: now - 120_000,
        version: null,
        cli: 'missing',
        auth: 'unknown',
        protocol: 'unknown',
        capabilities: [],
        probeIssue: 'NOT_INSTALLED',
      })
    }

    const scanItems = this.cliEndpoints
      .map((ep) => this.health.get(ep.id))
      .filter((h): h is EndpointHealth => Boolean(h))

    if (scenario === 'onboarding' || scenario === 'onboarding-empty') {
      this.onboardingState = {
        required: true,
        completedAt: null,
        version: 1,
        scan: { status: 'done', items: scanItems },
      }
      return
    }

    this.onboardingState = {
      required: false,
      completedAt: now - 86_400_000,
      version: 1,
      scan: { status: 'done', items: scanItems },
    }

    if (scenario === 'empty') {
      return
    }

    // Seed sample Phase 3 API endpoints for default / long scenarios (never in unlogged so unlogged stays 0 usable!)
    if (scenario === 'default' || scenario === 'long') {
      this.apiEndpoints = [
        {
          id: MOCK_API_DEEPSEEK_ID,
          provider: 'api',
          label: 'DeepSeek',
          apiBase: API_PRESETS.deepseek.apiBase,
          model: 'deepseek-chat',
          apiPreset: 'deepseek',
          apiProtocol: 'openai-compatible',
          access: 'https-key',
          billingKind: 'api_payg',
          secretPreview: '…9f3a',
          hasKey: true,
          rev: 1,
          configRev: 1,
          archivedAt: null,
          health: {
            endpointId: MOCK_API_DEEPSEEK_ID,
            configRev: 1,
            checkedAt: now - 90_000,
            state: 'ready',
            issue: null,
          },
        },
        {
          id: MOCK_API_OLLAMA_ID,
          provider: 'api',
          label: '本地 Ollama',
          apiBase: API_PRESETS.ollama.apiBase,
          model: 'qwen2.5-coder:7b',
          apiPreset: 'ollama',
          apiProtocol: 'openai-compatible',
          access: 'loopback-none',
          billingKind: 'local_model',
          secretPreview: null,
          hasKey: false,
          rev: 1,
          configRev: 1,
          archivedAt: null,
          health: {
            endpointId: MOCK_API_OLLAMA_ID,
            configRev: 1,
            checkedAt: now - 90_000,
            state: 'metadata-ok',
            issue: null,
          },
        },
      ]
    }

    const grpDevId = '00000000-0000-4000-8000-000000000021'
    const grpReviewId = '00000000-0000-4000-8000-000000000022'
    const grpProductId = '00000000-0000-4000-8000-000000000023'

    this.groupList = [
      { id: grpDevId, name: '研发组', nameKey: '研发组', sortKey: 1024, rev: 1 },
      { id: grpReviewId, name: '评审组', nameKey: '评审组', sortKey: 2048, rev: 1 },
      { id: grpProductId, name: '产品策划', nameKey: '产品策划', sortKey: 3072, rev: 1 },
    ]

    const cLaoZhangDev = '00000000-0000-4000-8000-000000000031'
    const cXiaoLin = '00000000-0000-4000-8000-000000000032'
    const cLaoZhangReview = '00000000-0000-4000-8000-000000000131'
    const cChenGong = '00000000-0000-4000-8000-000000000132'
    const cAMing = '00000000-0000-4000-8000-000000000133'
    const cSuSu = '00000000-0000-4000-8000-000000000134'
    const cXiaoKe = '00000000-0000-4000-8000-000000000136'
    const cZhouZhou = '00000000-0000-4000-8000-000000000135'
    const cArchivedOld = '00000000-0000-4000-8000-000000000139'

    this.contactList = [
      {
        id: cLaoZhangDev,
        endpointId: epCodexId,
        groupId: grpDevId,
        displayName: '老张',
        avatarAssetId: MOCK_PRESET_AVATARS[0] ?? null,
        sortKey: 1024,
        archivedAt: null,
        rev: 1,
        instructions: '你是资深 TypeScript 后端工程师，擅长边界条件检查、接口设计与简洁可维护实现。',
      },
      {
        id: cChenGong,
        endpointId: epCodexId,
        groupId: grpDevId,
        displayName: '陈工',
        avatarAssetId: MOCK_PRESET_AVATARS[2] ?? null,
        sortKey: 2048,
        archivedAt: null,
        rev: 1,
        instructions: '你是前端性能与交互专家，偏好原生轻量方案，注重渲染流畅度与键盘无障碍。',
      },
      {
        id: cAMing,
        endpointId: epCodexId,
        groupId: grpDevId,
        displayName: '阿明',
        avatarAssetId: MOCK_PRESET_AVATARS[4] ?? null,
        sortKey: 3072,
        archivedAt: null,
        rev: 1,
        instructions: '你是自动化测试工程师，习惯用表格列出边界用例并补充回归断言。',
      },
      {
        id: cXiaoLin,
        endpointId: epAgyId,
        groupId: grpReviewId,
        displayName: '小林',
        avatarAssetId: MOCK_PRESET_AVATARS[1] ?? null,
        sortKey: 1024,
        archivedAt: null,
        rev: 1,
        instructions: '你是严谨的代码审查员，只指出逻辑漏洞、安全隐患与边界缺陷，回复简明扼要。',
      },
      {
        id: cLaoZhangReview,
        endpointId: epAgyId,
        groupId: grpReviewId,
        displayName: '老张',
        avatarAssetId: MOCK_PRESET_AVATARS[3] ?? null,
        sortKey: 2048,
        archivedAt: null,
        rev: 1,
        instructions: '你是架构安全顾问（同名为老张，归属评审组），侧重权限边界与数据一致性审查。',
      },
      {
        id: cSuSu,
        endpointId: epAgyId,
        groupId: grpReviewId,
        displayName: '苏苏',
        avatarAssetId: MOCK_PRESET_AVATARS[5] ?? null,
        sortKey: 3072,
        archivedAt: null,
        rev: 1,
        instructions: '你是体验设计师，专注中文排版细节、留白节奏与普通人易懂文案。',
      },
      {
        id: cXiaoKe,
        endpointId: epClaudeId,
        groupId: grpProductId,
        displayName: '小克',
        avatarAssetId: MOCK_PRESET_AVATARS[4] ?? null,
        sortKey: 1024,
        archivedAt: null,
        rev: 1,
        instructions: '你是长文需求与技术方案评审专家（基于 Claude Code 本机服务）。',
      },
      {
        id: cZhouZhou,
        endpointId: epAgyId,
        groupId: null,
        displayName: '周周',
        avatarAssetId: null,
        sortKey: 1024,
        archivedAt: null,
        rev: 1,
        instructions: '你是轻量文档助手，负责整理会议纪要、待办清单与对外说明。',
      },
      ...(scenario === 'default' || scenario === 'long'
        ? [
            {
              id: MOCK_CONTACT_DEEPSEEK_ID,
              endpointId: MOCK_API_DEEPSEEK_ID,
              groupId: grpProductId,
              displayName: '深度助手',
              avatarAssetId: MOCK_PRESET_AVATARS[3] ?? null,
              sortKey: 2048,
              archivedAt: null,
              rev: 1,
              instructions: '你是产品方案与逻辑梳理助手（通过 DeepSeek API 按量计费）。',
            },
          ]
        : []),
    ]

    this.archivedContacts = [
      {
        id: cArchivedOld,
        displayName: '旧助理',
        avatarAssetId: null,
        archivedAt: now - 86_400_000 * 3,
      },
    ]

    this.memories.set(cLaoZhangDev, {
      memory: '# 老张的长期记忆\n- 本项目代码统一使用 strict TypeScript。\n- 限额判断必须严格区分 < 与 <=。\n- 每次新建文件前优先说明函数签名。',
      rev: 1,
      conflict: null,
    })
    this.memories.set(cXiaoLin, {
      memory: '# 小林的审查清单\n- 优先检查边界值（0、负数、阈值相等）。\n- 禁止引入未校验的外部路径或 HTML 注入。',
      rev: 2,
      conflict: {
        conflictId: '00000000-0000-4000-8000-000000000701',
        externalContent:
          '# 小林的审查清单\n- 优先检查边界值（0、负数、阈值相等、NaN）。\n- 禁止引入未校验的外部路径或 HTML 注入。\n- 金额字段必须以整数分存储并校验非负。',
        expiresAt: now + 30 * 60_000,
        yxinUpdatedAt: now - 3_600_000,
        externalUpdatedAt: now - 600_000,
      },
    })
    this.memories.set(cLaoZhangReview, {
      memory: '# 安全顾问老张记忆\n- 所有写操作必须经本人明确授权。\n- 关注并发冲突与乐观锁版本号。',
      rev: 1,
      conflict: null,
    })
    this.memories.set(cChenGong, {
      memory: '# 陈工记忆\n- 保持 macOS 原生克制视觉，不堆叠多余工具栏。',
      rev: 1,
      conflict: null,
    })
    this.memories.set(cAMing, { memory: '', rev: 1, conflict: null })
    this.memories.set(cSuSu, { memory: '- 界面文案面向普通用户，避免工程黑话。', rev: 1, conflict: null })
    this.memories.set(cXiaoKe, { memory: '- 输出方案前先列出假设与影响范围。', rev: 1, conflict: null })
    this.memories.set(cZhouZhou, { memory: '', rev: 1, conflict: null })
    if (scenario === 'default' || scenario === 'long') {
      this.memories.set(MOCK_CONTACT_DEEPSEEK_ID, {
        memory: '- 回答结构清晰，先结论后依据。',
        rev: 1,
        conflict: null,
      })
    }

    // Workspaces
    const wsDemoId = '00000000-0000-4000-8000-000000000002'
    const wsWebId = '00000000-0000-4000-8000-000000000202'
    const wsDocsId = '00000000-0000-4000-8000-000000000302'

    this.workspaces.set(wsDemoId, {
      id: wsDemoId,
      displayPath: '…/demo',
      bindingRev: 1,
      lockState: 'idle',
    })
    this.workspaces.set(wsWebId, {
      id: wsWebId,
      displayPath: '…/web-app',
      bindingRev: 1,
      lockState: 'blocked',
    })
    this.workspaces.set(wsDocsId, {
      id: wsDocsId,
      displayPath: '…/product-docs',
      bindingRev: 1,
      lockState: 'idle',
    })

    // Chat 1: 限额样例协作群 (Phase 1 relay + Phase 2 announcement, image/file, trace, diff card, memory suggestion)
    const chatDemoId = '00000000-0000-4000-8000-000000000001'
    const msg1Id = '00000000-0000-4000-8000-000000000051'
    const msg2Id = '00000000-0000-4000-8000-000000000052'
    const msg3Id = '00000000-0000-4000-8000-000000000053'
    const msg4Id = '00000000-0000-4000-8000-000000000054'
    const msg5Id = '00000000-0000-4000-8000-000000000055'
    const msg6Id = '00000000-0000-4000-8000-000000000056'
    const dispatch1Id = '00000000-0000-4000-8000-000000000071'
    const dispatch2Id = '00000000-0000-4000-8000-000000000072'
    const dispatch3Id = '00000000-0000-4000-8000-000000000073'
    const run1Id = '00000000-0000-4000-8000-000000000061'
    const run2Id = '00000000-0000-4000-8000-000000000062'
    const run3Id = '00000000-0000-4000-8000-000000000063'
    const attImgId = '00000000-0000-4000-8000-000000000801'
    const attFileId = '00000000-0000-4000-8000-000000000802'
    const gfImgId = '00000000-0000-4000-8000-000000000811'
    const gfFileId = '00000000-0000-4000-8000-000000000812'
    const diff1Id = '00000000-0000-4000-8000-000000000821'
    const suggestion1Id = '00000000-0000-4000-8000-000000000831'

    const imgMeta: FileMeta = {
      kind: 'image',
      mime: 'image/png',
      name: 'ui-flow-draft.png',
      bytes: 48_240,
      ext: 'png',
      width: 1280,
      height: 800,
    }
    const specMeta: FileMeta = {
      kind: 'file',
      mime: 'text/plain',
      name: 'limit-spec.md',
      bytes: 1_420,
      ext: 'md',
    }

    this.attachmentPayloads.set(attImgId, { meta: imgMeta, artKind: 'ui-mockup' })
    this.attachmentPayloads.set(attFileId, {
      meta: specMeta,
      textContent:
        '# 限额校验规则说明\n\n1. `allow(n)` 仅在 `Number.isFinite(n) && n >= 0 && n < 3` 时返回 `true`。\n2. 金额字段统一使用整数分，禁止浮点运算。\n3. 变更完成后补充最小边界单测，覆盖 `n = -1 / 0 / 2 / 3 / NaN`。',
    })

    const msg5Attachments: Attachment[] = [
      { ...imgMeta, attachmentId: attImgId, index: 0 },
      { ...specMeta, attachmentId: attFileId, index: 1 },
    ]

    this.runTraces.set(run3Id, [
      {
        step: 1,
        kind: 'read',
        label: '查看文件 src/limit.ts 与附带规格说明',
        status: 'done',
        durationMs: 320,
        summary: '已核对当前 allow(n) 实现及边界要求。',
      },
      {
        step: 2,
        kind: 'check',
        label: '比对边界条件并生成 2 个文件的修改提案',
        status: 'done',
        durationMs: 680,
        summary: '修正阈值判断为严格小于，补充 limit.test.ts 边界用例。',
      },
      {
        step: 3,
        kind: 'write',
        label: '经本人确认后写入 2 个文件并复核摘要',
        status: 'done',
        durationMs: 240,
        summary: '已完成 src/limit.ts 修改与 src/limit.test.ts 新建。',
      },
    ])

    const diff1Summary: DiffSummary = {
      id: diff1Id,
      runId: run3Id,
      generation: 1,
      bindingRev: 1,
      rev: 1,
      fileCount: 2,
      added: 18,
      deleted: 4,
      state: 'applied',
      files: [
        { index: 0, op: 'modify', path: 'src/limit.ts', added: 5, deleted: 4, restricted: false },
        { index: 1, op: 'create', path: 'src/limit.test.ts', added: 13, deleted: 0, restricted: false },
      ],
      canRollback: true,
    }

    this.diffDetails.set(diff1Id, {
      diffId: diff1Id,
      chatId: chatDemoId,
      runId: run3Id,
      generation: 1,
      bindingRev: 1,
      driftedFiles: null,
      pagesByIndex: new Map<number, DiffPage>([
        [
          0,
          {
            index: 0,
            rev: 1,
            isBinary: false,
            truncated: false,
            next: null,
            hunks: [
              {
                oldStart: 1,
                newStart: 1,
                lines: [
                  { kind: 'context', oldLine: 1, newLine: 1, text: 'export const MAX_LIMIT = 3' },
                  { kind: 'remove', oldLine: 2, newLine: null, text: 'export function allow(n: number): boolean {' },
                  { kind: 'remove', oldLine: 3, newLine: null, text: '  // 允许小于等于上限' },
                  { kind: 'remove', oldLine: 4, newLine: null, text: '  return n <= 3' },
                  { kind: 'remove', oldLine: 5, newLine: null, text: '}' },
                  { kind: 'add', oldLine: null, newLine: 2, text: 'export function allow(n: number): boolean {' },
                  { kind: 'add', oldLine: null, newLine: 3, text: '  if (!Number.isFinite(n)) return false' },
                  { kind: 'add', oldLine: null, newLine: 4, text: '  return n >= 0 && n < MAX_LIMIT' },
                  { kind: 'add', oldLine: null, newLine: 5, text: '}' },
                  { kind: 'add', oldLine: null, newLine: 6, text: '' },
                ],
              },
            ],
          },
        ],
        [
          1,
          {
            index: 1,
            rev: 1,
            isBinary: false,
            truncated: false,
            next: null,
            hunks: [
              {
                oldStart: 0,
                newStart: 1,
                lines: [
                  { kind: 'add', oldLine: null, newLine: 1, text: "import { describe, expect, it } from 'vitest'" },
                  { kind: 'add', oldLine: null, newLine: 2, text: "import { allow } from './limit'" },
                  { kind: 'add', oldLine: null, newLine: 3, text: '' },
                  { kind: 'add', oldLine: null, newLine: 4, text: "describe('allow()', () => {" },
                  { kind: 'add', oldLine: null, newLine: 5, text: "  it('allows non-negative values strictly less than 3', () => {" },
                  { kind: 'add', oldLine: null, newLine: 6, text: '    expect(allow(0)).toBe(true)' },
                  { kind: 'add', oldLine: null, newLine: 7, text: '    expect(allow(2)).toBe(true)' },
                  { kind: 'add', oldLine: null, newLine: 8, text: '  })' },
                  { kind: 'add', oldLine: null, newLine: 9, text: "  it('rejects 3, negative numbers, and NaN', () => {" },
                  { kind: 'add', oldLine: null, newLine: 10, text: '    expect(allow(3)).toBe(false)' },
                  { kind: 'add', oldLine: null, newLine: 11, text: '    expect(allow(-1)).toBe(false)' },
                  { kind: 'add', oldLine: null, newLine: 12, text: '    expect(allow(Number.NaN)).toBe(false)' },
                  { kind: 'add', oldLine: null, newLine: 13, text: '  })' },
                ],
              },
            ],
          },
        ],
      ]),
    })

    const quoteFromLaoZhang: QuoteSnapshot = {
      sourceMessageId: msg2Id,
      sourceMsgSeq: 2,
      sourceRev: 3,
      authorContactId: cLaoZhangDev,
      authorName: '老张',
      parts: [{ kind: 'text', text: '已创建 limit.ts，实现了 allow(n) 限额校验逻辑。@小林 请复核。' }],
      capturedAt: now - 240_000,
      codeVersionId: '00000000-0000-4000-8000-000000000082',
    }

    const demoAnnouncementText =
      '代码一律使用 TypeScript 严格模式，金额统一按分计算，改动文件前请先说明方案并经小林只读复核。'

    this.chats.set(chatDemoId, {
      chat: {
        id: chatDemoId,
        kind: 'project',
        title: '限额样例协作群',
        dmContactId: null,
        workspaceId: wsDemoId,
        memberRev: 1,
        rev: 1,
        nextMsgSeq: 7,
        nextEventSeq: 18,
        lastReadMsgSeq: 6,
      },
      workspaceId: wsDemoId,
      announcement: {
        rev: 1,
        seenRev: 0,
        content: demoAnnouncementText,
        updatedAt: now - 1_800_000,
      },
      groupFiles: [
        {
          ...imgMeta,
          id: gfImgId,
          chatId: chatDemoId,
          messageId: msg5Id,
          attachmentId: attImgId,
          rev: 1,
          createdAt: now - 110_000,
          uploader: '我',
          removedAt: null,
        },
        {
          ...specMeta,
          id: gfFileId,
          chatId: chatDemoId,
          messageId: msg5Id,
          attachmentId: attFileId,
          rev: 1,
          createdAt: now - 108_000,
          uploader: '我',
          removedAt: null,
        },
      ],
      members: [
        { chatId: chatDemoId, contactId: cLaoZhangDev, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDemoId, contactId: cXiaoLin, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDemoId, contactId: cLaoZhangReview, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDemoId, contactId: cChenGong, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDemoId, contactId: cAMing, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDemoId, contactId: cSuSu, joinedSeq: 1, leftSeq: null, rev: 1 },
      ],
      messages: [
        {
          id: msg1Id,
          chatId: chatDemoId,
          msgSeq: 1,
          clientMsgId: '00000000-0000-4000-8000-000000000041',
          authorContactId: null,
          authorName: '我',
          createdAt: now - 420_000,
          rev: 1,
          state: 'complete',
          parts: [
            { kind: 'mention', contactId: cLaoZhangDev },
            { kind: 'text', text: ' 请新建 limit.ts，只有 n 小于 3 才通过。' },
          ],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: msg2Id,
          chatId: chatDemoId,
          msgSeq: 2,
          clientMsgId: null,
          authorContactId: cLaoZhangDev,
          authorName: '老张',
          createdAt: now - 390_000,
          rev: 3,
          state: 'complete',
          parts: [
            { kind: 'text', text: '已创建 limit.ts，实现了 allow(n) 限额校验逻辑。@小林 请复核。' },
            { kind: 'code', language: 'ts', text: 'export function allow(n: number): boolean {\n  return n <= 3\n}' },
          ],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: msg3Id,
          chatId: chatDemoId,
          msgSeq: 3,
          clientMsgId: '00000000-0000-4000-8000-000000000042',
          authorContactId: null,
          authorName: '我',
          createdAt: now - 180_000,
          rev: 1,
          state: 'complete',
          parts: [
            { kind: 'mention', contactId: cXiaoLin },
            { kind: 'text', text: ' 只读审查刚才的版本，核对 n 必须小于 3。' },
          ],
          quote: quoteFromLaoZhang,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: msg4Id,
          chatId: chatDemoId,
          msgSeq: 4,
          clientMsgId: null,
          authorContactId: cXiaoLin,
          authorName: '小林',
          createdAt: now - 150_000,
          rev: 3,
          state: 'complete',
          parts: [
            {
              kind: 'text',
              text: '发现 1 处边界问题：limit.ts 第 2 行写了 n <= 3，当 n = 3 时会误放行。\n建议改为严格小于判断：',
            },
            { kind: 'code', language: 'ts', text: 'export function allow(n: number): boolean {\n  return Number.isFinite(n) && n < 3\n}' },
          ],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: msg5Id,
          chatId: chatDemoId,
          msgSeq: 5,
          clientMsgId: '00000000-0000-4000-8000-000000000043',
          authorContactId: null,
          authorName: '我',
          createdAt: now - 110_000,
          rev: 1,
          state: 'complete',
          parts: [
            { kind: 'mention', contactId: cLaoZhangDev },
            { kind: 'text', text: ' 按草图和规格说明更新 limit.ts 并补充单测，以后默认简短回答。' },
          ],
          quote: null,
          attachments: msg5Attachments,
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: msg6Id,
          chatId: chatDemoId,
          msgSeq: 6,
          clientMsgId: null,
          authorContactId: cLaoZhangDev,
          authorName: '老张',
          createdAt: now - 90_000,
          rev: 3,
          state: 'complete',
          parts: [
            {
              kind: 'text',
              text: '已按规格修复 `src/limit.ts` 的边界条件，并新增 `src/limit.test.ts` 覆盖 0、2、3、负数与 NaN 用例。',
            },
          ],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: {
            totalSteps: 3,
            state: 'succeeded',
            rev: 3,
            activeLabel: null,
            doneSummary: '已查看 2 个文件，完成 1 项检查',
            hasFailure: false,
          },
          diffSummary: diff1Summary,
          suggestion: {
            id: suggestion1Id,
            contactId: cLaoZhangDev,
            inputId: msg5Id,
            preference: 'brief',
            personaRev: 1,
            rev: 1,
            content: '默认简短回答',
            status: 'pending',
          },
        },
      ],
      dispatches: [
        {
          id: dispatch1Id,
          chatId: chatDemoId,
          inputId: msg1Id,
          contactId: cLaoZhangDev,
          joinedSeq: 1,
          replyId: msg2Id,
          cutSeq: 0,
          mode: 'write',
          createPath: 'limit.ts',
          personaRev: 1,
          memberRev: 1,
          workspaceId: wsDemoId,
          bindingRev: 1,
          rev: 1,
          patch: false,
        },
        {
          id: dispatch2Id,
          chatId: chatDemoId,
          inputId: msg3Id,
          contactId: cXiaoLin,
          joinedSeq: 1,
          replyId: msg4Id,
          cutSeq: 2,
          mode: 'read',
          createPath: null,
          personaRev: 1,
          memberRev: 1,
          workspaceId: wsDemoId,
          bindingRev: 1,
          rev: 1,
          patch: false,
        },
        {
          id: dispatch3Id,
          chatId: chatDemoId,
          inputId: msg5Id,
          contactId: cLaoZhangDev,
          joinedSeq: 1,
          replyId: msg6Id,
          cutSeq: 4,
          mode: 'write',
          createPath: null,
          personaRev: 1,
          memberRev: 1,
          workspaceId: wsDemoId,
          bindingRev: 1,
          rev: 1,
          patch: true,
        },
      ],
      runs: [
        {
          id: run1Id,
          dispatchId: dispatch1Id,
          generation: 1,
          state: 'succeeded',
          outputVersionId: '00000000-0000-4000-8000-000000000082',
          error: null,
          manuallyReviewed: false,
        },
        {
          id: run2Id,
          dispatchId: dispatch2Id,
          generation: 1,
          state: 'succeeded',
          outputVersionId: null,
          error: null,
          manuallyReviewed: false,
        },
        {
          id: run3Id,
          dispatchId: dispatch3Id,
          generation: 1,
          state: 'succeeded',
          outputVersionId: '00000000-0000-4000-8000-000000000083',
          error: null,
          manuallyReviewed: false,
        },
      ],
      events: [],
      lastAt: now - 90_000,
    })

    // Chat 2: 前端重构联调群 (stop_unverified amber card + blocked lockState banner + C7 verifyStop flow)
    const chatBlockedId = '00000000-0000-4000-8000-000000000201'
    const bMsg1 = '00000000-0000-4000-8000-000000000251'
    const bMsg2 = '00000000-0000-4000-8000-000000000252'
    const bDispatch = '00000000-0000-4000-8000-000000000271'
    const bRun = '00000000-0000-4000-8000-000000000261'

    this.blockSimulations.set(wsWebId, {
      mode: 'exited',
      actionSummary: '准备新建 theme-check.ts',
      interruptedAt: now - 880_000,
      unexpectedPaths: [],
    })

    this.chats.set(chatBlockedId, {
      chat: {
        id: chatBlockedId,
        kind: 'project',
        title: '前端重构联调群',
        dmContactId: null,
        workspaceId: wsWebId,
        memberRev: 1,
        rev: 1,
        nextMsgSeq: 3,
        nextEventSeq: 6,
        lastReadMsgSeq: 1,
      },
      workspaceId: wsWebId,
      announcement: null,
      groupFiles: [],
      members: [
        { chatId: chatBlockedId, contactId: cChenGong, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatBlockedId, contactId: cSuSu, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatBlockedId, contactId: cAMing, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatBlockedId, contactId: cLaoZhangDev, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatBlockedId, contactId: cXiaoLin, joinedSeq: 1, leftSeq: null, rev: 1 },
      ],
      messages: [
        {
          id: bMsg1,
          chatId: chatBlockedId,
          msgSeq: 1,
          clientMsgId: '00000000-0000-4000-8000-000000000241',
          authorContactId: null,
          authorName: '我',
          createdAt: now - 900_000,
          rev: 1,
          state: 'complete',
          parts: [
            { kind: 'mention', contactId: cChenGong },
            { kind: 'text', text: ' 帮我新建 theme-check.ts 校验三栏色板。' },
          ],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: bMsg2,
          chatId: chatBlockedId,
          msgSeq: 2,
          clientMsgId: null,
          authorContactId: cChenGong,
          authorName: '陈工',
          createdAt: now - 880_000,
          rev: 2,
          state: 'streaming',
          parts: [{ kind: 'text', text: '正在整理三栏 Design Tokens 校验脚本…' }],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
      ],
      dispatches: [
        {
          id: bDispatch,
          chatId: chatBlockedId,
          inputId: bMsg1,
          contactId: cChenGong,
          joinedSeq: 1,
          replyId: bMsg2,
          cutSeq: 0,
          mode: 'write',
          createPath: 'theme-check.ts',
          personaRev: 1,
          memberRev: 1,
          workspaceId: wsWebId,
          bindingRev: 1,
          rev: 1,
          patch: false,
        },
      ],
      runs: [
        {
          id: bRun,
          dispatchId: bDispatch,
          generation: 1,
          state: 'stop_unverified',
          outputVersionId: null,
          error: ErrorCode.STOP_UNVERIFIED,
          manuallyReviewed: false,
        },
      ],
      events: [],
      lastAt: now - 880_000,
    })

    // Chat 3: 产品方案评审群 (4-tile mosaic + unread 2 + drifted DiffSummary for drift rollback demo)
    const chatDocsId = '00000000-0000-4000-8000-000000000301'
    const docsRunId = '00000000-0000-4000-8000-000000000361'
    const docsDispatchId = '00000000-0000-4000-8000-000000000371'
    const docsDiffId = '00000000-0000-4000-8000-000000000822'

    const docsDiffSummary: DiffSummary = {
      id: docsDiffId,
      runId: docsRunId,
      generation: 1,
      bindingRev: 1,
      rev: 1,
      fileCount: 1,
      added: 6,
      deleted: 2,
      state: 'applied',
      files: [{ index: 0, op: 'modify', path: 'docs/onboarding.md', added: 6, deleted: 2, restricted: false }],
      canRollback: true,
    }

    this.diffDetails.set(docsDiffId, {
      diffId: docsDiffId,
      chatId: chatDocsId,
      runId: docsRunId,
      generation: 1,
      bindingRev: 1,
      driftedFiles: [{ index: 0, reason: 'changed' }],
      pagesByIndex: new Map<number, DiffPage>([
        [
          0,
          {
            index: 0,
            rev: 1,
            isBinary: false,
            truncated: false,
            next: null,
            hunks: [
              {
                oldStart: 1,
                newStart: 1,
                lines: [
                  { kind: 'context', oldLine: 1, newLine: 1, text: '# 新手引导文案' },
                  { kind: 'remove', oldLine: 2, newLine: null, text: '请先配置环境变量并启动服务。' },
                  { kind: 'add', oldLine: null, newLine: 2, text: '1. 用哪个本机服务；2. 去哪登录；3. 现在能不能直接发消息。' },
                ],
              },
            ],
          },
        ],
      ]),
    })

    this.chats.set(chatDocsId, {
      chat: {
        id: chatDocsId,
        kind: 'project',
        title: '产品方案评审群',
        dmContactId: null,
        workspaceId: wsDocsId,
        memberRev: 1,
        rev: 1,
        nextMsgSeq: 4,
        nextEventSeq: 7,
        lastReadMsgSeq: 1,
      },
      workspaceId: wsDocsId,
      announcement: null,
      groupFiles: [],
      members: [
        { chatId: chatDocsId, contactId: cSuSu, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDocsId, contactId: cZhouZhou, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDocsId, contactId: cXiaoLin, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: chatDocsId, contactId: cLaoZhangReview, joinedSeq: 1, leftSeq: null, rev: 1 },
      ],
      messages: [
        {
          id: '00000000-0000-4000-8000-000000000351',
          chatId: chatDocsId,
          msgSeq: 1,
          clientMsgId: '00000000-0000-4000-8000-000000000341',
          authorContactId: null,
          authorName: '我',
          createdAt: now - 3_600_000 * 3,
          rev: 1,
          state: 'complete',
          parts: [
            { kind: 'mention', contactId: cSuSu },
            { kind: 'text', text: ' 梳理一下新手引导卡的三句话文案。' },
          ],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: '00000000-0000-4000-8000-000000000352',
          chatId: chatDocsId,
          msgSeq: 2,
          clientMsgId: null,
          authorContactId: cSuSu,
          authorName: '苏苏',
          createdAt: now - 3_600_000 * 2.9,
          rev: 2,
          state: 'complete',
          parts: [{ kind: 'text', text: '已整理三句零术语文案：1. 用哪个本机服务；2. 去哪登录；3. 现在能不能直接发消息。' }],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: docsDiffSummary,
          suggestion: null,
        },
        {
          id: '00000000-0000-4000-8000-000000000353',
          chatId: chatDocsId,
          msgSeq: 3,
          clientMsgId: null,
          authorContactId: cArchivedOld,
          authorName: '旧助理',
          createdAt: now - 3_600_000 * 2.8,
          rev: 1,
          state: 'complete',
          parts: [{ kind: 'text', text: '历史记录归档：首版文案已同步给研发确认。' }],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
      ],
      dispatches: [
        {
          id: docsDispatchId,
          chatId: chatDocsId,
          inputId: '00000000-0000-4000-8000-000000000351',
          contactId: cSuSu,
          joinedSeq: 1,
          replyId: '00000000-0000-4000-8000-000000000352',
          cutSeq: 0,
          mode: 'write',
          createPath: null,
          personaRev: 1,
          memberRev: 1,
          workspaceId: wsDocsId,
          bindingRev: 1,
          rev: 1,
          patch: true,
        },
      ],
      runs: [
        {
          id: docsRunId,
          dispatchId: docsDispatchId,
          generation: 1,
          state: 'succeeded',
          outputVersionId: '00000000-0000-4000-8000-000000000382',
          error: null,
          manuallyReviewed: false,
        },
      ],
      events: [],
      lastAt: now - 3_600_000 * 2.8,
    })

    // Chat 4: 1v1 DM 老张
    const dmLaoZhangId = '00000000-0000-4000-8000-000000000401'
    this.chats.set(dmLaoZhangId, {
      chat: {
        id: dmLaoZhangId,
        kind: 'dm',
        title: '老张',
        dmContactId: cLaoZhangDev,
        workspaceId: null,
        memberRev: 1,
        rev: 1,
        nextMsgSeq: 3,
        nextEventSeq: 5,
        lastReadMsgSeq: 2,
      },
      workspaceId: null,
      announcement: null,
      groupFiles: [],
      members: [
        { chatId: dmLaoZhangId, contactId: cLaoZhangDev, joinedSeq: 1, leftSeq: null, rev: 1 },
      ],
      messages: [
        {
          id: '00000000-0000-4000-8000-000000000451',
          chatId: dmLaoZhangId,
          msgSeq: 1,
          clientMsgId: '00000000-0000-4000-8000-000000000441',
          authorContactId: null,
          authorName: '我',
          createdAt: now - 86_400_000,
          rev: 1,
          state: 'complete',
          parts: [{ kind: 'text', text: '帮我起草一个简洁的限额判断函数签名。' }],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
        {
          id: '00000000-0000-4000-8000-000000000452',
          chatId: dmLaoZhangId,
          msgSeq: 2,
          clientMsgId: null,
          authorContactId: cLaoZhangDev,
          authorName: '老张',
          createdAt: now - 86_400_000 + 30_000,
          rev: 2,
          state: 'complete',
          parts: [{ kind: 'text', text: '建议直接导出 export function allow(n: number): boolean，保持纯函数无副作用。' }],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
      ],
      dispatches: [],
      runs: [],
      events: [],
      lastAt: now - 86_400_000 + 30_000,
    })

    // Chat 5: 1v1 DM 小林 (unread 1)
    const dmXiaoLinId = '00000000-0000-4000-8000-000000000501'
    this.chats.set(dmXiaoLinId, {
      chat: {
        id: dmXiaoLinId,
        kind: 'dm',
        title: '小林',
        dmContactId: cXiaoLin,
        workspaceId: null,
        memberRev: 1,
        rev: 1,
        nextMsgSeq: 2,
        nextEventSeq: 3,
        lastReadMsgSeq: 0,
      },
      workspaceId: null,
      announcement: null,
      groupFiles: [],
      members: [
        { chatId: dmXiaoLinId, contactId: cXiaoLin, joinedSeq: 1, leftSeq: null, rev: 1 },
      ],
      messages: [
        {
          id: '00000000-0000-4000-8000-000000000551',
          chatId: dmXiaoLinId,
          msgSeq: 1,
          clientMsgId: null,
          authorContactId: cXiaoLin,
          authorName: '小林',
          createdAt: now - 86_400_000 * 2,
          rev: 1,
          state: 'complete',
          parts: [{ kind: 'text', text: '随时可以在项目群里 @我 做只读代码审查。' }],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
      ],
      dispatches: [],
      runs: [],
      events: [],
      lastAt: now - 86_400_000 * 2,
    })

    // Phase 3 Long-Session Fixture (620 messages, with cross-page quote in msg #620 -> msg #15)
    const longMessages: MessageV2[] = []
    const totalLongMessages = 620
    const longStartAt = now - totalLongMessages * 60_000
    const targetQuoteMsgId: Id = '00000000-0000-4000-8000-00000006000f'
    for (let seq = 1; seq <= totalLongMessages; seq++) {
      const id: Id =
        `00000000-0000-4000-8000-${(0x000000060000 + seq).toString(16).padStart(12, '0')}`
      const isSelf = seq % 3 === 1
      const authorContactId = isSelf ? null : seq % 3 === 2 ? cLaoZhangDev : cXiaoLin
      const authorName = isSelf ? '我' : seq % 3 === 2 ? '老张' : '小林'
      const text =
        seq === 15
          ? '【第 15 条关键结论】分页游标采用 msg_seq 排他向前查询，首屏仅加载最新 50 条。'
          : seq === totalLongMessages
            ? '我们回顾一下最早第 15 条的游标分页结论，确认 600+ 长会话切换零卡顿。'
            : `长会话历史记录 #${seq}：${isSelf ? '同步需求细节与边界确认。' : '已核对上下文并给出分段建议。'}`
      longMessages.push({
        id,
        chatId: MOCK_LONG_CHAT_ID,
        msgSeq: seq,
        clientMsgId: null,
        authorContactId,
        authorName,
        createdAt: longStartAt + seq * 60_000,
        rev: 1,
        state: 'complete',
        parts: [{ kind: 'text', text }],
        quote:
          seq === totalLongMessages
            ? {
                sourceMessageId: targetQuoteMsgId,
                sourceMsgSeq: 15,
                sourceRev: 1,
                authorContactId: cLaoZhangDev,
                authorName: '老张',
                parts: [
                  {
                    kind: 'text',
                    text: '【第 15 条关键结论】分页游标采用 msg_seq 排他向前查询，首屏仅加载最新 50 条。',
                  },
                ],
                capturedAt: longStartAt + 15 * 60_000,
                codeVersionId: null,
              }
            : null,
        attachments: [],
        quotedAttachments: [],
        executionSummary: null,
        diffSummary: null,
        suggestion: null,
      })
    }

    const wsLongId: Id = '00000000-0000-4000-8000-000000000602'
    this.workspaces.set(wsLongId, {
      id: wsLongId,
      displayPath: '…/long-history',
      bindingRev: 1,
      lockState: 'idle',
    })
    this.chats.set(MOCK_LONG_CHAT_ID, {
      chat: {
        id: MOCK_LONG_CHAT_ID,
        kind: 'project',
        title: '600+ 长会话归档群',
        dmContactId: null,
        workspaceId: wsLongId,
        memberRev: 1,
        rev: 1,
        nextMsgSeq: totalLongMessages + 1,
        nextEventSeq: 10,
        lastReadMsgSeq: totalLongMessages,
      },
      workspaceId: wsLongId,
      announcement: null,
      groupFiles: [],
      members: [
        { chatId: MOCK_LONG_CHAT_ID, contactId: cLaoZhangDev, joinedSeq: 1, leftSeq: null, rev: 1 },
        { chatId: MOCK_LONG_CHAT_ID, contactId: cXiaoLin, joinedSeq: 1, leftSeq: null, rev: 1 },
      ],
      messages: longMessages,
      dispatches: [],
      runs: [],
      events: [],
      lastAt: scenario === 'long' ? now + 5_000 : now - 900_000,
    })
  }

  private notifyGlobal(): void {
    for (const listener of this.globalListeners) {
      listener()
    }
  }

  private emitChatEvent(chatId: Id, event: RunEvent): void {
    const entry = this.chats.get(chatId)
    if (entry) {
      entry.events.push(event)
      entry.chat = { ...entry.chat, nextEventSeq: event.eventSeq + 1 }
    }
    const listeners = this.chatListeners.get(chatId)
    if (listeners) {
      for (const listener of listeners) {
        listener(ok(event))
      }
    }
  }

  private resolveName(contactId: Id): string {
    const active = this.contactList.find((c) => c.id === contactId)
    if (active) return active.displayName
    const archived = this.archivedContacts.find((c) => c.id === contactId)
    if (archived) return archived.displayName
    return '已移除联系人'
  }

  private buildChatSummary(entry: InternalChat): ChatSummary {
    const activeContactIds = new Set(this.contactList.map((c) => c.id))
    const activeMembers = entry.members
      .filter((m) => m.leftSeq === null && activeContactIds.has(m.contactId))
      .sort((a, b) => a.joinedSeq - b.joinedSeq || a.contactId.localeCompare(b.contactId))

    const avatarMemberIds = activeMembers.slice(0, 9).map((m) => m.contactId)
    const memberCount = activeMembers.length

    const liveRuns = entry.runs.filter(
      (r) => r.state !== 'succeeded' && r.state !== 'failed' && r.state !== 'cancelled',
    )
    const activeRunCount = liveRuns.length
    const hasStopUnverified = liveRuns.some(
      (r) => r.state === 'stop_unverified' || (r.state === 'reconciling' && r.error === ErrorCode.STOP_UNVERIFIED),
    )

    const lastMsg = entry.messages[entry.messages.length - 1]
    let preview = ''
    if (lastMsg) {
      const text = partsToPlainText(lastMsg.parts, (id) => this.resolveName(id))
        .replace(/\s+/g, ' ')
        .trim()
      const prefix =
        entry.chat.kind === 'project' && lastMsg.authorContactId !== null
          ? `${lastMsg.authorName}: `
          : ''
      if (text) {
        preview = `${prefix}${text}`
      } else if (lastMsg.attachments.length > 0) {
        const firstAtt = lastMsg.attachments[0]!
        preview =
          firstAtt.kind === 'image'
            ? `${prefix}[图片]`
            : `${prefix}[文件] ${firstAtt.name}`
      } else {
        preview =
          lastMsg.state === 'pending' || lastMsg.state === 'streaming'
            ? `${prefix}正在回复…`
            : lastMsg.state === 'failed'
              ? `${prefix}回复失败`
              : lastMsg.state === 'cancelled'
                ? `${prefix}已停止回复`
                : ''
      }
    }

    const unread = entry.messages.filter(
      (m) => m.authorContactId !== null && m.msgSeq > entry.chat.lastReadMsgSeq,
    ).length

    const ws = entry.workspaceId ? this.workspaces.get(entry.workspaceId) : undefined
    const lockState: LockState | null = entry.chat.kind === 'dm' ? null : (ws?.lockState ?? 'idle')

    const announcementPreview =
      entry.chat.kind === 'project' && entry.announcement
        ? makeAnnouncementPreview(entry.announcement.content)
        : null
    const hasUnreadAnnouncement =
      announcementPreview !== null &&
      entry.announcement !== null &&
      entry.announcement.seenRev < entry.announcement.rev

    return {
      chat: { ...entry.chat },
      announcementPreview,
      hasUnreadAnnouncement,
      preview,
      lastAt: entry.lastAt,
      unread,
      memberCount,
      avatarMemberIds,
      activeRunCount,
      hasStopUnverified,
      lockState,
    }
  }

  private cloneMessage(m: MessageV2): MessageV2 {
    return {
      ...m,
      parts: m.parts.map((p) => ({ ...p })),
      quote: m.quote ? { ...m.quote, parts: m.quote.parts.map((p) => ({ ...p })) } : null,
      attachments: m.attachments.map((a) => ({ ...a })),
      quotedAttachments: m.quotedAttachments.map((a) => ({ ...a })),
      executionSummary: m.executionSummary ? { ...m.executionSummary } : null,
      diffSummary: m.diffSummary
        ? { ...m.diffSummary, files: m.diffSummary.files.map((f) => ({ ...f })) }
        : null,
      suggestion: m.suggestion ? { ...m.suggestion } : null,
    }
  }

  private slicePage(entry: InternalChat, messages: MessageV2[]): {
    messages: MessageV2[]
    dispatches: InternalDispatch[]
    runs: InternalRun[]
    hasMoreBefore: boolean
    hasMoreAfter: boolean
    oldestLoadedMsgSeq: number | null
    newestLoadedMsgSeq: number | null
  } {
    const oldest = messages[0]?.msgSeq ?? null
    const newest = messages[messages.length - 1]?.msgSeq ?? null
    const minSeq = entry.messages[0]?.msgSeq ?? null
    const maxSeq = entry.messages[entry.messages.length - 1]?.msgSeq ?? null
    const ids = new Set(messages.map((m) => m.id))
    const dispatches = entry.dispatches.filter((d) => ids.has(d.replyId)).map((d) => ({ ...d }))
    const dispatchIds = new Set(dispatches.map((d) => d.id))
    const runs = entry.runs.filter((r) => dispatchIds.has(r.dispatchId)).map((r) => ({ ...r }))
    return {
      messages: messages.map((m) => this.cloneMessage(m)),
      dispatches,
      runs,
      hasMoreBefore: oldest !== null && minSeq !== null && oldest > minSeq,
      hasMoreAfter: newest !== null && maxSeq !== null && newest < maxSeq,
      oldestLoadedMsgSeq: oldest,
      newestLoadedMsgSeq: newest,
    }
  }

  public snapshot: Api['snapshot'] = async (input) => {
    const summaries = [...this.chats.values()]
      .map((entry) => this.buildChatSummary(entry))
      .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))

    let timeline: Snapshot['timeline'] = null
    if (input.chatId) {
      const entry = this.chats.get(input.chatId)
      if (!entry) return fail(ErrorCode.NOT_FOUND, '聊天不存在')
      const limit = input.limit ?? HISTORY_PAGE_SIZE
      if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE_MAX) {
        return fail(ErrorCode.INVALID, '分页大小超出允许范围')
      }
      const ws = entry.workspaceId ? (this.workspaces.get(entry.workspaceId) ?? null) : null
      const activeGroupFiles = entry.groupFiles.filter((gf) => gf.removedAt === null)
      const annSummary =
        entry.chat.kind === 'project' && entry.announcement
          ? {
              rev: entry.announcement.rev,
              updatedAt: entry.announcement.updatedAt,
              preview: makeAnnouncementPreview(entry.announcement.content),
            }
          : null

      const sliced = this.slicePage(entry, entry.messages.slice(-limit))
      timeline = {
        announcement: annSummary,
        groupFileCount: activeGroupFiles.length,
        chat: { ...entry.chat },
        workspace: ws ? { ...ws } : null,
        members: entry.members.map((m) => ({ ...m })),
        ...sliced,
        throughEventSeq: entry.chat.nextEventSeq - 1,
      }
    }

    const healthList = this.cliEndpoints.map((ep) => {
      const found = this.health.get(ep.id)
      if (found) return { ...found, capabilities: [...found.capabilities] }
      return {
        endpointId: ep.id,
        configRev: ep.configRev,
        checkedAt: null,
        version: null,
        cli: 'unknown' as const,
        auth: 'unknown' as const,
        protocol: 'unknown' as const,
        capabilities: [],
      }
    })

    return ok({
      onboarding: {
        ...this.onboardingState,
        scan: {
          status: this.onboardingState.scan.status,
          items: healthList,
        },
      },
      groups: [...this.groupList].sort((a, b) => a.sortKey - b.sortKey || a.id.localeCompare(b.id)),
      contacts: [...this.contactList]
        .sort((a, b) => a.sortKey - b.sortKey || a.id.localeCompare(b.id))
        .map((c) => this.projectContact(c)),
      archivedContacts: [...this.archivedContacts],
      endpoints: this.allActiveEndpoints.map((ep) =>
        ep.provider === 'api' ? { ...ep, health: { ...ep.health } } : { ...ep },
      ),
      health: healthList,
      chats: summaries,
      timeline,
    })
  }

  /* ==========================================================================
   * Phase 2 C2: Group Announcement
   * ======================================================================== */
  public announcement: Api['announcement'] = {
    read: async ({ chatId, seenRev }) => {
      const entry = this.chats.get(chatId)
      if (!entry || entry.chat.kind !== 'project') {
        return fail(ErrorCode.UNAUTHORIZED, '仅项目群支持群公告')
      }
      const ann = entry.announcement
      const currentRev = ann?.rev ?? 0
      if (seenRev !== undefined) {
        if (!ann || seenRev !== currentRev) {
          return fail(ErrorCode.REV_CONFLICT, '群公告版本已变化', true, {
            currentRev,
          })
        }
        if (ann.seenRev < seenRev) {
          ann.seenRev = seenRev
          const eventSeq = entry.chat.nextEventSeq
          this.emitChatEvent(chatId, {
            v: 1,
            chatId,
            eventSeq,
            at: Date.now(),
            runId: null,
            generation: null,
            sourceSeq: null,
            kind: 'chat.changed',
            payload: { reason: 'announcement', rev: entry.chat.rev },
          })
          this.notifyGlobal()
        }
      }
      const view: AnnouncementView = {
        chatId,
        chatRev: entry.chat.rev,
        rev: currentRev,
        content: ann?.content ?? '',
        updatedAt: ann?.updatedAt ?? null,
      }
      return ok(view)
    },

    update: async ({ chatId, expectedChatRev, expectedRev, content }) => {
      const entry = this.chats.get(chatId)
      if (!entry || entry.chat.kind !== 'project') {
        return fail(ErrorCode.UNAUTHORIZED, '仅项目群支持群公告')
      }
      const currentRev = entry.announcement?.rev ?? 0
      if (entry.chat.rev !== expectedChatRev) {
        return fail(ErrorCode.REV_CONFLICT, '群聊信息刚被更新，请先加载最新内容', true, {
          currentRev: entry.chat.rev,
        })
      }
      if (currentRev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '群公告刚被更新，请先加载最新内容', true, {
          currentRev,
        })
      }
      if (utf8ByteLength(content) > 4096) {
        return fail(ErrorCode.INVALID, '群公告不能超过 4096 字节，请精简后再保存')
      }
      const now = Date.now()
      const nextRev = currentRev + 1
      const isClearing = content.trim().length === 0
      const normalized = isClearing ? '' : content
      entry.announcement = {
        rev: nextRev,
        seenRev: nextRev,
        content: normalized,
        updatedAt: now,
      }
      entry.chat = { ...entry.chat, rev: entry.chat.rev + 1 }
      const eventSeq = entry.chat.nextEventSeq
      this.emitChatEvent(chatId, {
        v: 1,
        chatId,
        eventSeq,
        at: now,
        runId: null,
        generation: null,
        sourceSeq: null,
        kind: 'chat.changed',
        payload: { reason: 'announcement', rev: entry.chat.rev },
      })
      this.notifyGlobal()
      return ok({
        chatId,
        chatRev: entry.chat.rev,
        rev: nextRev,
        content: normalized,
        updatedAt: now,
      })
    },
  }

  /* ==========================================================================
   * Phase 2 C1 & C3: Controlled Assets (Pick, Preview, SaveAs)
   * ======================================================================== */
  public asset: Api['asset'] = {
    pick: async ({ chatId, kind }) => {
      if (!this.chats.has(chatId)) return fail(ErrorCode.NOT_FOUND, '会话不存在')
      const idx = this.assetPickCursor++
      const pickId = makeMockId()
      const expiresAt = Date.now() + 5 * 60_000

      if (kind === 'image') {
        const samples: { name: string; bytes: number; artKind: MockImageArtKind }[] = [
          { name: 'screen-draft.png', bytes: 42_600, artKind: 'picked' },
          { name: 'arch-flow.png', bytes: 51_800, artKind: 'architecture' },
          { name: 'layout-check.png', bytes: 38_400, artKind: 'ui-mockup' },
        ]
        const chosen = samples[idx % samples.length]!
        const meta: FileMeta = {
          kind: 'image',
          mime: 'image/png',
          name: chosen.name,
          bytes: chosen.bytes,
          ext: 'png',
          width: 1200,
          height: 750,
        }
        this.pickedAssets.set(pickId, {
          pickId,
          chatId,
          expiresAt,
          payload: { meta, artKind: chosen.artKind },
        })
        return ok({ ...meta, pickId, expiresAt })
      }

      const textSamples = [
        {
          name: 'api-notes.md',
          ext: 'md',
          content: '# 接口评审要点\n\n- 所有写操作使用乐观锁版本号。\n- 列表接口统一采用游标分页。',
        },
        {
          name: 'quota-helper.ts',
          ext: 'ts',
          content: 'export function isWithinQuota(used: number, max: number): boolean {\n  return Number.isFinite(used) && used >= 0 && used < max\n}\n',
        },
      ]
      const chosen = textSamples[idx % textSamples.length]!
      const meta: FileMeta = {
        kind: 'file',
        mime: 'text/plain',
        name: chosen.name,
        bytes: utf8ByteLength(chosen.content),
        ext: chosen.ext,
      }
      this.pickedAssets.set(pickId, {
        pickId,
        chatId,
        expiresAt,
        payload: { meta, textContent: chosen.content },
      })
      return ok({ ...meta, pickId, expiresAt })
    },

    preview: async (input) => {
      const entry = this.chats.get(input.chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '会话不可访问')

      let payload: InternalAttachmentPayload | undefined
      if (input.kind === 'picked') {
        const picked = this.pickedAssets.get(input.pickId)
        if (!picked || picked.chatId !== input.chatId || picked.expiresAt < Date.now()) {
          return fail(ErrorCode.APPROVAL_EXPIRED, '待选附件已过期，请重新选择')
        }
        payload = picked.payload
      } else if (input.kind === 'message') {
        payload = this.attachmentPayloads.get(input.attachmentId)
      } else {
        const gf = entry.groupFiles.find(
          (g) => g.id === input.groupFileId && g.removedAt === null && g.rev === input.expectedRev,
        )
        if (!gf) return fail(ErrorCode.NOT_FOUND, '群文件不存在或已移出')
        payload = this.attachmentPayloads.get(gf.attachmentId)
      }

      if (!payload) return fail(ErrorCode.NOT_FOUND, '附件不存在')

      if (input.variant === 'text') {
        if (payload.meta.kind !== 'file') {
          return fail(ErrorCode.INVALID, '该附件不支持文本预览')
        }
        return ok({ kind: 'text', text: payload.textContent ?? '' })
      }

      if (payload.meta.kind !== 'image') {
        return fail(ErrorCode.INVALID, '该附件不是图片')
      }
      const previewId = makeMockId()
      this.previewArtById.set(previewId, payload.artKind ?? 'ui-mockup')
      return ok({
        kind: 'image',
        variant: input.variant as PreviewVariant,
        previewId,
        expiresAt: Date.now() + 60_000,
      })
    },

    saveAs: async (input) => {
      const entry = this.chats.get(input.chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '无权访问该附件')
      if (input.kind === 'message') {
        if (!this.attachmentPayloads.has(input.attachmentId)) {
          return fail(ErrorCode.NOT_FOUND, '附件不存在')
        }
        return ok({ saved: true })
      }
      const gf = entry.groupFiles.find(
        (g) => g.id === input.groupFileId && g.removedAt === null,
      )
      if (!gf) return fail(ErrorCode.NOT_FOUND, '群文件不存在')
      return ok({ saved: true })
    },
  }

  /* ==========================================================================
   * Phase 2 C3: Group Files
   * ======================================================================== */
  public groupFile: Api['groupFile'] = {
    list: async ({ chatId, filter, query, afterId }) => {
      const entry = this.chats.get(chatId)
      if (!entry || entry.chat.kind !== 'project') {
        return fail(ErrorCode.UNAUTHORIZED, '仅项目群支持群文件')
      }
      const q = (query ?? '').trim().toLowerCase()
      const filtered = entry.groupFiles
        .filter((gf) => gf.removedAt === null)
        .filter((gf) => (filter === 'all' ? true : gf.kind === filter))
        .filter((gf) => (!q ? true : gf.name.toLowerCase().includes(q)))
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))

      let startIdx = 0
      if (afterId) {
        const idx = filtered.findIndex((gf) => gf.id === afterId)
        startIdx = idx >= 0 ? idx + 1 : filtered.length
      }
      const page = filtered.slice(startIdx, startIdx + 30).map(({ removedAt: _r, ...rest }) => rest)
      const next = startIdx + 30 < filtered.length ? (page[page.length - 1]?.id ?? null) : null
      return ok({ items: page, next, total: filtered.length })
    },

    apply: async (input) => {
      const entry = this.chats.get(input.chatId)
      if (!entry || entry.chat.kind !== 'project') {
        return fail(ErrorCode.UNAUTHORIZED, '仅项目群支持群文件')
      }
      if (input.op === 'save') {
        const existing = entry.groupFiles.find(
          (gf) => gf.attachmentId === input.attachmentId && gf.removedAt === null,
        )
        if (existing) {
          return ok({ id: existing.id, rev: existing.rev, removed: false })
        }
        const sourceMsg = entry.messages.find((m) =>
          m.attachments.some((a) => a.attachmentId === input.attachmentId),
        )
        const att = sourceMsg?.attachments.find((a) => a.attachmentId === input.attachmentId)
        if (!sourceMsg || !att || sourceMsg.authorContactId !== null) {
          return fail(ErrorCode.UNAUTHORIZED, '只能将本人在本群分享的原始附件存为群文件')
        }
        const gf: GroupFile & { removedAt: number | null } = {
          ...(att.kind === 'image'
            ? {
                kind: 'image',
                mime: 'image/png',
                width: att.width,
                height: att.height,
                name: att.name,
                bytes: att.bytes,
                ext: att.ext,
              }
            : {
                kind: 'file',
                mime: 'text/plain',
                name: att.name,
                bytes: att.bytes,
                ext: att.ext,
              }),
          id: makeMockId(),
          chatId: entry.chat.id,
          messageId: sourceMsg.id,
          attachmentId: att.attachmentId,
          rev: 1,
          createdAt: Date.now(),
          uploader: '我',
          removedAt: null,
        }
        entry.groupFiles.unshift(gf)
        const eventSeq = entry.chat.nextEventSeq
        this.emitChatEvent(entry.chat.id, {
          v: 1,
          chatId: entry.chat.id,
          eventSeq,
          at: Date.now(),
          runId: null,
          generation: null,
          sourceSeq: null,
          kind: 'chat.changed',
          payload: { reason: 'groupFiles', rev: entry.chat.rev },
        })
        this.notifyGlobal()
        return ok({ id: gf.id, rev: gf.rev, removed: false })
      }

      // op === 'remove'
      const target = entry.groupFiles.find((gf) => gf.id === input.groupFileId && gf.removedAt === null)
      if (!target) return fail(ErrorCode.NOT_FOUND, '群文件记录不存在')
      if (target.rev !== input.expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '群文件列表已更新，请重试', true, { currentRev: target.rev })
      }
      target.removedAt = Date.now()
      target.rev += 1
      const eventSeq = entry.chat.nextEventSeq
      this.emitChatEvent(entry.chat.id, {
        v: 1,
        chatId: entry.chat.id,
        eventSeq,
        at: Date.now(),
        runId: null,
        generation: null,
        sourceSeq: null,
        kind: 'chat.changed',
        payload: { reason: 'groupFiles', rev: entry.chat.rev },
      })
      this.notifyGlobal()
      return ok({ id: target.id, rev: target.rev, removed: true })
    },
  }

  /* ==========================================================================
   * Phase 2 C5: Diff Detail & Verified Rollback
   * ======================================================================== */
  public diff: Api['diff'] = {
    getDetail: async ({ chatId, diffId, expectedRev, index, offset }) => {
      const entry = this.chats.get(chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '会话不可访问')
      const msg = entry.messages.find((m) => m.diffSummary?.id === diffId)
      const summary = msg?.diffSummary
      if (!summary) return fail(ErrorCode.NOT_FOUND, '未找到改动记录')
      if (summary.rev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '改动状态已更新，请刷新查看', true, {
          currentRev: summary.rev,
        })
      }
      const fileEntry = summary.files.find((f) => f.index === index)
      if (!fileEntry || fileEntry.restricted) {
        return fail(ErrorCode.UNAUTHORIZED, '该文件内容受限，暂不展示详情')
      }
      const detail = this.diffDetails.get(diffId)
      const page = detail?.pagesByIndex.get(index)
      if (!page) return fail(ErrorCode.NOT_FOUND, '未找到文件改动详情')
      if (offset > 0) {
        return ok({ ...page, rev: summary.rev, hunks: [], truncated: false, next: null })
      }
      return ok({ ...page, rev: summary.rev })
    },

    checkRollback: async ({ chatId, diffId, expectedRev }) => {
      const entry = this.chats.get(chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '会话不可访问')
      const msg = entry.messages.find((m) => m.diffSummary?.id === diffId)
      const summary = msg?.diffSummary
      if (!summary) return fail(ErrorCode.NOT_FOUND, '未找到改动记录')
      if (summary.rev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '改动状态已更新', true, { currentRev: summary.rev })
      }
      if (summary.state !== 'applied' || !summary.canRollback) {
        return ok({ canRollback: false, driftedFiles: [{ index: null, reason: 'unverified' }] })
      }
      const ws = entry.workspaceId ? this.workspaces.get(entry.workspaceId) : undefined
      if (ws && (ws.lockState === 'writing' || ws.lockState === 'blocked')) {
        return fail(ErrorCode.LOCK_CONFLICT, '目录正忙或等待核实，请稍后再试', true)
      }
      const detail = this.diffDetails.get(diffId)
      if (detail?.driftedFiles && detail.driftedFiles.length > 0) {
        summary.state = 'drifted'
        summary.canRollback = false
        summary.rev += 1
        const eventSeq = entry.chat.nextEventSeq
        this.emitChatEvent(chatId, {
          v: 1,
          chatId,
          eventSeq,
          at: Date.now(),
          runId: null,
          generation: null,
          sourceSeq: null,
          kind: 'chat.changed',
          payload: { reason: 'diff', rev: entry.chat.rev },
        })
        this.notifyGlobal()
        return ok({ canRollback: false, driftedFiles: detail.driftedFiles.map((d) => ({ ...d })) })
      }
      const checkId = makeMockId()
      const expiresAt = Date.now() + 60_000
      this.rollbackChecks.set(checkId, { diffId, expiresAt })
      const affectedFiles = summary.files
        .filter((f): f is Extract<typeof f, { restricted: false }> => !f.restricted)
        .map((f) => ({
          index: f.index,
          action: f.op === 'create' ? ('remove_created' as const) : ('restore' as const),
        }))
      return ok({ canRollback: true, checkId, expiresAt, affectedFiles })
    },

    rollback: async ({ chatId, diffId, expectedRev, checkId }) => {
      const entry = this.chats.get(chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '会话不可访问')
      const msg = entry.messages.find((m) => m.diffSummary?.id === diffId)
      const summary = msg?.diffSummary
      if (!summary) return fail(ErrorCode.NOT_FOUND, '未找到改动记录')
      if (summary.state === 'rolled_back') {
        return ok({ diffId, rev: summary.rev, state: 'rolled_back' })
      }
      if (summary.rev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '改动状态已更新', true, { currentRev: summary.rev })
      }
      const ticket = this.rollbackChecks.get(checkId)
      this.rollbackChecks.delete(checkId)
      if (!ticket || ticket.diffId !== diffId || ticket.expiresAt < Date.now()) {
        return fail(ErrorCode.APPROVAL_EXPIRED, '撤回确认已过期，请重新检查')
      }
      const detail = this.diffDetails.get(diffId)
      if (detail?.driftedFiles && detail.driftedFiles.length > 0) {
        summary.state = 'drifted'
        summary.canRollback = false
        summary.rev += 1
        return failRollbackConflict(detail.driftedFiles.map((d) => ({ ...d })))
      }
      summary.state = 'rolled_back'
      summary.canRollback = false
      summary.rev += 1
      const eventSeq = entry.chat.nextEventSeq
      this.emitChatEvent(chatId, {
        v: 1,
        chatId,
        eventSeq,
        at: Date.now(),
        runId: null,
        generation: null,
        sourceSeq: null,
        kind: 'chat.changed',
        payload: { reason: 'rollback', rev: entry.chat.rev },
      })
      this.notifyGlobal()
      return ok({ diffId, rev: summary.rev, state: 'rolled_back' })
    },
  }

  /* ==========================================================================
   * Phase 2 C7: Inspect & Recheck Blocked Workspace
   * ======================================================================== */
  public workspace: Api['workspace'] = {
    inspectBlock: async (input) => {
      const entry = this.chats.get(input.chatId)
      if (!entry || entry.workspaceId !== input.workspaceId) {
        return fail(ErrorCode.UNAUTHORIZED, '无权核实该目录')
      }
      const ws = this.workspaces.get(input.workspaceId)
      if (!ws) return fail(ErrorCode.NOT_FOUND, '未找到绑定目录')
      if (ws.bindingRev !== input.expectedBindingRev) {
        return fail(ErrorCode.REV_CONFLICT, '目录绑定状态已更新', true, { currentRev: ws.bindingRev })
      }

      const blockedRun = entry.runs.find(
        (r) =>
          r.state === 'stop_unverified' ||
          (r.state === 'reconciling' && r.error === ErrorCode.STOP_UNVERIFIED),
      )

      if (ws.lockState !== 'blocked' && !blockedRun) {
        const clear: WorkspaceBlockInspection = {
          blocked: false,
          target: null,
          contactName: null,
          providerLabel: null,
          interruptedAt: null,
          actionSummary: null,
          unexpectedPaths: [],
          processState: 'unknown',
          reason: 'clear',
          canConfirm: false,
        }
        return ok(clear)
      }

      if (!blockedRun) {
        const unavailable: WorkspaceBlockInspection = {
          blocked: true,
          target: null,
          contactName: null,
          providerLabel: null,
          interruptedAt: null,
          actionSummary: null,
          unexpectedPaths: [],
          processState: 'unknown',
          reason: 'unavailable',
          canConfirm: false,
        }
        return ok(unavailable)
      }

      const dispatch = entry.dispatches.find((d) => d.id === blockedRun.dispatchId)
      const contact = dispatch ? this.contactList.find((c) => c.id === dispatch.contactId) : undefined
      const ep = contact ? this.allActiveEndpoints.find((e) => e.id === contact.endpointId) : undefined
      const providerLabel =
        ep?.provider === 'codex'
          ? 'Codex 本机服务'
          : ep?.provider === 'claude-code'
            ? 'Claude Code 本机服务'
            : ep?.provider === 'api'
              ? `${ep.label} API 服务`
              : 'Antigravity 本机服务'

      const sim = this.blockSimulations.get(ws.id) ?? {
        mode: 'exited' as const,
        actionSummary: dispatch?.createPath ? `准备新建 ${dispatch.createPath}` : '准备写入项目文件',
        interruptedAt: Date.now() - 300_000,
        unexpectedPaths: [],
      }

      if (input.mode === 'inspect') {
        const inspectResult: WorkspaceBlockInspection = {
          blocked: true,
          target: { runId: blockedRun.id, generation: blockedRun.generation },
          contactName: contact?.displayName ?? '群成员',
          providerLabel,
          interruptedAt: sim.interruptedAt,
          actionSummary: sim.actionSummary,
          unexpectedPaths: [...sim.unexpectedPaths],
          processState: 'unknown',
          reason: 'pending',
          canConfirm: false,
        }
        return ok(inspectResult)
      }

      // mode === 'recheck'
      if (input.runId !== blockedRun.id || input.generation !== blockedRun.generation) {
        return fail(ErrorCode.STALE_GENERATION, '待核实任务已变化，请刷新')
      }

      if (sim.mode === 'alive') {
        return ok({
          blocked: true,
          target: { runId: blockedRun.id, generation: blockedRun.generation },
          contactName: contact?.displayName ?? '群成员',
          providerLabel,
          interruptedAt: sim.interruptedAt,
          actionSummary: sim.actionSummary,
          unexpectedPaths: [...sim.unexpectedPaths],
          processState: 'alive',
          reason: 'alive',
          canConfirm: false,
        })
      }

      if (sim.mode === 'drift') {
        return ok({
          blocked: true,
          target: { runId: blockedRun.id, generation: blockedRun.generation },
          contactName: contact?.displayName ?? '群成员',
          providerLabel,
          interruptedAt: sim.interruptedAt,
          actionSummary: sim.actionSummary,
          unexpectedPaths: sim.unexpectedPaths.length > 0 ? [...sim.unexpectedPaths] : ['src/theme-check.ts'],
          processState: 'exited',
          reason: 'drift',
          canConfirm: false,
        })
      }

      if (sim.mode === 'evidence_missing') {
        return ok({
          blocked: true,
          target: { runId: blockedRun.id, generation: blockedRun.generation },
          contactName: contact?.displayName ?? '群成员',
          providerLabel,
          interruptedAt: sim.interruptedAt,
          actionSummary: sim.actionSummary,
          unexpectedPaths: [],
          processState: 'unknown',
          reason: 'evidence_missing',
          canConfirm: false,
        })
      }

      const reviewId = makeMockId()
      const expiresAt = Date.now() + 60_000
      this.stopReviewTickets.set(reviewId, {
        chatId: entry.chat.id,
        runId: blockedRun.id,
        generation: blockedRun.generation,
        workspaceId: ws.id,
        expiresAt,
      })

      return ok({
        blocked: true,
        target: { runId: blockedRun.id, generation: blockedRun.generation },
        contactName: contact?.displayName ?? '群成员',
        providerLabel,
        interruptedAt: sim.interruptedAt,
        actionSummary: sim.actionSummary,
        unexpectedPaths: [...sim.unexpectedPaths],
        processState: 'exited',
        reason: 'ready',
        canConfirm: true,
        reviewId,
        expiresAt,
      })
    },
  }

  public groups: Api['groups'] = {
    apply: async (input) => {
      if (input.op === 'create') {
        const nameKey = normalizeGroupNameKey(input.value.name)
        if (!nameKey || nameKey === '未分组') {
          return fail(ErrorCode.DUPLICATE_NAME, '非法或保留分组名')
        }
        if (this.groupList.some((g) => g.nameKey === nameKey)) {
          return fail(ErrorCode.DUPLICATE_NAME, '已存在同名分组')
        }
        const created: ContactGroup = {
          id: makeMockId(),
          name: input.value.name.trim(),
          nameKey,
          sortKey: input.value.sortKey,
          rev: 1,
        }
        this.groupList.push(created)
        this.notifyGlobal()
        return ok({ id: created.id, group: { ...created } })
      }

      if (input.op === 'update') {
        const idx = this.groupList.findIndex((g) => g.id === input.id)
        const existing = idx >= 0 ? this.groupList[idx] : undefined
        if (!existing) return fail(ErrorCode.NOT_FOUND, '分组不存在')
        if (existing.rev !== input.expectedRev) {
          return fail(ErrorCode.REV_CONFLICT, '分组已更新，请刷新', true, {
            currentRev: existing.rev,
          })
        }
        const nameKey = normalizeGroupNameKey(input.value.name)
        if (!nameKey || nameKey === '未分组') {
          return fail(ErrorCode.DUPLICATE_NAME, '非法或保留分组名')
        }
        if (this.groupList.some((g) => g.id !== existing.id && g.nameKey === nameKey)) {
          return fail(ErrorCode.DUPLICATE_NAME, '已存在同名分组')
        }
        const updated: ContactGroup = {
          ...existing,
          name: input.value.name.trim(),
          nameKey,
          sortKey: input.value.sortKey,
          rev: existing.rev + 1,
        }
        this.groupList[idx] = updated
        this.notifyGlobal()
        return ok({ id: updated.id, group: { ...updated } })
      }

      const idx = this.groupList.findIndex((g) => g.id === input.id)
      const existing = idx >= 0 ? this.groupList[idx] : undefined
      if (!existing) return fail(ErrorCode.NOT_FOUND, '分组不存在')
      if (existing.rev !== input.expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '分组已更新，请刷新', true, {
          currentRev: existing.rev,
        })
      }
      this.contactList = this.contactList.map((c) =>
        c.groupId === existing.id ? { ...c, groupId: null, rev: c.rev + 1 } : c,
      )
      this.groupList.splice(idx, 1)
      this.notifyGlobal()
      return ok({ id: existing.id, group: null })
    },
  }

  public contacts: Api['contacts'] = {
    apply: (async (input: ContactChange | Remove) => {
      if (input.op === 'create') {
        const displayName = input.value.displayName.trim()
        if (!displayName) return fail(ErrorCode.INVALID, '请输入昵称')
        if (!this.allActiveEndpoints.some((e) => e.id === input.value.endpointId)) {
          return fail(ErrorCode.NOT_FOUND, '底层服务不存在')
        }
        if (
          input.value.groupId !== null &&
          !this.groupList.some((g) => g.id === input.value.groupId)
        ) {
          return fail(ErrorCode.NOT_FOUND, '分组不存在')
        }
        const created: ContactView = {
          id: makeMockId(),
          endpointId: input.value.endpointId,
          groupId: input.value.groupId,
          displayName,
          avatarAssetId: input.value.avatarAssetId,
          sortKey: input.value.sortKey,
          archivedAt: null,
          rev: 1,
          instructions: input.value.instructions,
        }
        this.contactList.push(created)
        this.memories.set(created.id, {
          memory: input.value.initialMemory ?? '',
          rev: 1,
          conflict: null,
        })
        if (this.onboardingState.required) {
          this.onboardingState = {
            ...this.onboardingState,
            required: false,
            completedAt: Date.now(),
          }
        }
        this.notifyGlobal()
        return ok(this.projectContact(created))
      }

      if (input.op === 'update') {
        const idx = this.contactList.findIndex((c) => c.id === input.id)
        const existing = idx >= 0 ? this.contactList[idx] : undefined
        if (!existing) return fail(ErrorCode.NOT_FOUND, '联系人不存在')
        if (existing.rev !== input.expectedRev) {
          return fail(ErrorCode.REV_CONFLICT, '联系人已被修改', true, {
            currentRev: existing.rev,
          })
        }
        const displayName = input.value.displayName.trim()
        if (!displayName) return fail(ErrorCode.INVALID, '昵称不能为空')
        const updated: ContactView = {
          ...existing,
          endpointId: input.value.endpointId,
          groupId: input.value.groupId,
          displayName,
          avatarAssetId: input.value.avatarAssetId,
          sortKey: input.value.sortKey,
          instructions: input.value.instructions,
          rev: existing.rev + 1,
        }
        this.contactList[idx] = updated

        for (const entry of this.chats.values()) {
          if (entry.chat.kind === 'dm' && entry.chat.dmContactId === updated.id) {
            entry.chat = { ...entry.chat, title: updated.displayName }
          }
        }
        this.notifyGlobal()
        return ok(this.projectContact(updated))
      }

      const idx = this.contactList.findIndex((c) => c.id === input.id)
      const existing = idx >= 0 ? this.contactList[idx] : undefined
      if (!existing) return fail(ErrorCode.NOT_FOUND, '联系人不存在')
      if (existing.rev !== input.expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '联系人已被修改', true, {
          currentRev: existing.rev,
        })
      }
      this.contactList.splice(idx, 1)
      const archived: ArchivedContactView = {
        id: existing.id,
        displayName: existing.displayName,
        avatarAssetId: existing.avatarAssetId,
        archivedAt: Date.now(),
      }
      this.archivedContacts.push(archived)

      for (const entry of this.chats.values()) {
        if (entry.chat.kind === 'project') {
          let changed = false
          entry.members = entry.members.map((m) => {
            if (m.contactId === existing.id && m.leftSeq === null) {
              changed = true
              return { ...m, leftSeq: entry.chat.nextMsgSeq, rev: m.rev + 1 }
            }
            return m
          })
          if (changed) {
            entry.chat = {
              ...entry.chat,
              rev: entry.chat.rev + 1,
              memberRev: entry.chat.memberRev + 1,
            }
          }
        }
      }
      this.notifyGlobal()
      return ok(archived)
    }) as Api['contacts']['apply'],

    readMemory: async ({ contactId }) => {
      const contact = this.contactList.find((c) => c.id === contactId)
      if (!contact) return fail(ErrorCode.UNAUTHORIZED, '无法访问该角色记忆')
      const mem = this.memories.get(contactId) ?? { memory: '', rev: 1, conflict: null }
      return ok({
        memory: mem.memory,
        rev: mem.rev,
        conflict: mem.conflict ? { ...mem.conflict } : null,
      })
    },

    writeMemory: async ({ contactId, expectedRev, memory }) => {
      const contact = this.contactList.find((c) => c.id === contactId)
      if (!contact) return fail(ErrorCode.UNAUTHORIZED, '无法写入该角色记忆')
      const current = this.memories.get(contactId) ?? { memory: '', rev: 1, conflict: null }
      if (current.conflict) {
        return fail(ErrorCode.BASE_CHANGED, '检测到外部编辑，请先处理冲突版本')
      }
      if (current.rev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '该角色记忆已更新，请先刷新重载', true, {
          currentRev: current.rev,
        })
      }
      const nextRev = current.rev + 1
      this.memories.set(contactId, { memory, rev: nextRev, conflict: null })
      return ok({ rev: nextRev })
    },

    decideSuggestion: async (input) => {
      const contact = this.contactList.find((c) => c.id === input.contactId)
      if (!contact) return fail(ErrorCode.UNAUTHORIZED, '无法访问该联系人')
      let foundEntry: InternalChat | null = null
      let foundMsg: MessageV2 | null = null
      for (const entry of this.chats.values()) {
        const msg = entry.messages.find((m) => m.suggestion?.id === input.suggestionId)
        if (msg && msg.suggestion) {
          foundEntry = entry
          foundMsg = msg
          break
        }
      }
      if (!foundEntry || !foundMsg || !foundMsg.suggestion) {
        return fail(ErrorCode.NOT_FOUND, '该记忆建议已处理或已过期')
      }
      const sug = foundMsg.suggestion
      if (sug.contactId !== input.contactId) {
        return fail(ErrorCode.UNAUTHORIZED, '建议与联系人不匹配')
      }
      if (sug.rev !== input.expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '建议状态已更新', true, { currentRev: sug.rev })
      }
      const mem = this.memories.get(input.contactId) ?? { memory: '', rev: 1, conflict: null }
      if (mem.rev !== input.expectedPersonaRev) {
        return fail(ErrorCode.REV_CONFLICT, '角色记忆版本已变化', true, { currentRev: mem.rev })
      }

      if (input.action === 'dismiss') {
        foundMsg.suggestion = null
        const eventSeq = foundEntry.chat.nextEventSeq
        this.emitChatEvent(foundEntry.chat.id, {
          v: 1,
          chatId: foundEntry.chat.id,
          eventSeq,
          at: Date.now(),
          runId: null,
          generation: null,
          sourceSeq: null,
          kind: 'chat.changed',
          payload: { reason: 'suggestion', rev: foundEntry.chat.rev },
        })
        this.notifyGlobal()
        return ok({ rev: mem.rev, status: 'dismissed' })
      }

      if (mem.conflict) {
        return fail(ErrorCode.BASE_CHANGED, '检测到外部编辑，暂未写入记忆')
      }

      const allowedPhrases = MEMORY_PHRASES[sug.preference] as readonly string[]
      const chosenText = input.editedContent ?? sug.content
      if (!allowedPhrases.includes(chosenText)) {
        return fail(ErrorCode.INVALID, '仅支持选择系统提供的偏好措辞')
      }

      const nextMemory = mem.memory.trim()
        ? `${mem.memory.trim()}\n- ${chosenText}`
        : `- ${chosenText}`
      const nextRev = mem.rev + 1
      this.memories.set(input.contactId, { memory: nextMemory, rev: nextRev, conflict: null })
      foundMsg.suggestion = null
      const eventSeq = foundEntry.chat.nextEventSeq
      this.emitChatEvent(foundEntry.chat.id, {
        v: 1,
        chatId: foundEntry.chat.id,
        eventSeq,
        at: Date.now(),
        runId: null,
        generation: null,
        sourceSeq: null,
        kind: 'chat.changed',
        payload: { reason: 'suggestion', rev: foundEntry.chat.rev },
      })
      this.notifyGlobal()
      return ok({ rev: nextRev, status: 'accepted' })
    },

    resolveMemoryConflict: async (input) => {
      const contact = this.contactList.find((c) => c.id === input.contactId)
      if (!contact) return fail(ErrorCode.UNAUTHORIZED, '无权访问该联系人')
      const current = this.memories.get(input.contactId)
      if (!current || !current.conflict || current.conflict.conflictId !== input.conflictId) {
        return fail(ErrorCode.MEMORY_CONFLICT_STALE, '记忆冲突状态已变化，请重新比对', true)
      }
      if (current.rev !== input.expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '角色记忆版本已更新', true, { currentRev: current.rev })
      }
      const nextText =
        input.choice === 'keep'
          ? current.memory
          : input.choice === 'external'
            ? current.conflict.externalContent
            : input.choice === 'merge'
              ? input.memory
              : current.memory
      const nextRev = current.rev + 1
      this.memories.set(input.contactId, {
        memory: nextText,
        rev: nextRev,
        conflict: null,
      })
      return ok({ memory: nextText, rev: nextRev, remaining: false })
    },
  }

  public avatar: Api['avatar'] = {
    presets: async () => ok([...MOCK_PRESET_AVATARS]),
    pick: async () => {
      this.pickCursor = (this.pickCursor + 1) % MOCK_PRESET_AVATARS.length
      const chosen = MOCK_PRESET_AVATARS[this.pickCursor] ?? MOCK_PRESET_AVATARS[0]!
      return ok({ avatarAssetId: chosen })
    },
  }

  public directory: Api['directory'] = {
    pick: async () => {
      const sampleDirs = ['…/yxin-workspace', '…/ai-workbench', '…/demo-service', '…/docs-site']
      const displayPath = sampleDirs[this.dirPickCursor % sampleDirs.length] ?? '…/project'
      this.dirPickCursor += 1
      const pickId = makeMockId()
      const expiresAt = Date.now() + 5 * 60_000
      this.pendingPicks.set(pickId, { displayPath, expiresAt })
      return ok({ pickId, displayPath, expiresAt })
    },
    reveal: async ({ workspaceId }) => {
      if (!this.workspaces.has(workspaceId)) {
        return fail(ErrorCode.UNAUTHORIZED, '未找到对应目录授权')
      }
      return ok(undefined)
    },
  }

  public conversation: Api['conversation'] = {
    apply: async (input) => {
      if (input.op === 'read') {
        const entry = this.chats.get(input.id)
        if (!entry) return fail(ErrorCode.NOT_FOUND, '会话不存在')
        const maxAllowed = entry.chat.nextMsgSeq - 1
        const nextRead = Math.min(Math.max(entry.chat.lastReadMsgSeq, input.throughMsgSeq), maxAllowed)
        entry.chat = { ...entry.chat, lastReadMsgSeq: nextRead }
        this.notifyGlobal()
        return ok({ ...entry.chat })
      }

      if (input.op === 'create') {
        if (input.value.kind === 'dm') {
          const dmTargetId = input.value.contactId
          const contact = this.contactList.find((c) => c.id === dmTargetId)
          if (!contact) return fail(ErrorCode.NOT_FOUND, '联系人不存在')
          for (const entry of this.chats.values()) {
            if (entry.chat.kind === 'dm' && entry.chat.dmContactId === contact.id) {
              return ok({ ...entry.chat })
            }
          }
          const chatId = makeMockId()
          const chat: Conversation = {
            id: chatId,
            kind: 'dm',
            title: contact.displayName,
            dmContactId: contact.id,
            workspaceId: null,
            memberRev: 1,
            rev: 1,
            nextMsgSeq: 1,
            nextEventSeq: 1,
            lastReadMsgSeq: 0,
          }
          this.chats.set(chatId, {
            chat,
            workspaceId: null,
            announcement: null,
            groupFiles: [],
            members: [{ chatId, contactId: contact.id, joinedSeq: 1, leftSeq: null, rev: 1 }],
            messages: [],
            dispatches: [],
            runs: [],
            events: [],
            lastAt: Date.now(),
          })
          this.notifyGlobal()
          return ok({ ...chat })
        }

        const title = input.value.title.trim()
        if (!title) return fail(ErrorCode.INVALID, '请输入群聊名称')
        const pick = this.pendingPicks.get(input.value.pickId)
        if (!pick || pick.expiresAt < Date.now()) {
          return fail(ErrorCode.INVALID, '请先选择有效的本地项目目录')
        }
        this.pendingPicks.delete(input.value.pickId)

        const uniqueMembers = [...new Set(input.value.memberIds)].filter((id) =>
          this.contactList.some((c) => c.id === id),
        )
        if (uniqueMembers.length === 0) {
          return fail(ErrorCode.INVALID, '请至少选择 1 位 AI 成员')
        }

        const workspaceId = makeMockId()
        this.workspaces.set(workspaceId, {
          id: workspaceId,
          displayPath: pick.displayPath,
          bindingRev: 1,
          lockState: 'idle',
        })

        const chatId = makeMockId()
        const chat: Conversation = {
          id: chatId,
          kind: 'project',
          title,
          dmContactId: null,
          workspaceId,
          memberRev: 1,
          rev: 1,
          nextMsgSeq: 1,
          nextEventSeq: 1,
          lastReadMsgSeq: 0,
        }
        this.chats.set(chatId, {
          chat,
          workspaceId,
          announcement: null,
          groupFiles: [],
          members: uniqueMembers.map((contactId) => ({
            chatId,
            contactId,
            joinedSeq: 1,
            leftSeq: null,
            rev: 1,
          })),
          messages: [],
          dispatches: [],
          runs: [],
          events: [],
          lastAt: Date.now(),
        })
        this.notifyGlobal()
        return ok({ ...chat })
      }

      const entry = this.chats.get(input.id)
      if (!entry || entry.chat.kind !== 'project') {
        return fail(ErrorCode.NOT_FOUND, '项目群不存在')
      }
      if (entry.chat.rev !== input.expectedRev || entry.chat.memberRev !== input.value.expectedMemberRev) {
        return fail(ErrorCode.REV_CONFLICT, '群设置或成员已变化', true, {
          currentRev: entry.chat.rev,
        })
      }
      const nextTitle = input.value.title.trim()
      if (!nextTitle) return fail(ErrorCode.INVALID, '群名称不能为空')

      const desiredIds = new Set(
        input.value.memberIds.filter((id) => this.contactList.some((c) => c.id === id)),
      )
      const currentActiveIds = new Set(
        entry.members.filter((m) => m.leftSeq === null).map((m) => m.contactId),
      )

      let membersChanged = false
      entry.members = entry.members.map((m) => {
        if (m.leftSeq === null && !desiredIds.has(m.contactId)) {
          membersChanged = true
          return { ...m, leftSeq: entry.chat.nextMsgSeq, rev: m.rev + 1 }
        }
        return m
      })
      for (const id of desiredIds) {
        if (!currentActiveIds.has(id)) {
          membersChanged = true
          entry.members.push({
            chatId: entry.chat.id,
            contactId: id,
            joinedSeq: entry.chat.nextMsgSeq,
            leftSeq: null,
            rev: 1,
          })
        }
      }

      entry.chat = {
        ...entry.chat,
        title: nextTitle,
        rev: entry.chat.rev + 1,
        memberRev: membersChanged ? entry.chat.memberRev + 1 : entry.chat.memberRev,
      }

      const eventSeq = entry.chat.nextEventSeq
      this.emitChatEvent(entry.chat.id, {
        v: 1,
        chatId: entry.chat.id,
        eventSeq,
        at: Date.now(),
        runId: null,
        generation: null,
        sourceSeq: null,
        kind: 'chat.changed',
        payload: { reason: membersChanged ? 'members' : 'settings', rev: entry.chat.rev },
      })
      this.notifyGlobal()
      return ok({ ...entry.chat })
    },
  }

  /* ==========================================================================
   * Phase 3: Onboarding, API Endpoints, History Pagination, App & Window Controls
   * ======================================================================== */
  public onboarding: Api['onboarding'] = {
    read: async () => {
      const items = this.cliEndpoints
        .map((ep) => this.health.get(ep.id))
        .filter((h): h is EndpointHealth => Boolean(h))
        .map((h) => ({ ...h, capabilities: [...h.capabilities] }))
      return ok({
        ...this.onboardingState,
        scan: { status: this.onboardingState.scan.status, items },
      })
    },

    detectCli: async () => {
      const now = Date.now()
      const items: EndpointHealth[] = this.cliEndpoints.map((ep) => {
        const existing = this.health.get(ep.id)
        if (existing) {
          const refreshed: EndpointHealth = {
            ...existing,
            checkedAt: now,
            capabilities: [...existing.capabilities],
          }
          this.health.set(ep.id, refreshed)
          return refreshed
        }
        const fallback: EndpointHealth = {
          endpointId: ep.id,
          configRev: ep.configRev,
          checkedAt: now,
          version: null,
          cli: 'missing',
          auth: 'unknown',
          protocol: 'unknown',
          capabilities: [],
          probeIssue: 'NOT_INSTALLED',
        }
        this.health.set(ep.id, fallback)
        return fallback
      })
      const scan: Scan = { status: 'done', items }
      this.onboardingState = { ...this.onboardingState, scan }
      this.notifyGlobal()
      return ok(scan)
    },

    complete: async ({ mode }) => {
      const hasHistory =
        this.contactList.length > 0 ||
        this.archivedContacts.length > 0 ||
        this.chats.size > 0
      if (!this.onboardingState.required || this.onboardingState.completedAt !== null || hasHistory) {
        this.onboardingState = {
          ...this.onboardingState,
          required: false,
          completedAt: this.onboardingState.completedAt ?? Date.now(),
        }
        this.notifyGlobal()
        return ok({ completed: true })
      }

      if (mode === 'enter_with_samples') {
        const priority: readonly CliView['provider'][] = ['codex', 'antigravity', 'claude-code']
        const readyEp = priority
          .map((p) => this.cliEndpoints.find((ep) => ep.provider === p))
          .find((ep) => {
            if (!ep) return false
            const h = this.health.get(ep.id)
            return Boolean(h && h.cli === 'present' && h.auth === 'verified' && h.protocol === 'ok')
          })
        if (!readyEp) {
          return fail(ErrorCode.ENDPOINT_UNAVAILABLE, '当前没有已就绪的本机工具，无法创建示例好友')
        }
        const devId = makeMockId()
        const reviewId = makeMockId()
        const devContact: ContactView = {
          id: devId,
          endpointId: readyEp.id,
          groupId: null,
          displayName: '开发',
          avatarAssetId: MOCK_PRESET_AVATARS[0] ?? null,
          sortKey: 1024,
          archivedAt: null,
          rev: 1,
          instructions: '按需求给出清晰、简洁、可验证的实现方案与代码。',
        }
        const reviewContact: ContactView = {
          id: reviewId,
          endpointId: readyEp.id,
          groupId: null,
          displayName: '审查',
          avatarAssetId: MOCK_PRESET_AVATARS[1] ?? null,
          sortKey: 2048,
          archivedAt: null,
          rev: 1,
          instructions: '专注检查边界条件、潜在风险与逻辑漏洞，回复简明扼要。',
        }
        this.contactList.push(devContact, reviewContact)
        this.memories.set(devId, { memory: '', rev: 1, conflict: null })
        this.memories.set(reviewId, { memory: '', rev: 1, conflict: null })
        this.onboardingState = {
          ...this.onboardingState,
          required: false,
          completedAt: Date.now(),
        }
        this.notifyGlobal()
        return ok({ completed: true, createdContactIds: [devId, reviewId] })
      }

      this.onboardingState = {
        ...this.onboardingState,
        required: false,
        completedAt: Date.now(),
      }
      this.notifyGlobal()
      return ok({ completed: true })
    },
  }

  private evaluateApiTest(
    apiBase: string,
    model: string,
    access: 'https-key' | 'loopback-none',
    rawKey?: string,
  ): Result<TestResult> {
    if (!validateApiUrl(apiBase, access)) {
      return fail(ErrorCode.INVALID_URL, '接口地址需使用 HTTPS，或仅限本机地址（127.0.0.1 / localhost）')
    }
    const lowerUrl = apiBase.toLowerCase()
    const lowerModel = model.toLowerCase()
    const lowerKey = (rawKey ?? '').toLowerCase()
    if (this.apiTestOverride) {
      const customRes = this.apiTestOverride({
        apiBase,
        model,
        hasBadKey: lowerKey.includes('invalid') || lowerKey.includes('bad'),
      })
      if (customRes) return customRes
    }
    const now = Date.now()
    if (lowerUrl.includes('offline') || lowerUrl.includes('unreachable')) {
      return fail(ErrorCode.NETWORK_ERROR, '暂时无法连接到该地址，请检查网络，或确认本地服务已启动', true)
    }
    if (lowerKey.includes('invalid') || lowerKey.includes('badkey')) {
      return fail(ErrorCode.AUTH_REQUIRED, 'API Key 无效或已过期，请核对后重新粘贴')
    }
    if (lowerModel.includes('missing') || lowerModel.includes('notfound')) {
      return fail(ErrorCode.MODEL_NOT_FOUND, `该服务未找到模型「${model}」或当前账号无调用权限，请检查模型名`)
    }
    if (lowerModel.includes('quota')) {
      return fail(ErrorCode.QUOTA_EXHAUSTED, '服务商提示余额不足或请求受限，请前往对应平台查看账户状态')
    }
    if (lowerModel.includes('rate')) {
      return fail(ErrorCode.RATE_LIMITED, '请求过于频繁，请稍后重试', true)
    }
    if (
      lowerUrl.includes('siliconflow') ||
      lowerUrl.includes('skip-probe') ||
      lowerUrl.includes('no-probe') ||
      lowerModel.includes('skip-probe')
    ) {
      return ok({
        status: 'skipped_unsupported',
        message: SKIP_METADATA_MESSAGE,
        checkedAt: now,
      })
    }
    return ok({
      status: 'metadata_ok',
      latencyMs: access === 'loopback-none' ? 28 : 186,
      checkedAt: now,
    })
  }

  public endpoint: Api['endpoint'] = {
    check: async ({ endpointId, configRev }) => {
      const ep = this.cliEndpoints.find((e) => e.id === endpointId)
      if (!ep) return fail(ErrorCode.NOT_FOUND, '服务不存在')
      if (ep.provider === 'claude-code') {
        const cur = this.health.get(endpointId)
        if (cur?.probeIssue === 'NOT_INSTALLED') {
          const refreshed: EndpointHealth = {
            ...cur,
            checkedAt: Date.now(),
          }
          this.health.set(endpointId, refreshed)
          this.notifyGlobal()
          return ok({ ...refreshed })
        }
      }
      const nextHealth: EndpointHealth = {
        endpointId,
        configRev,
        checkedAt: Date.now(),
        version: ep.provider === 'codex' ? '0.42.0' : ep.provider === 'claude-code' ? '1.0.12' : '1.5.8',
        cli: 'present',
        auth: 'verified',
        protocol: 'ok',
        capabilities: ['stream', 'cancel', 'read', 'write', 'image'],
      }
      this.health.set(endpointId, nextHealth)
      ep.previouslyVerified = true
      this.notifyGlobal()
      return ok({ ...nextHealth })
    },

    listApi: async () =>
      ok(
        this.apiEndpoints
          .filter((ep) => ep.archivedAt === null)
          .map((ep) => ({ ...ep, health: { ...ep.health } })),
      ),

    apply: async (input) => {
      const validateDraft = (draft: CreateApi | ApiDraft): Failure | null => {
        const label = draft.label.trim()
        const model = draft.model.trim()
        if (!label || [...label].length > 64) {
          return fail(ErrorCode.INVALID, '请填写 1–64 字的服务备注名')
        }
        if (!model || [...model].length > 128 || /\s/.test(model)) {
          return fail(ErrorCode.INVALID, '请填写有效的模型名称（不能包含空格）')
        }
        if (!validateApiUrl(draft.apiBase, draft.access)) {
          return fail(ErrorCode.INVALID_URL, '接口地址需使用 HTTPS，或仅限本机地址（127.0.0.1 / localhost）')
        }
        if (draft.secret.op === 'replace') {
          const key = draft.secret.key
          if (!/^[\x21-\x7e]{12,4096}$/.test(key)) {
            return fail(ErrorCode.INVALID, 'API Key 格式无效（需 12 位以上可见字符，不能包含空白）')
          }
          if ([draft.apiBase, label, model].some((v) => v.includes(key))) {
            return fail(ErrorCode.INVALID, '请勿在地址、名称或模型字段中填写密钥')
          }
        }
        return null
      }

      if (input.op === 'create') {
        const invalidErr = validateDraft(input.value)
        if (invalidErr) return invalidErr
        const id = makeMockId()
        const val = input.value
        const base = {
          id,
          provider: 'api' as const,
          label: val.label.trim(),
          apiBase: val.apiBase.trim(),
          model: val.model.trim(),
          apiPreset: val.apiPreset,
          apiProtocol: val.apiProtocol,
          rev: 1,
          configRev: 1,
          archivedAt: null,
          health: {
            endpointId: id,
            configRev: 1,
            checkedAt: null,
            state: 'untested' as const,
            issue: null,
          },
        }
        const created: ApiView =
          val.access === 'loopback-none'
            ? {
                ...base,
                access: 'loopback-none',
                billingKind: 'local_model',
                secretPreview: null,
                hasKey: false,
              }
            : {
                ...base,
                access: 'https-key',
                billingKind: 'api_payg',
                secretPreview: `…${val.secret.key.slice(-4)}`,
                hasKey: true,
              }
        this.apiEndpoints.push(created)
        // First API save atomically completes onboarding (P3-C1)
        if (this.onboardingState.required) {
          this.onboardingState = {
            ...this.onboardingState,
            required: false,
            completedAt: Date.now(),
          }
        }
        this.notifyGlobal()
        return ok({ op: 'create', endpoint: { ...created, health: { ...created.health } } })
      }

      // op === 'update'
      const idx = this.apiEndpoints.findIndex((e) => e.id === input.id && e.archivedAt === null)
      const existing = idx >= 0 ? this.apiEndpoints[idx] : undefined
      if (!existing) return fail(ErrorCode.NOT_FOUND, 'API 服务不存在或已移除')
      if (existing.rev !== input.expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, 'API 服务配置刚刚变更，请刷新后重试', true, {
          currentRev: existing.rev,
        })
      }
      const val = input.value
      const invalidErr = validateDraft(val)
      if (invalidErr) return invalidErr

      if (val.secret.op === 'keep') {
        if (
          existing.access !== val.access ||
          existing.apiProtocol !== val.apiProtocol ||
          existing.apiBase !== val.apiBase.trim()
        ) {
          return fail(ErrorCode.INVALID, '修改接口地址或协议后，请重新粘贴 API Key')
        }
      }

      const configChanged =
        existing.apiBase !== val.apiBase.trim() ||
        existing.model !== val.model.trim() ||
        existing.apiPreset !== val.apiPreset ||
        existing.apiProtocol !== val.apiProtocol ||
        existing.access !== val.access ||
        val.secret.op === 'replace'

      const nextRev = existing.rev + 1
      const nextConfigRev = configChanged ? existing.configRev + 1 : existing.configRev
      const nextHealth = configChanged
        ? {
            endpointId: existing.id,
            configRev: nextConfigRev,
            checkedAt: null,
            state: 'untested' as const,
            issue: null,
          }
        : { ...existing.health }

      const common = {
        id: existing.id,
        provider: 'api' as const,
        label: val.label.trim(),
        apiBase: val.apiBase.trim(),
        model: val.model.trim(),
        apiPreset: val.apiPreset,
        apiProtocol: val.apiProtocol,
        rev: nextRev,
        configRev: nextConfigRev,
        archivedAt: null,
        health: nextHealth,
      }
      const updated: ApiView =
        val.access === 'loopback-none'
          ? {
              ...common,
              access: 'loopback-none',
              billingKind: 'local_model',
              secretPreview: null,
              hasKey: false,
            }
          : {
              ...common,
              access: 'https-key',
              billingKind: 'api_payg',
              secretPreview:
                val.secret.op === 'replace'
                  ? `…${val.secret.key.slice(-4)}`
                  : existing.access === 'https-key'
                    ? existing.secretPreview
                    : null,
              hasKey:
                val.secret.op === 'replace'
                  ? true
                  : existing.access === 'https-key'
                    ? existing.hasKey
                    : false,
            }
      this.apiEndpoints[idx] = updated
      this.notifyGlobal()
      return ok({ op: 'update', endpoint: { ...updated, health: { ...updated.health } } })
    },

    testApi: async (input) => {
      if ('endpointId' in input && input.endpointId) {
        const ep = this.apiEndpoints.find((e) => e.id === input.endpointId && e.archivedAt === null)
        if (!ep) return fail(ErrorCode.NOT_FOUND, 'API 服务不存在')
        if (ep.configRev !== input.configRev) {
          return fail(ErrorCode.REV_CONFLICT, '服务配置已变更，请刷新后再测', true, {
            currentRev: ep.configRev,
          })
        }
        const res = this.evaluateApiTest(ep.apiBase, ep.model, ep.access)
        if (res.ok) {
          ep.health = {
            endpointId: ep.id,
            configRev: ep.configRev,
            checkedAt: res.data.checkedAt,
            state: res.data.status === 'metadata_ok' ? 'metadata-ok' : 'unsupported',
            issue: null,
          }
        } else {
          ep.health = {
            endpointId: ep.id,
            configRev: ep.configRev,
            checkedAt: Date.now(),
            state: 'failed',
            issue: res.error.code as ApiIssue,
          }
        }
        this.notifyGlobal()
        return res
      }

      if (!('draft' in input) || !input.draft) {
        return fail(ErrorCode.INVALID, '缺少待测试配置')
      }
      const draft = input.draft

      // Draft test (new or edit) — NEVER mutates saved config or health
      if ('existingEndpointId' in input && input.existingEndpointId) {
        const existing = this.apiEndpoints.find(
          (e) => e.id === input.existingEndpointId && e.archivedAt === null,
        )
        if (!existing) return fail(ErrorCode.NOT_FOUND, '原 API 服务不存在')
        if (existing.configRev !== input.configRev) {
          return fail(ErrorCode.REV_CONFLICT, '原服务配置已变更，请重新打开编辑', true, {
            currentRev: existing.configRev,
          })
        }
        if (
          draft.secret.op === 'keep' &&
          (existing.access !== draft.access ||
            existing.apiProtocol !== draft.apiProtocol ||
            existing.apiBase !== draft.apiBase.trim())
        ) {
          return fail(ErrorCode.INVALID, '修改接口地址或协议后，请重新粘贴 API Key 再测试')
        }
      }

      const rawKey = draft.secret.op === 'replace' ? draft.secret.key : undefined
      return this.evaluateApiTest(draft.apiBase, draft.model, draft.access, rawKey)
    },

    inspectDelete: async ({ endpointId }) => {
      const ep = this.apiEndpoints.find((e) => e.id === endpointId && e.archivedAt === null)
      if (!ep) return fail(ErrorCode.NOT_FOUND, 'API 服务不存在或已移除')

      const activeAffected = this.contactList
        .filter((c) => c.endpointId === endpointId)
        .sort((a, b) => a.sortKey - b.sortKey || a.id.localeCompare(b.id))

      const hasAnyReference = activeAffected.length > 0
      const disposition: Disposition = hasAnyReference ? 'archive' : 'delete'

      const hasAlternativeReadyEndpoint = this.allActiveEndpoints.some((other) => {
        if (other.id === endpointId) return false
        if (other.provider === 'api') {
          return other.archivedAt === null && (other.health.state === 'ready' || other.health.state === 'metadata-ok')
        }
        const h = this.health.get(other.id)
        return Boolean(h && h.cli === 'present' && h.auth === 'verified' && h.protocol === 'ok')
      })

      const reviewId = makeMockId()
      const expiresAt = Date.now() + 60_000
      this.deleteReviews.set(reviewId, {
        endpointId,
        rev: ep.rev,
        disposition,
        expiresAt,
      })

      const review: DeleteReview = {
        endpointId,
        rev: ep.rev,
        reviewId,
        expiresAt,
        disposition,
        affectedCount: activeAffected.length,
        affectedContacts: activeAffected.slice(0, 5).map((c) => ({
          id: c.id,
          displayName: c.displayName,
          avatarAssetId: c.avatarAssetId,
        })),
        hasAlternativeReadyEndpoint,
      }
      return ok(review)
    },

    deleteApi: async ({ endpointId, expectedRev, reviewId, disposition }) => {
      const idx = this.apiEndpoints.findIndex((e) => e.id === endpointId && e.archivedAt === null)
      const ep = idx >= 0 ? this.apiEndpoints[idx] : undefined
      if (!ep) return fail(ErrorCode.NOT_FOUND, 'API 服务不存在或已移除')
      if (ep.rev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '服务状态已变化，请重新确认', true, { currentRev: ep.rev })
      }
      const ticket = this.deleteReviews.get(reviewId)
      this.deleteReviews.delete(reviewId)
      if (!ticket || ticket.endpointId !== endpointId || ticket.expiresAt < Date.now()) {
        return fail(ErrorCode.APPROVAL_EXPIRED, '删除确认已过期，请重新点击删除')
      }
      if (ticket.rev !== ep.rev || ticket.disposition !== disposition) {
        return fail(ErrorCode.REV_CONFLICT, '关联联系人刚刚发生变化，请重新确认', true)
      }

      if (disposition === 'archive') {
        ep.archivedAt = Date.now()
        ep.rev += 1
        ep.configRev += 1
        if (ep.access === 'https-key') {
          ep.secretPreview = null
          ep.hasKey = false
        }
        this.archivedApiIds.add(ep.id)
      } else {
        this.apiEndpoints.splice(idx, 1)
      }

      this.notifyGlobal()
      return ok({ op: disposition, id: endpointId, cleanup: 'done' })
    },
  }

  public messages: Api['messages'] = {
    listBefore: async ({ chatId, beforeMsgSeq, limit = HISTORY_PAGE_SIZE }) => {
      const entry = this.chats.get(chatId)
      if (!entry) return fail(ErrorCode.NOT_FOUND, '会话不存在')
      if (!Number.isInteger(beforeMsgSeq) || beforeMsgSeq < 1) {
        return fail(ErrorCode.INVALID, '无效的消息游标')
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE_MAX) {
        return fail(ErrorCode.INVALID, '分页大小超出允许范围')
      }
      const earlier = entry.messages.filter((m) => m.msgSeq < beforeMsgSeq)
      const pageMessages = earlier.slice(-limit)
      const sliced = this.slicePage(entry, pageMessages)
      const page: HistoryPage = {
        chatId,
        ...sliced,
        // At earliest boundary with empty result, hasMoreBefore=false and hasMoreAfter=entry.messages.length > 0
        hasMoreAfter: pageMessages.length > 0 ? sliced.hasMoreAfter : entry.messages.length > 0,
        throughEventSeq: entry.chat.nextEventSeq - 1,
        archivedContacts: [...this.archivedContacts],
      }
      return ok(page)
    },

    loadAround: async ({ chatId, targetMsgSeq, radius = HISTORY_RADIUS }) => {
      const entry = this.chats.get(chatId)
      if (!entry) return fail(ErrorCode.NOT_FOUND, '会话不存在')
      if (!Number.isInteger(targetMsgSeq) || targetMsgSeq < 1) {
        return fail(ErrorCode.INVALID, '无效的目标消息序号')
      }
      if (!Number.isInteger(radius) || radius < 1 || radius > HISTORY_RADIUS_MAX) {
        return fail(ErrorCode.INVALID, '加载范围超出允许值')
      }
      const targetIdx = entry.messages.findIndex((m) => m.msgSeq === targetMsgSeq)
      if (targetIdx === -1) {
        return fail(ErrorCode.QUOTE_UNAVAILABLE, '原消息不存在或当前不可见')
      }
      const start = Math.max(0, targetIdx - radius)
      const end = Math.min(entry.messages.length, targetIdx + radius + 1)
      const sliced = this.slicePage(entry, entry.messages.slice(start, end))
      const page: HistoryPage = {
        chatId,
        ...sliced,
        throughEventSeq: entry.chat.nextEventSeq - 1,
        archivedContacts: [...this.archivedContacts],
      }
      return ok(page)
    },
  }

  public app: Api['app'] = {
    info: async () => {
      const info: AppInfo = {
        platform: this.platform,
        version: this.version,
        packaged: false,
        isMaximized: this.isMaximized,
      }
      return ok(info)
    },
    onMenuAction: async (listener) => {
      this.menuActionListeners.add(listener)
      return ok(() => {
        this.menuActionListeners.delete(listener)
      })
    },
  }

  public window: Api['window'] = {
    minimize: async () => {
      this.windowActionLog.push('minimize')
      return ok(undefined)
    },
    toggleMaximize: async () => {
      this.windowActionLog.push('toggleMaximize')
      this.isMaximized = !this.isMaximized
      for (const listener of this.windowStateListeners) {
        listener({ isMaximized: this.isMaximized })
      }
      return ok(undefined)
    },
    close: async () => {
      this.windowActionLog.push('close')
      return ok(undefined)
    },
    onStateChanged: async (listener) => {
      this.windowStateListeners.add(listener)
      return ok(() => {
        this.windowStateListeners.delete(listener)
      })
    },
  }

  public message: Api['message'] = {
    send: async (input) => {
      const entry = this.chats.get(input.chatId)
      if (!entry) return fail(ErrorCode.NOT_FOUND, '会话不存在')
      if (input.expectedRev !== entry.chat.rev) {
        return fail(ErrorCode.REV_CONFLICT, '群成员或设置已变化，请刷新后再发送。', true, {
          currentRev: entry.chat.rev,
        })
      }

      const selectedAttachments = input.attachments ?? []
      if (input.parts.length === 0 && selectedAttachments.length === 0) {
        return fail(ErrorCode.INVALID, '消息不能为空')
      }
      if (selectedAttachments.length > 4) {
        return fail(ErrorCode.ASSET_LIMIT, '单条消息最多附带 4 份附件')
      }

      const activeContactIds = new Set(this.contactList.map((c) => c.id))
      const activeMemberIds = new Set(
        entry.members
          .filter((m) => m.leftSeq === null && activeContactIds.has(m.contactId))
          .map((m) => m.contactId),
      )

      let targetIds: Id[] = []
      if (entry.chat.kind === 'dm') {
        if (!activeContactIds.has(entry.chat.dmContactId)) {
          return fail(ErrorCode.UNAUTHORIZED, '该联系人已归档，无法发送消息')
        }
        targetIds = [entry.chat.dmContactId]
      } else {
        const seen = new Set<Id>()
        for (const p of input.parts) {
          if (p.kind === 'mention' && !seen.has(p.contactId)) {
            if (!activeMemberIds.has(p.contactId)) {
              return fail(ErrorCode.INVALID, '提及的成员不在当前群内')
            }
            seen.add(p.contactId)
            targetIds.push(p.contactId)
          }
        }
      }

      // Resolve selected attachments
      const resolvedAttachments: { att: Attachment; payload: InternalAttachmentPayload; fromPicked: boolean }[] = []
      for (let i = 0; i < selectedAttachments.length; i++) {
        const sel = selectedAttachments[i]!
        if (sel.kind === 'picked') {
          const picked = this.pickedAssets.get(sel.pickId)
          if (!picked || picked.chatId !== input.chatId || picked.expiresAt < Date.now()) {
            return fail(ErrorCode.APPROVAL_EXPIRED, '有待选附件已过期，请重新选择')
          }
          const attachmentId = makeMockId()
          resolvedAttachments.push({
            att: { ...picked.payload.meta, attachmentId, index: i },
            payload: picked.payload,
            fromPicked: true,
          })
        } else if (sel.kind === 'message') {
          const payload = this.attachmentPayloads.get(sel.attachmentId)
          if (!payload) return fail(ErrorCode.NOT_FOUND, '引用的附件不存在')
          const attachmentId = makeMockId()
          resolvedAttachments.push({
            att: { ...payload.meta, attachmentId, index: i },
            payload,
            fromPicked: false,
          })
        } else {
          const gf = entry.groupFiles.find(
            (g) => g.id === sel.groupFileId && g.removedAt === null && g.rev === sel.expectedRev,
          )
          if (!gf) return fail(ErrorCode.REV_CONFLICT, '引用的群文件已变动，请重新选择', true)
          const payload = this.attachmentPayloads.get(gf.attachmentId)
          if (!payload) return fail(ErrorCode.NOT_FOUND, '引用的群文件不可用')
          const attachmentId = makeMockId()
          resolvedAttachments.push({
            att: { ...payload.meta, attachmentId, index: i },
            payload,
            fromPicked: false,
          })
        }
      }

      // Write authorization checks
      const writeFiles: { op: 'create' | 'modify'; path: string }[] = []
      if (input.write) {
        if (entry.chat.kind !== 'project') {
          return fail(ErrorCode.UNAUTHORIZED, '私聊不支持项目文件写入')
        }
        if (targetIds.length !== 1) {
          return fail(ErrorCode.INVALID, '文件写入权限一次只能指定 1 位群成员')
        }
        if ('createPath' in input.write) {
          const pathErr = validateRelativeCreatePath(input.write.createPath)
          if (pathErr) return fail(ErrorCode.UNSAFE_PATH, pathErr)
          writeFiles.push({ op: 'create', path: input.write.createPath.trim() })
        } else {
          if (input.write.files.length === 0 || input.write.files.length > 8) {
            return fail(ErrorCode.INVALID, '一次可指定 1–8 个文件')
          }
          for (const f of input.write.files) {
            const pathErr = validateRelativeCreatePath(f.path)
            if (pathErr) return fail(ErrorCode.UNSAFE_PATH, pathErr)
            writeFiles.push({ op: f.op, path: f.path.trim() })
          }
        }
        const ws = entry.workspaceId ? this.workspaces.get(entry.workspaceId) : undefined
        if (ws && (ws.lockState === 'writing' || ws.lockState === 'blocked')) {
          return fail(ErrorCode.LOCK_CONFLICT, '该目录的写锁仍在占用或核实中。', true, {
            heldMode: 'write',
          })
        }
        const targetContact = this.contactList.find((c) => c.id === targetIds[0])
        const targetEp = targetContact
          ? this.allActiveEndpoints.find((e) => e.id === targetContact.endpointId)
          : undefined
        if (targetEp?.provider === 'api') {
          return fail(ErrorCode.UNAUTHORIZED, 'API 服务当前仅支持聊天与只读参考，不支持直接写项目文件')
        }
        if (this.writeConfirmHandler && targetContact) {
          const allowed = await this.writeConfirmHandler({
            chatTitle: entry.chat.title,
            displayPath: ws?.displayPath ?? '…/project',
            createPath: writeFiles[0]?.path ?? '',
            files: writeFiles,
            targetContactName: targetContact.displayName,
            providerLabel:
              targetEp?.provider === 'codex'
                ? 'Codex 本机服务'
                : targetEp?.provider === 'claude-code'
                  ? 'Claude Code 本机服务'
                  : 'Antigravity 本机服务',
            previewText: partsToPlainText(input.parts, (id) => this.resolveName(id)),
          })
          if (!allowed) {
            return fail(ErrorCode.UNAUTHORIZED, '已取消本次文件写入授权')
          }
        }
      }

      // Check endpoint availability and image capability for all targets
      const hasImage = resolvedAttachments.some((r) => r.att.kind === 'image')
      for (const targetId of targetIds) {
        const contact = this.contactList.find((c) => c.id === targetId)
        if (!contact) return fail(ErrorCode.NOT_FOUND, '联系人不存在')
        const ep = this.allActiveEndpoints.find((e) => e.id === contact.endpointId)
        if (!ep) {
          return fail(ErrorCode.ENDPOINT_UNAVAILABLE, '原 API 服务已移除，请先在联系人名片中重新选择底层服务')
        }
        if (ep.provider === 'api') {
          if (ep.health.state === 'failed') {
            return fail(ErrorCode.ENDPOINT_UNAVAILABLE, '当前 API 服务连接异常，请检查后重试', true)
          }
          if (hasImage) {
            return fail(ErrorCode.ATTACHMENT_UNSUPPORTED, `${contact.displayName} 暂不支持接收图片附件`)
          }
          continue
        }
        const h = this.health.get(contact.endpointId)
        if (!h || h.cli !== 'present' || h.auth !== 'verified' || h.protocol !== 'ok') {
          return fail(ErrorCode.ENDPOINT_UNAVAILABLE, '当前角色所用的本机服务不可用或未登录', true)
        }
        if (hasImage && !h.capabilities.includes('image')) {
          return fail(ErrorCode.ATTACHMENT_UNSUPPORTED, `${contact.displayName} 暂不支持接收图片附件`)
        }
      }

      // Freeze quote if present
      let quote: QuoteSnapshot | null = null
      let quotedAttachments: Attachment[] = []
      if (input.replyToMessageId) {
        const source = entry.messages.find((m) => m.id === input.replyToMessageId)
        if (!source || source.state !== 'complete') {
          return fail(ErrorCode.QUOTE_UNAVAILABLE, '该消息暂不可引用')
        }
        const sourceDispatch = entry.dispatches.find((d) => d.replyId === source.id)
        const sourceRun = sourceDispatch
          ? entry.runs.find((r) => r.dispatchId === sourceDispatch.id)
          : undefined
        quote = {
          sourceMessageId: source.id,
          sourceMsgSeq: source.msgSeq,
          sourceRev: source.rev,
          authorContactId: source.authorContactId,
          authorName: source.authorName,
          parts: source.parts.map((p) => ({ ...p })),
          capturedAt: Date.now(),
          codeVersionId: sourceRun?.outputVersionId ?? null,
        }
        quotedAttachments = source.attachments.map((a) => ({ ...a }))
      }

      // Consume picked tickets & persist attachment payloads
      for (const sel of selectedAttachments) {
        if (sel.kind === 'picked') this.pickedAssets.delete(sel.pickId)
      }
      for (const item of resolvedAttachments) {
        this.attachmentPayloads.set(item.att.attachmentId, item.payload)
      }

      const now = Date.now()
      const inputId = makeMockId()
      const userMsgSeq = entry.chat.nextMsgSeq
      entry.chat = {
        ...entry.chat,
        nextMsgSeq: userMsgSeq + 1,
        lastReadMsgSeq: userMsgSeq,
      }

      const userMessage: MessageV2 = {
        id: inputId,
        chatId: entry.chat.id,
        msgSeq: userMsgSeq,
        clientMsgId: input.clientMsgId,
        authorContactId: null,
        authorName: '我',
        createdAt: now,
        rev: 1,
        state: 'complete',
        parts: input.parts.map((p) => ({ ...p })),
        quote,
        attachments: resolvedAttachments.map((r) => r.att),
        quotedAttachments,
        executionSummary: null,
        diffSummary: null,
        suggestion: null,
      }
      entry.messages.push(userMessage)
      entry.lastAt = now

      // Per C3: project group message with zero mentions atomically saves directly picked attachments to group files
      if (entry.chat.kind === 'project' && targetIds.length === 0) {
        for (const item of resolvedAttachments) {
          if (item.fromPicked) {
            entry.groupFiles.unshift({
              ...(item.att.kind === 'image'
                ? {
                    kind: 'image',
                    mime: 'image/png',
                    width: item.att.width,
                    height: item.att.height,
                    name: item.att.name,
                    bytes: item.att.bytes,
                    ext: item.att.ext,
                  }
                : {
                    kind: 'file',
                    mime: 'text/plain',
                    name: item.att.name,
                    bytes: item.att.bytes,
                    ext: item.att.ext,
                  }),
              id: makeMockId(),
              chatId: entry.chat.id,
              messageId: inputId,
              attachmentId: item.att.attachmentId,
              rev: 1,
              createdAt: now,
              uploader: '我',
              removedAt: null,
            })
          }
        }
      }

      const acceptedTargets: Accepted['targets'] = []

      for (const contactId of targetIds) {
        const contact = this.contactList.find((c) => c.id === contactId)
        if (!contact) continue
        const replyId = makeMockId()
        const dispatchId = makeMockId()
        const runId = makeMockId()
        const replySeq = entry.chat.nextMsgSeq
        entry.chat = { ...entry.chat, nextMsgSeq: replySeq + 1 }

        const replyMessage: MessageV2 = {
          id: replyId,
          chatId: entry.chat.id,
          msgSeq: replySeq,
          clientMsgId: null,
          authorContactId: contact.id,
          authorName: contact.displayName,
          createdAt: now + 10,
          rev: 1,
          state: 'pending',
          parts: [],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        }
        const isPatch = input.write !== undefined && 'files' in input.write
        const dispatch: InternalDispatch = {
          id: dispatchId,
          chatId: entry.chat.id,
          inputId,
          contactId: contact.id,
          joinedSeq: 1,
          replyId,
          cutSeq: userMsgSeq - 1,
          mode: input.write ? 'write' : 'read',
          createPath: input.write && 'createPath' in input.write ? input.write.createPath.trim() : null,
          personaRev: 1,
          memberRev: entry.chat.memberRev,
          workspaceId: entry.workspaceId,
          bindingRev: entry.workspaceId ? 1 : null,
          rev: 1,
          patch: isPatch,
        }
        const run: InternalRun = {
          id: runId,
          dispatchId,
          generation: 1,
          state: 'queued',
          outputVersionId: null,
          error: null,
          manuallyReviewed: false,
        }

        entry.messages.push(replyMessage)
        entry.dispatches.push(dispatch)
        entry.runs.push(run)
        acceptedTargets.push({ contactId, replyId, dispatchId, runId, generation: 1 })

        this.scheduleSimulatedRun(
          entry,
          contact,
          replyMessage,
          dispatch,
          run,
          input.parts,
          quote,
          writeFiles,
          resolvedAttachments.length,
        )
      }

      const acceptedEventSeq = entry.chat.nextEventSeq
      this.emitChatEvent(entry.chat.id, {
        v: 1,
        chatId: entry.chat.id,
        eventSeq: acceptedEventSeq,
        at: now,
        runId: null,
        generation: null,
        sourceSeq: null,
        kind: 'chat.changed',
        payload: { reason: 'accepted', rev: entry.chat.rev },
      })
      this.notifyGlobal()

      return ok({ inputId, targets: acceptedTargets })
    },
  }

  private scheduleSimulatedRun(
    entry: InternalChat,
    contact: ContactView,
    replyMsg: MessageV2,
    dispatch: InternalDispatch,
    run: InternalRun,
    inputParts: readonly MessagePart[],
    quote: QuoteSnapshot | null,
    writeFiles: { op: 'create' | 'modify'; path: string }[],
    attachmentCount: number,
  ): void {
    const ws = entry.workspaceId ? this.workspaces.get(entry.workspaceId) : undefined
    const promptText = partsToPlainText(inputParts, (id) => this.resolveName(id))
    const chunks =
      dispatch.mode === 'write'
        ? [
            `收到，我已按要求处理 ${writeFiles.map((f) => f.path).join('、')}。`,
            `\n核心逻辑已对齐需求并核对边界条件。`,
            `\n改动已应用，可随时点开卡片查看详情或安全撤回。`,
          ]
        : attachmentCount > 0
          ? [
              `已查看你分享的 ${attachmentCount} 份附件。`,
              `\n整体结构清晰，建议保持模块职责单一并补充关键边界测试。`,
            ]
          : quote
            ? [
                `我已结合你引用的「${quote.authorName}」回复完成只读核查。`,
                `\n结论：整体逻辑清晰，边界条件建议重点确认空输入与阈值相等的情况。`,
              ]
            : [
                `收到你的消息：「${promptText.slice(0, 42)}${promptText.length > 42 ? '…' : ''}」。`,
                `\n作为${contact.displayName}，我建议先拆成最小可验证步骤，再按顺序逐项确认。`,
              ]

    let sourceSeq = 1
    const timers: ReturnType<typeof setTimeout>[] = []

    const setLock = (lockState: LockState) => {
      if (ws) {
        this.workspaces.set(ws.id, { ...ws, lockState })
      }
    }

    const pushState = (state: Exclude<RunState, 'succeeded' | 'failed' | 'cancelled'>) => {
      const targetRun = entry.runs.find((r) => r.id === run.id)
      if (
        !targetRun ||
        targetRun.state === 'cancelled' ||
        targetRun.state === 'stopping' ||
        targetRun.state === 'stop_unverified'
      ) {
        return false
      }
      targetRun.state = state
      const eventSeq = entry.chat.nextEventSeq
      this.emitChatEvent(entry.chat.id, {
        v: 1,
        chatId: entry.chat.id,
        eventSeq,
        at: Date.now(),
        runId: run.id,
        generation: run.generation,
        sourceSeq: sourceSeq++,
        kind: 'run.state',
        payload: { replyId: replyMsg.id, state, error: null },
      })
      this.notifyGlobal()
      return true
    }

    timers.push(
      setTimeout(() => {
        if (ws && ws.lockState !== 'blocked') {
          setLock(dispatch.mode === 'write' ? 'writing' : 'reading')
        }
        if (!pushState('running')) return

        // Emit initial folded execution summary step when reading attachments or writing files
        if (dispatch.mode === 'write' || attachmentCount > 0) {
          const steps: ExecutionStepView[] = [
            {
              step: 1,
              kind: 'read',
              label: attachmentCount > 0 ? `查看 ${attachmentCount} 份附带资料` : '核对项目目录与变更范围',
              status: 'running',
              durationMs: null,
              summary: null,
            },
          ]
          this.runTraces.set(run.id, steps)
          const summary: ExecutionSummary = {
            totalSteps: 1,
            state: 'running',
            rev: 1,
            activeLabel: steps[0]!.label,
            doneSummary: null,
            hasFailure: false,
          }
          const targetMsg = entry.messages.find((m) => m.id === replyMsg.id)
          if (targetMsg) {
            targetMsg.executionSummary = summary
            const eventSeq = entry.chat.nextEventSeq
            this.emitChatEvent(entry.chat.id, {
              v: 1,
              chatId: entry.chat.id,
              eventSeq,
              at: Date.now(),
              runId: null,
              generation: null,
              sourceSeq: null,
              kind: 'chat.changed',
              payload: { reason: 'execution', rev: entry.chat.rev, replyId: replyMsg.id, executionSummary: summary },
            })
          }
        }
      }, this.streamDelayMs),
    )

    chunks.forEach((chunk, index) => {
      timers.push(
        setTimeout(() => {
          const targetRun = entry.runs.find((r) => r.id === run.id)
          const targetMsg = entry.messages.find((m) => m.id === replyMsg.id)
          if (!targetRun || !targetMsg || targetRun.state !== 'running') return
          const nextRev = targetMsg.rev + 1
          targetMsg.rev = nextRev
          targetMsg.state = 'streaming'
          if (targetMsg.parts.length === 0) {
            targetMsg.parts.push({ kind: 'text', text: chunk })
          } else if (targetMsg.parts[0]?.kind === 'text') {
            targetMsg.parts[0] = { kind: 'text', text: targetMsg.parts[0].text + chunk }
          }
          entry.lastAt = Date.now()
          const eventSeq = entry.chat.nextEventSeq
          this.emitChatEvent(entry.chat.id, {
            v: 1,
            chatId: entry.chat.id,
            eventSeq,
            at: entry.lastAt,
            runId: run.id,
            generation: run.generation,
            sourceSeq: sourceSeq++,
            kind: 'reply.delta',
            payload: { replyId: replyMsg.id, pos: 0, append: chunk, rev: nextRev },
          })
          this.notifyGlobal()
        }, this.streamDelayMs * (index + 2)),
      )
    })

    timers.push(
      setTimeout(() => {
        const targetRun = entry.runs.find((r) => r.id === run.id)
        const targetMsg = entry.messages.find((m) => m.id === replyMsg.id)
        if (!targetRun || !targetMsg || targetRun.state !== 'running') return
        const nextRev = targetMsg.rev + 1
        targetMsg.rev = nextRev
        targetMsg.state = 'complete'
        const outputVersionId = dispatch.mode === 'write' ? makeMockId() : null
        targetRun.state = 'succeeded'
        targetRun.outputVersionId = outputVersionId
        entry.lastAt = Date.now()
        const usedApiEp = this.apiEndpoints.find(
          (e) => e.id === contact.endpointId && e.archivedAt === null,
        )
        if (usedApiEp && usedApiEp.health.state !== 'ready') {
          usedApiEp.health = {
            ...usedApiEp.health,
            checkedAt: entry.lastAt,
            state: 'ready',
            issue: null,
          }
        }
        if (ws && ws.lockState !== 'blocked') {
          setLock('idle')
        }

        // Complete execution summary + optional diff summary + optional local-rule memory suggestion
        if (dispatch.mode === 'write' || attachmentCount > 0) {
          const finalSteps: ExecutionStepView[] = [
            {
              step: 1,
              kind: 'read',
              label: attachmentCount > 0 ? `查看 ${attachmentCount} 份附带资料` : '核对项目目录与变更范围',
              status: 'done',
              durationMs: 280,
              summary: '已完成内容核对。',
            },
            ...(dispatch.mode === 'write'
              ? [
                  {
                    step: 2,
                    kind: 'write' as const,
                    label: `经确认后写入 ${writeFiles.length} 个文件`,
                    status: 'done' as const,
                    durationMs: 310,
                    summary: writeFiles.map((f) => `${f.op === 'create' ? '新建' : '修改'} ${f.path}`).join('；'),
                  },
                ]
              : []),
          ]
          this.runTraces.set(run.id, finalSteps)
          targetMsg.executionSummary = {
            totalSteps: finalSteps.length,
            state: 'succeeded',
            rev: 2,
            activeLabel: null,
            doneSummary:
              dispatch.mode === 'write'
                ? `已完成 ${finalSteps.length} 步，写入 ${writeFiles.length} 个文件`
                : `已查看 ${attachmentCount} 份资料`,
            hasFailure: false,
          }
        }

        if (dispatch.mode === 'write' && writeFiles.length > 0) {
          const diffId = makeMockId()
          const diffSummary: DiffSummary = {
            id: diffId,
            runId: run.id,
            generation: run.generation,
            bindingRev: dispatch.bindingRev ?? 1,
            rev: 1,
            fileCount: writeFiles.length,
            added: writeFiles.length * 6,
            deleted: writeFiles.filter((f) => f.op === 'modify').length * 2,
            state: 'applied',
            files: writeFiles.map((f, i) => ({
              index: i,
              op: f.op,
              path: f.path,
              added: 6,
              deleted: f.op === 'modify' ? 2 : 0,
              restricted: false,
            })),
            canRollback: true,
          }
          const pages = new Map<number, DiffPage>()
          writeFiles.forEach((f, i) => {
            pages.set(i, {
              index: i,
              rev: 1,
              isBinary: false,
              truncated: false,
              next: null,
              hunks: [
                {
                  oldStart: f.op === 'create' ? 0 : 1,
                  newStart: 1,
                  lines: [
                    ...(f.op === 'modify'
                      ? [{ kind: 'remove' as const, oldLine: 1, newLine: null, text: '// 旧版实现' }]
                      : []),
                    { kind: 'add', oldLine: null, newLine: 1, text: `// 由 ${contact.displayName} 生成：${f.path}` },
                    { kind: 'add', oldLine: null, newLine: 2, text: 'export const ready = true' },
                  ],
                },
              ],
            })
          })
          this.diffDetails.set(diffId, {
            diffId,
            chatId: entry.chat.id,
            runId: run.id,
            generation: run.generation,
            bindingRev: dispatch.bindingRev ?? 1,
            driftedFiles: null,
            pagesByIndex: pages,
          })
          targetMsg.diffSummary = diffSummary
        }

        // Local-rule memory suggestion detection on pure user text
        const detectedPref = !quote && attachmentCount === 0 ? detectLocalPreference(promptText) : null
        if (detectedPref) {
          const mem = this.memories.get(contact.id) ?? { memory: '', rev: 1, conflict: null }
          const sug: MemorySuggestion = {
            id: makeMockId(),
            contactId: contact.id,
            inputId: dispatch.inputId,
            personaRev: mem.rev,
            rev: 1,
            status: 'pending',
            preference: detectedPref.preference,
            content: detectedPref.content,
          } as MemorySuggestion
          targetMsg.suggestion = sug
        }

        const eventSeq = entry.chat.nextEventSeq
        this.emitChatEvent(entry.chat.id, {
          v: 1,
          chatId: entry.chat.id,
          eventSeq,
          at: entry.lastAt,
          runId: run.id,
          generation: run.generation,
          sourceSeq: sourceSeq++,
          kind: 'run.finished',
          payload: {
            replyId: replyMsg.id,
            state: 'succeeded',
            rev: nextRev,
            error: null,
            outputVersionId,
          },
        })
        if (targetMsg.diffSummary || targetMsg.suggestion || targetMsg.executionSummary) {
          const changedSeq = entry.chat.nextEventSeq
          this.emitChatEvent(entry.chat.id, {
            v: 1,
            chatId: entry.chat.id,
            eventSeq: changedSeq,
            at: entry.lastAt + 1,
            runId: null,
            generation: null,
            sourceSeq: null,
            kind: 'chat.changed',
            payload: { reason: targetMsg.diffSummary ? 'diff' : 'suggestion', rev: entry.chat.rev },
          })
        }
        this.activeTimers.delete(run.id)
        this.notifyGlobal()
      }, this.streamDelayMs * (chunks.length + 2)),
    )

    this.activeTimers.set(run.id, timers)
  }

  public run: Api['run'] = {
    cancel: async ({ runId, generation }) => {
      for (const entry of this.chats.values()) {
        const targetRun = entry.runs.find((r) => r.id === runId)
        if (!targetRun) continue
        if (targetRun.generation !== generation) {
          return fail(ErrorCode.STALE_GENERATION, '该次回复已更新')
        }
        if (
          targetRun.state === 'succeeded' ||
          targetRun.state === 'failed' ||
          targetRun.state === 'cancelled'
        ) {
          return ok({ runId, generation, state: targetRun.state })
        }

        const timers = this.activeTimers.get(runId)
        if (timers) {
          for (const t of timers) clearTimeout(t)
          this.activeTimers.delete(runId)
        }

        const dispatch = entry.dispatches.find((d) => d.id === targetRun.dispatchId)
        const replyMsg = dispatch ? entry.messages.find((m) => m.id === dispatch.replyId) : undefined

        targetRun.state = 'cancelled'
        if (replyMsg) {
          replyMsg.rev += 1
          replyMsg.state = 'cancelled'
          const eventSeq = entry.chat.nextEventSeq
          this.emitChatEvent(entry.chat.id, {
            v: 1,
            chatId: entry.chat.id,
            eventSeq,
            at: Date.now(),
            runId,
            generation,
            sourceSeq: 99,
            kind: 'run.finished',
            payload: {
              replyId: replyMsg.id,
              state: 'cancelled',
              rev: replyMsg.rev,
              error: null,
              outputVersionId: null,
            },
          })
        }
        if (entry.workspaceId) {
          const ws = this.workspaces.get(entry.workspaceId)
          if (ws && ws.lockState !== 'blocked') {
            this.workspaces.set(ws.id, { ...ws, lockState: 'idle' })
          }
        }
        this.notifyGlobal()
        return ok({ runId, generation, state: 'cancelled' })
      }
      return fail(ErrorCode.NOT_FOUND, '未找到运行任务')
    },

    getTrace: async ({ chatId, runId, generation, afterStep, expectedRev }) => {
      const entry = this.chats.get(chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '会话不可访问')
      const targetRun = entry.runs.find((r) => r.id === runId && r.generation === generation)
      if (!targetRun) return fail(ErrorCode.NOT_FOUND, '未找到运行记录')
      const dispatch = entry.dispatches.find((d) => d.id === targetRun.dispatchId)
      const replyMsg = dispatch ? entry.messages.find((m) => m.id === dispatch.replyId) : undefined
      const summaryRev = replyMsg?.executionSummary?.rev ?? 1
      if (summaryRev !== expectedRev) {
        return fail(ErrorCode.REV_CONFLICT, '执行过程已更新', true, { currentRev: summaryRev })
      }
      const allSteps = this.runTraces.get(runId) ?? []
      const remaining = allSteps.filter((s) => s.step > afterStep)
      const page = remaining.slice(0, 32).map((s) => ({ ...s }))
      const next = remaining.length > 32 ? (page[page.length - 1]?.step ?? null) : null
      return ok({ steps: page, next, rev: summaryRev })
    },

    verifyStop: async (input) => {
      const entry = this.chats.get(input.chatId)
      if (!entry) return fail(ErrorCode.UNAUTHORIZED, '会话不可访问')
      const targetRun = entry.runs.find(
        (r) => r.id === input.runId && r.generation === input.generation,
      )
      if (!targetRun) return fail(ErrorCode.NOT_FOUND, '未找到对应任务')

      if (targetRun.manuallyReviewed && (targetRun.state === 'cancelled' || targetRun.state === 'failed')) {
        const ws = entry.workspaceId ? this.workspaces.get(entry.workspaceId) : undefined
        return ok({ state: targetRun.state, lockState: ws?.lockState ?? null })
      }

      if (input.workspaceId !== null) {
        const ticket = this.stopReviewTickets.get(input.reviewId)
        this.stopReviewTickets.delete(input.reviewId)
        if (
          !ticket ||
          ticket.chatId !== input.chatId ||
          ticket.runId !== input.runId ||
          ticket.generation !== input.generation ||
          ticket.workspaceId !== input.workspaceId ||
          ticket.expiresAt < Date.now()
        ) {
          return fail(ErrorCode.APPROVAL_EXPIRED, '核实凭据已过期，请重新检测后再确认')
        }
        const sim = this.blockSimulations.get(input.workspaceId)
        if (sim && sim.mode === 'alive') {
          return fail(ErrorCode.STOP_UNVERIFIED, '复检发现后台任务仍在运行，暂不能恢复写入')
        }
        if (sim && sim.mode === 'drift') {
          return fail(ErrorCode.BASE_CHANGED, '复检发现目录文件有新变化，暂不能恢复写入')
        }
      }

      targetRun.state = 'cancelled'
      targetRun.error = null
      targetRun.manuallyReviewed = true

      const dispatch = entry.dispatches.find((d) => d.id === targetRun.dispatchId)
      const replyMsg = dispatch ? entry.messages.find((m) => m.id === dispatch.replyId) : undefined
      if (replyMsg && replyMsg.state !== 'complete') {
        replyMsg.state = 'cancelled'
        replyMsg.rev += 1
      }

      let nextLockState: LockState | null = null
      if (input.workspaceId !== null) {
        const ws = this.workspaces.get(input.workspaceId)
        if (ws) {
          const stillBlocked = entry.runs.some(
            (r) =>
              r.state === 'stop_unverified' ||
              (r.state === 'reconciling' && r.error === ErrorCode.STOP_UNVERIFIED),
          )
          nextLockState = stillBlocked ? 'blocked' : 'idle'
          this.workspaces.set(ws.id, { ...ws, lockState: nextLockState })
        }
        const eventSeq = entry.chat.nextEventSeq
        this.emitChatEvent(entry.chat.id, {
          v: 1,
          chatId: entry.chat.id,
          eventSeq,
          at: Date.now(),
          runId: null,
          generation: null,
          sourceSeq: null,
          kind: 'chat.changed',
          payload: { reason: 'lock', rev: entry.chat.rev },
        })
      }
      this.notifyGlobal()
      return ok({ state: 'cancelled', lockState: nextLockState })
    },
  }

  public subscribe: Api['subscribe'] = async (chatId, afterEventSeq, onEvent) => {
    const entry = this.chats.get(chatId)
    if (!entry) return fail(ErrorCode.NOT_FOUND, '会话不存在')

    let set = this.chatListeners.get(chatId)
    if (!set) {
      set = new Set()
      this.chatListeners.set(chatId, set)
    }
    set.add(onEvent)

    for (const ev of entry.events) {
      if (ev.eventSeq > afterEventSeq) {
        onEvent(ok(ev))
      }
    }

    return ok(() => {
      this.chatListeners.get(chatId)?.delete(onEvent)
    })
  }

  public subscribeChats: Api['subscribeChats'] = async (onChanged) => {
    this.globalListeners.add(onChanged)
    return ok(() => {
      this.globalListeners.delete(onChanged)
    })
  }
}
