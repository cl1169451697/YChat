import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ErrorCode,
  HISTORY_PAGE_SIZE,
  HISTORY_RADIUS,
  type ApiView,
  type ContactGroup,
  type ContactInput,
  type ContactView,
  type DeleteReview,
  type EndpointView,
  type Id,
  type MessagePart,
  type Onboarding,
  type PathRequest,
  type Platform,
  type QuoteSnapshot,
  type Selected,
  type SnapshotV3 as Snapshot,
} from '@shared/contracts'
import { createComposerDraftStore } from '@renderer/lib/composer-drafts'
import {
  createClientMsgId,
  formatApiTestError,
  formatErrorCode,
  isCliEndpoint,
} from '@renderer/lib/format'
import type { MockWriteConfirmRequest } from '@renderer/lib/mock-yxin-client'
import {
  applyLoadedAroundPage,
  applyRunEventToTimeline,
  mergeLeftSnapshot,
  prependHistoryPage,
  type TimelineData,
} from '@renderer/lib/timeline-sync'
import {
  asMockYxinClient,
  getYxinClient,
  type YxinClient,
} from '@renderer/lib/yxin-client'
import { ApiEndpointModal } from './components/ApiEndpointModal'
import type { AvatarMemberLookup } from './components/Avatar'
import { ChatListPanel } from './components/ChatListPanel'
import { ChatWorkspace } from './components/ChatWorkspace'
import { ContactDetailCard } from './components/ContactDetailCard'
import { ContactsListPanel } from './components/ContactsListPanel'
import {
  AddToGroupModal,
  ConfirmActionModal,
  CreateContactModal,
  CreateProjectGroupModal,
  DeleteGroupModal,
  EmptyWorkspaceView,
  Phase2PlaceholderView,
  WriteConfirmDialog,
} from './components/Modals'
import { NavRail, type NavTab } from './components/NavRail'
import { OnboardingView } from './components/OnboardingView'
import { AboutYChatModal, DeleteApiModal } from './components/Phase3Modals'
import { WinWindowControls } from './components/WinWindowControls'

type InitialPreviewOverrides = {
  tab: NavTab
  chatFilter: string | null
  contactFilter: string | null
  openMentionMenu: boolean
  openServicePopover: boolean
  openAddApiModal: boolean
  openWriteConfirmDemo: boolean
  workspaceDemo: 'announcement' | 'group-files' | 'diff' | 'rollback-drift' | 'verify-stop' | null
}

function readPreviewOverrides(): InitialPreviewOverrides {
  if (typeof window === 'undefined' || !window.location?.search) {
    return {
      tab: 'chats',
      chatFilter: null,
      contactFilter: null,
      openMentionMenu: false,
      openServicePopover: false,
      openAddApiModal: false,
      openWriteConfirmDemo: false,
      workspaceDemo: null,
    }
  }
  const params = new URLSearchParams(window.location.search)
  const view = params.get('view')
  const tab: NavTab =
    view === 'contacts' || view === 'favorites' || view === 'discover' ? view : 'chats'
  const demo = params.get('demo')
  const workspaceDemo =
    demo === 'announcement' ||
    demo === 'group-files' ||
    demo === 'diff' ||
    demo === 'rollback-drift' ||
    demo === 'verify-stop'
      ? demo
      : null
  return {
    tab,
    chatFilter: params.get('chat'),
    contactFilter: params.get('contact'),
    openMentionMenu: demo === 'mention',
    openServicePopover: demo === 'service',
    openAddApiModal: demo === 'add-api',
    openWriteConfirmDemo: demo === 'write-confirm',
    workspaceDemo,
  }
}

export default function App({ client: injectedClient }: { client?: YxinClient }) {
  const client = useMemo(() => getYxinClient(injectedClient), [injectedClient])
  const mockClient = useMemo(() => asMockYxinClient(client), [client])
  const preferRemoteProtocol = mockClient === null
  const previewOverrides = useMemo(() => readPreviewOverrides(), [])

  const [activeTab, setActiveTab] = useState<NavTab>(previewOverrides.tab)
  const [listWidth, setListWidth] = useState(240)
  const [searchQuery, setSearchQuery] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [selectedChatId, setSelectedChatId] = useState<Id | null>(null)
  const [selectedContactId, setSelectedContactId] = useState<Id | null>(null)
  const [timeline, setTimeline] = useState<TimelineData | null>(null)
  const [workspaceDemo, setWorkspaceDemo] = useState<InitialPreviewOverrides['workspaceDemo']>(
    previewOverrides.workspaceDemo,
  )
  const [presetAvatars, setPresetAvatars] = useState<Id[]>([])
  const [checkingEndpointIds, setCheckingEndpointIds] = useState<ReadonlySet<Id>>(() => new Set())
  const [servicePopoverOpen, setServicePopoverOpen] = useState(previewOverrides.openServicePopover)

  // Phase 3: Platform info, window state, onboarding, API modals, pagination
  const [platform, setPlatform] = useState<Platform>(
    () => mockClient?.getInitialPlatform() ?? 'darwin',
  )
  const [appVersion, setAppVersion] = useState<string>('0.2.0')
  const [isMaximized, setIsMaximized] = useState<boolean>(false)
  const [onboarding, setOnboarding] = useState<Onboarding | null>(null)
  const [onboardingDetecting, setOnboardingDetecting] = useState(false)
  const [onboardingCompleting, setOnboardingCompleting] = useState(false)
  const [onboardingError, setOnboardingError] = useState<string | null>(null)
  const [apiModal, setApiModal] = useState<{ open: boolean; editing: ApiView | null }>(() => ({
    open: previewOverrides.openAddApiModal,
    editing: null,
  }))
  const [deleteApiTarget, setDeleteApiTarget] = useState<{
    endpoint: ApiView
    review: DeleteReview
  } | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)

  // Composer / workspace transient states
  const [composerBanner, setComposerBanner] = useState<{
    tone: 'warn' | 'info' | 'error'
    text: string
  } | null>(null)
  const [sending, setSending] = useState(false)
  const [awaitingWriteConfirm, setAwaitingWriteConfirm] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  // Modals
  const [createGroupOpen, setCreateGroupOpen] = useState(false)
  const [createContactModal, setCreateContactModal] = useState<{
    open: boolean
    groupId?: Id | null
    endpointId?: Id
    cloneHint?: boolean
  }>({ open: false })
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<{
    group: ContactGroup
    memberCount: number
  } | null>(null)
  const [addToGroupContact, setAddToGroupContact] = useState<ContactView | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<ContactView | null>(null)
  const [removeMemberTarget, setRemoveMemberTarget] = useState<ContactView | null>(null)

  // Mock-mode-only simulated native write confirm dialog
  const [mockWriteConfirm, setMockWriteConfirm] = useState<{
    request: MockWriteConfirmRequest
    resolve: (allow: boolean) => void
  } | null>(() =>
    mockClient && previewOverrides.openWriteConfirmDemo
      ? {
          request: {
            chatTitle: '限额样例协作群',
            displayPath: '…/demo',
            createPath: 'src/limit.ts',
            targetContactName: '老张',
            providerLabel: 'Codex 本机服务',
            previewText: '@老张 请新建 src/limit.ts，实现 allow(n) 只有 n 小于 3 才通过。',
          },
          resolve: () => {},
        }
      : null,
  )

  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [composerDrafts] = useState(createComposerDraftStore)
  const columns = useRef<HTMLDivElement>(null)
  const activeChatIdRef = useRef<Id | null>(null)
  const lastEventSeqRef = useRef<number>(0)
  const leftRefreshInFlightRef = useRef(false)
  const leftRefreshDirtyRef = useRef(false)
  const mountedRef = useRef(true)
  const timelineRef = useRef<TimelineData | null>(null)
  const onboardingSupportedRef = useRef(false)
  const loadingOlderRef = useRef(false)

  // IPC may replay multiple events in one React render. Keep projection and
  // cursor in step synchronously, including during subscription setup.
  const replaceTimeline = useCallback((next: TimelineData | null) => {
    timelineRef.current = next
    lastEventSeqRef.current = next?.throughEventSeq ?? 0
    setTimeline(next)
  }, [])
  const archived = useRef<Snapshot['archivedContacts']>([])

  const showToast = useCallback((text: string) => {
    setToast(text)
    setTimeout(() => {
      setToast((cur) => (cur === text ? null : cur))
    }, 2600)
  }, [])

  // Attach simulated host confirmation sheet strictly when running MockYxinClient
  useEffect(() => {
    if (!mockClient) return
    mockClient.setWriteConfirmHandler(
      (request) =>
        new Promise<boolean>((resolve) => {
          setMockWriteConfirm({ request, resolve })
        }),
    )
    return () => {
      mockClient.setWriteConfirmHandler(null)
    }
  }, [mockClient])

  // Global shortcuts: Cmd+F search, Cmd+, services, Cmd+Shift+A add API
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchInputRef.current?.focus()
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        setServicePopoverOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setApiModal({ open: true, editing: null })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  // Serialized left-panel snapshot({}) refresh per contracts.md §5.2
  const refreshLeftSnapshot = useCallback(async () => {
    if (leftRefreshInFlightRef.current) {
      leftRefreshDirtyRef.current = true
      return
    }
    leftRefreshInFlightRef.current = true
    try {
      const res = await client.snapshot({})
      if (!mountedRef.current) return
      if (res.ok) {
        const ids = new Set(res.data.archivedContacts.map((c) => c.id))
        setSnapshot({
          ...res.data,
          archivedContacts: [
            ...res.data.archivedContacts,
            ...archived.current.filter((c) => !ids.has(c.id)),
          ],
        })
        if (onboardingSupportedRef.current) {
          setOnboarding(res.data.onboarding)
        }
        replaceTimeline(mergeLeftSnapshot(timelineRef.current, res.data))
      } else showToast(formatErrorCode(res.error.code, res.error.message))
    } finally {
      leftRefreshInFlightRef.current = false
      if (leftRefreshDirtyRef.current && mountedRef.current) {
        leftRefreshDirtyRef.current = false
        void refreshLeftSnapshot()
      }
    }
  }, [client, replaceTimeline, showToast])

  // Load a specific chat's latest timeline page (HISTORY_PAGE_SIZE = 50) + mark read if unread
  const loadChatTimeline = useCallback(
    async (chatId: Id): Promise<TimelineData | null> => {
      const res = await client.snapshot({ chatId, limit: HISTORY_PAGE_SIZE })
      if (!mountedRef.current || activeChatIdRef.current !== chatId) return null
      if (!res.ok) {
        if (res.error.code !== ErrorCode.INTERNAL) {
          showToast(formatErrorCode(res.error.code, res.error.message))
        }
        return null
      }
      if (!res.data.timeline) return null
      const current = timelineRef.current
      if (
        current?.chat.id === chatId &&
        !current.hasMoreAfter &&
        current.throughEventSeq > res.data.timeline.throughEventSeq
      ) {
        return current
      }
      archived.current = res.data.archivedContacts
      setSnapshot(res.data)
      if (onboardingSupportedRef.current) {
        setOnboarding(res.data.onboarding)
      }
      replaceTimeline(res.data.timeline)

      const summary = res.data.chats.find((c) => c.chat.id === chatId)
      const maxMsgSeq = res.data.timeline.messages.reduce(
        (acc, m) => Math.max(acc, m.msgSeq),
        0,
      )
      if (summary && summary.unread > 0 && maxMsgSeq > res.data.timeline.chat.lastReadMsgSeq) {
        void client.conversation.apply({ op: 'read', id: chatId, throughMsgSeq: maxMsgSeq })
      }
      return res.data.timeline
    },
    [client, showToast, replaceTimeline],
  )

  const timelineChatId = timeline?.chat.id
  // Keep the input and the send button together below the desktop minimum.
  useEffect(() => {
    const row = columns.current
    if (timelineChatId && row && row.scrollWidth > row.clientWidth) row.scrollLeft = row.scrollWidth
  }, [timelineChatId])

  useEffect(() => {
    if (servicePopoverOpen && columns.current) columns.current.scrollLeft = 0
  }, [servicePopoverOpen])

  const refreshTimeline = useCallback(async () => {
    if (timelineChatId && activeChatIdRef.current === timelineChatId)
      await Promise.all([loadChatTimeline(timelineChatId), refreshLeftSnapshot()])
  }, [timelineChatId, loadChatTimeline, refreshLeftSnapshot])

  const handleDetectCli = useCallback(async () => {
    setOnboardingDetecting(true)
    setOnboardingError(null)
    try {
      const res = await client.onboarding.detectCli({})
      if (!mountedRef.current) return
      if (res.ok) {
        setOnboarding((prev) => (prev ? { ...prev, scan: res.data } : prev))
        await refreshLeftSnapshot()
      } else if (res.error.code === ErrorCode.INTERNAL && res.error.message === 'NOT_IMPLEMENTED') {
        // Fallback when Stage 1 CLI-only stub is mounted
        const cliEps = (snapshot?.endpoints ?? []).filter(isCliEndpoint)
        for (const ep of cliEps) {
          await client.endpoint.check({ endpointId: ep.id, configRev: ep.configRev })
        }
        await refreshLeftSnapshot()
      } else {
        const msg = formatErrorCode(res.error.code, res.error.message)
        setOnboardingError(msg)
        showToast(msg)
      }
    } finally {
      if (mountedRef.current) setOnboardingDetecting(false)
    }
  }, [client, refreshLeftSnapshot, showToast, snapshot?.endpoints])

  // Initial bootstrap: subscribeChats, window.onStateChanged, app.onMenuAction, then app.info + onboarding.read + snapshot({})
  useEffect(() => {
    mountedRef.current = true
    let unsubscribeChats: (() => void) | null = null
    let unsubscribeWindowState: (() => void) | null = null
    let unsubscribeMenu: (() => void) | null = null

    async function init() {
      const [subRes, winSubRes, menuSubRes] = await Promise.all([
        client.subscribeChats(() => {
          void refreshLeftSnapshot()
        }),
        client.window.onStateChanged(({ isMaximized: nextMax }) => {
          if (mountedRef.current) setIsMaximized(nextMax)
        }),
        client.app.onMenuAction((action) => {
          if (!mountedRef.current) return
          if (action === 'open-services') {
            setServicePopoverOpen(true)
          } else if (action === 'open-add-api') {
            setApiModal({ open: true, editing: null })
          } else if (action === 'open-about') {
            setAboutOpen(true)
          } else if (action === 'recheck-services') {
            setServicePopoverOpen(true)
            void refreshLeftSnapshot()
          }
        }),
      ])
      if (!mountedRef.current) {
        if (subRes.ok) subRes.data()
        if (winSubRes.ok) winSubRes.data()
        if (menuSubRes.ok) menuSubRes.data()
        return
      }
      if (subRes.ok) unsubscribeChats = subRes.data
      if (winSubRes.ok) unsubscribeWindowState = winSubRes.data
      if (menuSubRes.ok) unsubscribeMenu = menuSubRes.data

      // Re-read app.info() AFTER window.onStateChanged subscription succeeds (ui-spec Window Bar)
      const [infoRes, onboardingRes, snapRes, presetsRes] = await Promise.all([
        client.app.info(),
        client.onboarding.read(),
        client.snapshot({}),
        client.avatar.presets(),
      ])
      if (!mountedRef.current) return

      if (infoRes.ok) {
        setPlatform(infoRes.data.platform)
        setAppVersion(infoRes.data.version)
        setIsMaximized(infoRes.data.isMaximized)
      }

      if (onboardingRes.ok) {
        onboardingSupportedRef.current = true
        setOnboarding(onboardingRes.data)
      } else {
        onboardingSupportedRef.current = false
        setOnboarding(null)
      }

      if (presetsRes.ok) {
        setPresetAvatars(presetsRes.data)
      }

      if (snapRes.ok) {
        setSnapshot(snapRes.data)
        if (snapRes.data.contacts.length > 0) {
          const initialContact =
            previewOverrides.contactFilter === 'conflict'
              ? snapRes.data.contacts.find((c) => c.displayName === '小林') ??
                snapRes.data.contacts[0]
              : snapRes.data.contacts[0]
          setSelectedContactId(initialContact?.id ?? null)
        }
        if (snapRes.data.chats.length > 0) {
          const initialChat =
            previewOverrides.chatFilter === 'blocked'
              ? snapRes.data.chats.find((c) => c.hasStopUnverified) ?? snapRes.data.chats[0]
              : previewOverrides.chatFilter === 'drift'
                ? snapRes.data.chats.find((c) => c.chat.title.includes('产品')) ?? snapRes.data.chats[0]
                : previewOverrides.chatFilter === 'long'
                  ? snapRes.data.chats.find((c) => c.chat.title.includes('600+')) ?? snapRes.data.chats[0]
                  : snapRes.data.chats[0]
          if (initialChat) {
            setSelectedChatId(initialChat.chat.id)
          }
        }
      } else showToast(formatErrorCode(snapRes.error.code, snapRes.error.message))
    }

    void init()

    const onWindowFocus = () => {
      void refreshLeftSnapshot()
    }
    window.addEventListener('focus', onWindowFocus)

    return () => {
      mountedRef.current = false
      window.removeEventListener('focus', onWindowFocus)
      if (unsubscribeChats) unsubscribeChats()
      if (unsubscribeWindowState) unsubscribeWindowState()
      if (unsubscribeMenu) unsubscribeMenu()
    }
  }, [client, previewOverrides.chatFilter, previewOverrides.contactFilter, refreshLeftSnapshot])

  // Subscribe to the active chat's RunEvent stream with dedupe + gap/resync recovery
  useEffect(() => {
    activeChatIdRef.current = activeTab === 'chats' ? selectedChatId : null
    archived.current = []
    replaceTimeline(null)
    setComposerBanner(null)
    if (!selectedChatId || activeTab !== 'chats') return

    let cancelled = false
    let unsub: (() => void) | null = null

    let serial = 0
    async function connectChat(chatId: Id) {
      const attempt = ++serial
      unsub?.()
      unsub = null
      const loaded = await loadChatTimeline(chatId)
      if (cancelled || attempt !== serial || !loaded) return
      const resync = () => connectChat(chatId)
      const attachSubscription = async (afterSeq: number) => {
        const sub = await client.subscribe(chatId, afterSeq, (next) => {
          if (cancelled || attempt !== serial || activeChatIdRef.current !== chatId) return
          if (!next.ok) {
            if (next.error.code === ErrorCode.RESYNC_REQUIRED) {
              void resync()
            }
            return
          }
          const current = timelineRef.current
          if (!current || current.chat.id !== chatId) {
            void resync()
            return
          }
          const outcome = applyRunEventToTimeline(current, lastEventSeqRef.current, next.data)
          if (outcome.status === 'applied') {
            replaceTimeline(outcome.timeline)
          } else if (outcome.status === 'resync') {
            void resync()
          }
        })
        if (cancelled || attempt !== serial) {
          if (sub.ok) sub.data()
        } else if (sub.ok) unsub = sub.data
        else if (sub.error.code === ErrorCode.RESYNC_REQUIRED) void resync()
      }

      await attachSubscription(loaded.throughEventSeq)
    }

    void connectChat(selectedChatId)

    return () => {
      cancelled = true
      if (unsub) unsub()
    }
  }, [activeTab, client, loadChatTimeline, replaceTimeline, selectedChatId])

  // Avatar & name resolver across active + archived contacts
  const resolveMember: AvatarMemberLookup = useCallback(
    (contactId: Id) => {
      const active = snapshot?.contacts.find((c) => c.id === contactId)
      if (active) return { displayName: active.displayName, avatarAssetId: active.avatarAssetId }
      const archived = snapshot?.archivedContacts.find((c) => c.id === contactId)
      if (archived) return { displayName: archived.displayName, avatarAssetId: archived.avatarAssetId }
      return { displayName: '已移除联系人', avatarAssetId: null }
    },
    [snapshot?.archivedContacts, snapshot?.contacts],
  )

  // Resizable left-second list panel handle (220px – 320px)
  const startListResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = listWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(220, Math.min(320, startW + (ev.clientX - startX)))
      setListWidth(next)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  // Phase 3 Handlers: Onboarding complete, API test/delete, history pagination & quote jump
  const handleCompleteOnboarding = async (mode: 'enter' | 'enter_with_samples' | 'skip') => {
    setOnboardingCompleting(true)
    setOnboardingError(null)
    try {
      const res = await client.onboarding.complete({ mode })
      if (!mountedRef.current) return
      if (!res.ok) {
        setOnboardingError(formatErrorCode(res.error.code, res.error.message))
        return
      }
      setOnboarding((prev) =>
        prev ? { ...prev, required: false, completedAt: Date.now() } : prev,
      )
      await refreshLeftSnapshot()
      if (res.data.createdContactIds && res.data.createdContactIds.length > 0) {
        setSelectedContactId(res.data.createdContactIds[0])
        setActiveTab('contacts')
        showToast('已为您创建示例好友「开发」「审查」，随时可发起群聊')
      }
    } finally {
      if (mountedRef.current) setOnboardingCompleting(false)
    }
  }

  const handleTestSavedApi = async (ep: ApiView) => {
    setCheckingEndpointIds((prev) => new Set(prev).add(ep.id))
    try {
      const res = await client.endpoint.testApi({
        endpointId: ep.id,
        configRev: ep.configRev,
      })
      if (!mountedRef.current) return
      await refreshLeftSnapshot()
      if (!res.ok) return formatApiTestError(res.error.code, ep.model)
      return res.data.status === 'skipped_unsupported'
        ? '不支持连接测试，发送时会单独确认。'
        : `连接成功（响应 ${res.data.latencyMs}ms），模型调用权限待确认`
    } finally {
      setCheckingEndpointIds((prev) => {
        const next = new Set(prev)
        next.delete(ep.id)
        return next
      })
    }
  }

  const handleRequestDeleteApi = async (ep: ApiView) => {
    const res = await client.endpoint.inspectDelete({ endpointId: ep.id })
    if (!mountedRef.current) return
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    setServicePopoverOpen(false)
    setDeleteApiTarget({ endpoint: ep, review: res.data })
  }

  const handleConfirmDeleteApi = async () => {
    if (!deleteApiTarget) return
    const { endpoint, review } = deleteApiTarget
    const res = await client.endpoint.deleteApi({
      endpointId: endpoint.id,
      expectedRev: review.rev,
      reviewId: review.reviewId,
      disposition: review.disposition,
    })
    setDeleteApiTarget(null)
    if (!mountedRef.current) return
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
      await refreshLeftSnapshot()
      return
    }
    await refreshLeftSnapshot()
    if (timelineRef.current) {
      await loadChatTimeline(timelineRef.current.chat.id)
    }
    if (res.data.cleanup === 'pending') {
      showToast(`已移除「${endpoint.label}」，本机凭证正在后台清理`)
    } else if (res.data.op === 'archive') {
      showToast(`已停用「${endpoint.label}」，历史聊天与角色记忆已保留`)
    } else {
      showToast(`已删除 API 服务「${endpoint.label}」`)
    }
  }

  const handleLoadOlderMessages = useCallback(async () => {
    const current = timelineRef.current
    if (
      !current ||
      loadingOlderRef.current ||
      !current.hasMoreBefore ||
      current.oldestLoadedMsgSeq === null
    ) {
      return
    }
    const targetChatId = current.chat.id
    const beforeMsgSeq = current.oldestLoadedMsgSeq
    loadingOlderRef.current = true
    setLoadingOlder(true)
    try {
      const res = await client.messages.listBefore({
        chatId: targetChatId,
        beforeMsgSeq,
        limit: HISTORY_PAGE_SIZE,
      })
      if (!mountedRef.current || activeChatIdRef.current !== targetChatId) return
      if (!res.ok) {
        if (res.error.code !== ErrorCode.INTERNAL) {
          showToast(formatErrorCode(res.error.code, res.error.message))
        }
        return
      }
      const latest = timelineRef.current
      if (!latest || latest.chat.id !== targetChatId) return
      if (res.data.archivedContacts.length > 0) {
        const existingIds = new Set(archived.current.map((c) => c.id))
        archived.current = [
          ...archived.current,
          ...res.data.archivedContacts.filter((c) => !existingIds.has(c.id)),
        ]
      }
      const merged = prependHistoryPage(latest, res.data)
      // Do NOT advance live subscription watermark via replaceTimeline
      timelineRef.current = merged
      setTimeline(merged)
    } finally {
      loadingOlderRef.current = false
      if (mountedRef.current) setLoadingOlder(false)
    }
  }, [client, showToast])

  const handleLoadAroundQuote = useCallback(
    async (quote: QuoteSnapshot): Promise<boolean> => {
      const current = timelineRef.current
      if (!current) return false
      const targetChatId = current.chat.id
      const res = await client.messages.loadAround({
        chatId: targetChatId,
        targetMsgSeq: quote.sourceMsgSeq,
        radius: HISTORY_RADIUS,
      })
      if (!mountedRef.current || activeChatIdRef.current !== targetChatId) return false
      if (!res.ok) {
        showToast(formatErrorCode(res.error.code, res.error.message))
        return false
      }
      // Verify sourceMessageId is actually present before scrolling & highlighting (arch §7.1)
      if (!res.data.messages.some((m) => m.id === quote.sourceMessageId)) {
        showToast('原消息已不可见，无法定位')
        return false
      }
      const latest = timelineRef.current
      if (!latest || latest.chat.id !== targetChatId) return false
      if (res.data.archivedContacts.length > 0) {
        const existingIds = new Set(archived.current.map((c) => c.id))
        archived.current = [
          ...archived.current,
          ...res.data.archivedContacts.filter((c) => !existingIds.has(c.id)),
        ]
      }
      const next = applyLoadedAroundPage(latest, res.data)
      timelineRef.current = next
      setTimeline(next)
      return true
    },
    [client, showToast],
  )

  const handleReturnToLatest = useCallback(async () => {
    const current = timelineRef.current
    if (!current) return
    await loadChatTimeline(current.chat.id)
  }, [loadChatTimeline])

  // Handlers
  const handleCheckEndpoint = async (endpoint: EndpointView) => {
    setCheckingEndpointIds((prev) => new Set(prev).add(endpoint.id))
    try {
      const res = await client.endpoint.check({
        endpointId: endpoint.id,
        configRev: endpoint.configRev,
      })
      if (res.ok) {
        await refreshLeftSnapshot()
        showToast('服务状态检测已更新')
      } else {
        if (res.error.code === ErrorCode.PROBE_TIMEOUT) await refreshLeftSnapshot()
        showToast(formatErrorCode(res.error.code, res.error.message))
      }
    } finally {
      setCheckingEndpointIds((prev) => {
        const next = new Set(prev)
        next.delete(endpoint.id)
        return next
      })
    }
  }

  const handleCreateGroup = async (name: string, sortKey: number): Promise<string | null> => {
    const res = await client.groups.apply({ op: 'create', expectedRev: 0, value: { name, sortKey } })
    if (!res.ok) return formatErrorCode(res.error.code, res.error.message)
    await refreshLeftSnapshot()
    showToast(`已新建分组「${name}」`)
    return null
  }

  const handleRenameGroup = async (
    group: ContactGroup,
    nextName: string,
  ): Promise<string | null> => {
    const res = await client.groups.apply({
      op: 'update',
      id: group.id,
      expectedRev: group.rev,
      value: { name: nextName, sortKey: group.sortKey },
    })
    if (!res.ok) {
      await refreshLeftSnapshot()
      return formatErrorCode(res.error.code, res.error.message)
    }
    await refreshLeftSnapshot()
    return null
  }

  const handleReorderGroups = async (group: ContactGroup, direction: 'up' | 'down') => {
    const ordered = snapshot?.groups ?? []
    const idx = ordered.findIndex((g) => g.id === group.id)
    if (idx === -1) return
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1
    const other = ordered[swapIdx]
    if (!other) return
    await client.groups.apply({
      op: 'update',
      id: group.id,
      expectedRev: group.rev,
      value: { name: group.name, sortKey: other.sortKey },
    })
    await client.groups.apply({
      op: 'update',
      id: other.id,
      expectedRev: other.rev,
      value: { name: other.name, sortKey: group.sortKey },
    })
    await refreshLeftSnapshot()
  }

  const handleDropGroupBefore = async (draggedId: Id, targetId: Id) => {
    const ordered = snapshot?.groups ?? []
    const dragged = ordered.find((g) => g.id === draggedId)
    const targetIdx = ordered.findIndex((g) => g.id === targetId)
    if (!dragged || targetIdx === -1) return
    const prevGroup = targetIdx > 0 ? ordered[targetIdx - 1] : undefined
    const targetGroup = ordered[targetIdx]!
    const nextSort = prevGroup
      ? Math.floor((prevGroup.sortKey + targetGroup.sortKey) / 2)
      : targetGroup.sortKey - 512
    await client.groups.apply({
      op: 'update',
      id: dragged.id,
      expectedRev: dragged.rev,
      value: { name: dragged.name, sortKey: nextSort },
    })
    await refreshLeftSnapshot()
  }

  const handleMoveContactToGroup = async (contact: ContactView, targetGroupId: Id | null) => {
    const res = await client.contacts.apply({
      op: 'update',
      id: contact.id,
      expectedRev: contact.rev,
      value: {
        endpointId: contact.endpointId,
        groupId: targetGroupId,
        displayName: contact.displayName,
        avatarAssetId: contact.avatarAssetId,
        sortKey: contact.sortKey,
        instructions: contact.instructions,
      },
    })
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
    } else {
      showToast(`已移动「${contact.displayName}」`)
    }
    await refreshLeftSnapshot()
  }

  const handleDeleteGroupConfirm = async () => {
    if (!deleteGroupTarget) return
    const { group, memberCount } = deleteGroupTarget
    const res = await client.groups.apply({
      op: 'delete',
      id: group.id,
      expectedRev: group.rev,
    })
    setDeleteGroupTarget(null)
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
    } else {
      showToast(
        memberCount > 0
          ? `已删除分组「${group.name}」，${memberCount} 位联系人已移入未分组`
          : `已删除分组「${group.name}」`,
      )
    }
    await refreshLeftSnapshot()
  }

  const handleCreateContact = async (
    value: ContactInput & { initialMemory?: string },
  ): Promise<string | null> => {
    const res = await client.contacts.apply({ op: 'create', expectedRev: 0, value })
    if (!res.ok) return formatErrorCode(res.error.code, res.error.message)
    await refreshLeftSnapshot()
    setSelectedContactId(res.data.id)
    setActiveTab('contacts')
    showToast(`已添加联系人「${res.data.displayName}」`)
    return null
  }

  const handleUpdateContact = async (
    contact: ContactView,
    next: ContactInput,
  ): Promise<string | null> => {
    const res = await client.contacts.apply({
      op: 'update',
      id: contact.id,
      expectedRev: contact.rev,
      value: next,
    })
    if (!res.ok) {
      await refreshLeftSnapshot()
      return formatErrorCode(res.error.code, res.error.message)
    }
    await refreshLeftSnapshot()
    return null
  }

  const handleArchiveContact = async () => {
    if (!archiveTarget) return
    const target = archiveTarget
    const res = await client.contacts.apply({
      op: 'delete',
      id: target.id,
      expectedRev: target.rev,
    })
    setArchiveTarget(null)
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    await refreshLeftSnapshot()
    setSelectedContactId((cur) => (cur === target.id ? null : cur))
    showToast(`已归档联系人「${target.displayName}」，历史聊天记录已保留`)
  }

  const handleStartDm = async (contact: ContactView) => {
    const res = await client.conversation.apply({
      op: 'create',
      expectedRev: 0,
      value: { kind: 'dm', contactId: contact.id },
    })
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    await refreshLeftSnapshot()
    setActiveTab('chats')
    setSelectedChatId(res.data.id)
  }

  const handleCreateProjectGroup = async (input: {
    title: string
    memberIds: Id[]
    pickId: Id
  }): Promise<string | null> => {
    const res = await client.conversation.apply({
      op: 'create',
      expectedRev: 0,
      value: { kind: 'project', ...input },
    })
    if (!res.ok) return formatErrorCode(res.error.code, res.error.message)
    await refreshLeftSnapshot()
    setActiveTab('chats')
    setSelectedChatId(res.data.id)
    showToast(`已创建项目群「${res.data.title}」`)
    return null
  }

  const handleInviteContactToGroup = async (chatId: Id) => {
    if (!addToGroupContact) return
    const snap = await client.snapshot({ chatId })
    if (!snap.ok || !snap.data.timeline) {
      showToast('无法读取目标群信息')
      return
    }
    const targetTimeline = snap.data.timeline
    const currentIds = targetTimeline.members
      .filter((m) => m.leftSeq === null)
      .map((m) => m.contactId)
    if (currentIds.includes(addToGroupContact.id)) {
      setAddToGroupContact(null)
      return
    }
    const res = await client.conversation.apply({
      op: 'update',
      id: chatId,
      expectedRev: targetTimeline.chat.rev,
      value: {
        title: targetTimeline.chat.title,
        memberIds: [...currentIds, addToGroupContact.id],
        expectedMemberRev: targetTimeline.chat.memberRev,
      },
    })
    setAddToGroupContact(null)
    if (!res.ok) {
      showToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    await refreshLeftSnapshot()
    setActiveTab('chats')
    setSelectedChatId(chatId)
    showToast(`已邀请「${addToGroupContact.displayName}」进群`)
  }

  const handleUpdateProjectGroup = async (
    nextTitle: string,
    nextMemberIds: Id[],
  ): Promise<string | null> => {
    if (!timeline || timeline.chat.kind !== 'project') return '当前会话不支持此操作'
    const res = await client.conversation.apply({
      op: 'update',
      id: timeline.chat.id,
      expectedRev: timeline.chat.rev,
      value: {
        title: nextTitle,
        memberIds: nextMemberIds,
        expectedMemberRev: timeline.chat.memberRev,
      },
    })
    if (!res.ok) {
      await loadChatTimeline(timeline.chat.id)
      return formatErrorCode(res.error.code, res.error.message)
    }
    await loadChatTimeline(timeline.chat.id)
    return null
  }

  const handleRemoveMemberConfirm = async () => {
    if (!removeMemberTarget || !timeline || timeline.chat.kind !== 'project') return
    const target = removeMemberTarget
    const nextIds = timeline.members
      .filter((m) => m.leftSeq === null && m.contactId !== target.id)
      .map((m) => m.contactId)
    const err = await handleUpdateProjectGroup(timeline.chat.title, nextIds)
    setRemoveMemberTarget(null)
    if (err) showToast(err)
    else showToast(`已将「${target.displayName}」移出群聊`)
  }

  const handleRevealDirectory = async (workspaceId: Id, displayPath: string) => {
    const res = await client.directory.reveal({ workspaceId })
    if (res.ok) {
      showToast(`已在访达中打开：${displayPath}`)
    } else {
      showToast(formatErrorCode(res.error.code, res.error.message))
    }
  }

  const handleSend = async (payload: {
    parts: MessagePart[]
    replyToMessageId?: Id
    attachments?: Selected[]
    write?: { createPath: string } | { files: PathRequest[] }
  }): Promise<boolean> => {
    if (!timeline) return false
    setSending(true)
    setComposerBanner(null)
    if (payload.write) setAwaitingWriteConfirm(true)

    try {
      const sendInput = {
        chatId: timeline.chat.id,
        clientMsgId: createClientMsgId(),
        parts: payload.parts,
        expectedRev: timeline.chat.rev,
        ...(payload.replyToMessageId ? { replyToMessageId: payload.replyToMessageId } : {}),
        ...(payload.attachments && payload.attachments.length > 0
          ? { attachments: payload.attachments }
          : {}),
        ...(payload.write ? { write: payload.write } : {}),
      }

      const res = await client.message.send(sendInput)
      if (!res.ok) {
        if (activeChatIdRef.current !== timeline.chat.id) return false
        if (res.error.code === ErrorCode.UNAUTHORIZED && payload.write) {
          // Quietly return to editing when user cancels write authorization (ui-spec §3.2)
          return false
        }
        if (res.error.code === ErrorCode.REV_CONFLICT) {
          await loadChatTimeline(timeline.chat.id)
          setComposerBanner({
            tone: 'warn',
            text: '群成员或设置刚发生变化，已刷新至最新状态，请确认后再次发送。',
          })
          return false
        }
        if (res.error.code === ErrorCode.LOCK_CONFLICT) {
          setComposerBanner({
            tone: 'warn',
            text: formatErrorCode(res.error.code, res.error.message),
          })
          return false
        }
        if (res.error.code === ErrorCode.ENDPOINT_UNAVAILABLE) {
          setComposerBanner({
            tone: 'warn',
            text: formatErrorCode(res.error.code, res.error.message),
          })
          await refreshLeftSnapshot()
          if (activeChatIdRef.current === timeline.chat.id) setServicePopoverOpen(true)
          return false
        }
        setComposerBanner({
          tone: 'error',
          text: formatErrorCode(res.error.code, res.error.message),
        })
        return false
      }

      await loadChatTimeline(timeline.chat.id)
      return true
    } finally {
      setSending(false)
      setAwaitingWriteConfirm(false)
    }
  }

  const handleCancelRun = async (runId: Id, generation: number) => {
    const res = await client.run.cancel({ runId, generation })
    if (!res.ok && res.error.code !== ErrorCode.STALE_GENERATION) {
      showToast(formatErrorCode(res.error.code, res.error.message))
    }
    if (timeline) {
      await loadChatTimeline(timeline.chat.id)
    }
  }

  const chats = snapshot?.chats ?? []
  const groups = snapshot?.groups ?? []
  const contacts = snapshot?.contacts ?? []
  const endpoints = (snapshot?.endpoints ?? []).filter(
    (ep) => platform !== 'win32' || !isCliEndpoint(ep),
  )
  const health = snapshot?.health ?? []
  const totalUnread = chats.reduce((acc, c) => acc + c.unread, 0)
  const selectedContact = contacts.find((c) => c.id === selectedContactId) ?? null

  useEffect(() => {
    if (!snapshot) return
    composerDrafts.pruneChats(new Set(snapshot.chats.map((c) => c.chat.id)))
  }, [composerDrafts, snapshot])

  // Single-screen zero-friction WeChat white card onboarding (only when onboarding.read() reports required === true)
  const content = onboarding?.required ? (
      <>
        <OnboardingView
          platform={platform}
          onboarding={onboarding}
          endpoints={endpoints}
          health={health}
          detecting={onboardingDetecting || checkingEndpointIds.size > 0}
          completing={onboardingCompleting}
          errorMessage={onboardingError}
          onCheck={handleCheckEndpoint}
          onDetectCli={handleDetectCli}
          onComplete={handleCompleteOnboarding}
          onOpenAddApi={() => setApiModal({ open: true, editing: null })}
        />
        {platform === 'win32' && (
          <WinWindowControls client={client} isMaximized={isMaximized} />
        )}
      </>
  ) : (
    <div
      data-platform={platform}
      ref={columns}
      className="relative flex h-screen w-screen overflow-x-auto overflow-y-hidden"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      {/* Persistent Windows WeChat 4.0 top-right window controls (win32 only; darwin stays 100% native) */}
      {platform === 'win32' && (
        <WinWindowControls client={client} isMaximized={isMaximized} />
      )}

      {/* Column 1: WeChat 4.0 navigation rail (64px) */}
      <NavRail
        platform={platform}
        appVersion={appVersion}
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab)
          setSearchQuery('')
        }}
        totalUnread={totalUnread}
        endpoints={endpoints}
        health={health}
        chats={chats}
        checkingEndpointIds={checkingEndpointIds}
        onCheckEndpoint={handleCheckEndpoint}
        onCheckAllCli={handleDetectCli}
        onOpenAddApi={() => setApiModal({ open: true, editing: null })}
        onEditApi={(ep) => setApiModal({ open: true, editing: ep })}
        onTestApi={async (ep) => {
          const notice = await handleTestSavedApi(ep)
          if (notice) showToast(notice)
        }}
        onDeleteApi={handleRequestDeleteApi}
        onOpenAbout={() => setAboutOpen(true)}
        onJumpToChat={(chatId, options) => {
          setActiveTab('chats')
          setSelectedChatId(chatId)
          setWorkspaceDemo(options?.openVerifyStop ? 'verify-stop' : null)
        }}
        servicePopoverOpen={servicePopoverOpen}
        onToggleServicePopover={setServicePopoverOpen}
      />

      {/* Column 2 & Column 3 */}
      {activeTab === 'chats' && (
        <>
          <div className="relative flex shrink-0">
            <ChatListPanel
              width={listWidth}
              chats={chats}
              selectedChatId={selectedChatId}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              searchInputRef={searchInputRef}
              onSelectChat={(chatId) => {
                setWorkspaceDemo(null)
                setSelectedChatId(chatId)
              }}
              resolveMember={resolveMember}
              preferRemoteProtocol={preferRemoteProtocol}
              onOpenCreateGroup={() => setCreateGroupOpen(true)}
              onOpenCreateContact={() => setCreateContactModal({ open: true })}
              onOpenCloneContact={() =>
                setCreateContactModal({
                  open: true,
                  cloneHint: true,
                  ...(endpoints[0]?.id ? { endpointId: endpoints[0].id } : {}),
                })
              }
              onOpenAddApi={() => setApiModal({ open: true, editing: null })}
            />
            <div
              onMouseDown={startListResize}
              aria-hidden="true"
              className="absolute right-[-2px] top-0 bottom-0 w-[5px] cursor-col-resize z-10"
            />
          </div>

          {timeline ? (
            <ChatWorkspace
              key={timeline.chat.id}
              platform={platform}
              client={client}
              draftStore={composerDrafts}
              timeline={timeline}
              chatSummary={chats.find((c) => c.chat.id === timeline.chat.id)}
              contacts={contacts}
              groups={groups}
              endpoints={endpoints}
              health={health}
              resolveMember={resolveMember}
              preferRemoteProtocol={preferRemoteProtocol}
              bannerNotice={composerBanner}
              onDismissBanner={() => setComposerBanner(null)}
              sending={sending}
              awaitingWriteConfirm={awaitingWriteConfirm}
              loadingOlder={loadingOlder}
              onLoadOlder={handleLoadOlderMessages}
              onLoadAroundQuote={handleLoadAroundQuote}
              onReturnToLatest={handleReturnToLatest}
              onSend={handleSend}
              onCancelRun={handleCancelRun}
              onRevealDirectory={handleRevealDirectory}
              onUpdateProjectGroup={handleUpdateProjectGroup}
              onRequestRemoveMember={(member) => setRemoveMemberTarget(member)}
              onOpenContactCard={(contactId) => {
                setSelectedContactId(contactId)
                setActiveTab('contacts')
              }}
              onOpenServiceSettings={() => setServicePopoverOpen(true)}
              onRefreshTimeline={refreshTimeline}
              onShowToast={showToast}
              initialMentionMenuOpen={previewOverrides.openMentionMenu}
              initialDemo={workspaceDemo}
            />
          ) : (
            <EmptyWorkspaceView
              platform={platform}
              endpoints={endpoints}
              health={health}
              onOpenServiceSettings={() => setServicePopoverOpen(true)}
              onOpenCreateGroup={() => setCreateGroupOpen(true)}
            />
          )}
        </>
      )}

      {activeTab === 'contacts' && (
        <>
          <div className="relative flex shrink-0">
            <ContactsListPanel
              width={listWidth}
              groups={groups}
              contacts={contacts}
              endpoints={endpoints}
              selectedContactId={selectedContactId}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              searchInputRef={searchInputRef}
              preferRemoteProtocol={preferRemoteProtocol}
              onSelectContact={(id) => setSelectedContactId(id)}
              onCreateGroup={handleCreateGroup}
              onRenameGroup={handleRenameGroup}
              onReorderGroups={handleReorderGroups}
              onDropGroupBefore={handleDropGroupBefore}
              onMoveContactToGroup={handleMoveContactToGroup}
              onRequestDeleteGroup={(group, memberCount) =>
                setDeleteGroupTarget({ group, memberCount })
              }
              onOpenCreateContact={(preset) =>
                setCreateContactModal({
                  open: true,
                  ...(preset?.groupId !== undefined ? { groupId: preset.groupId } : {}),
                  ...(preset?.endpointId ? { endpointId: preset.endpointId } : {}),
                  ...(preset?.cloneHint !== undefined ? { cloneHint: preset.cloneHint } : {}),
                })
              }
              onOpenAddApi={() => setApiModal({ open: true, editing: null })}
            />
            <div
              onMouseDown={startListResize}
              aria-hidden="true"
              className="absolute right-[-2px] top-0 bottom-0 w-[5px] cursor-col-resize z-10"
            />
          </div>

          {selectedContact ? (
            <ContactDetailCard
              key={selectedContact.id}
              platform={platform}
              client={client}
              contact={selectedContact}
              groups={groups}
              endpoints={endpoints}
              health={health}
              presetAvatars={presetAvatars}
              preferRemoteProtocol={preferRemoteProtocol}
              onUpdateContact={handleUpdateContact}
              onStartDm={handleStartDm}
              onAddToGroup={(c) => setAddToGroupContact(c)}
              onCloneContact={(c) =>
                setCreateContactModal({
                  open: true,
                  endpointId: c.endpointId,
                  groupId: c.groupId,
                  cloneHint: true,
                })
              }
              onArchiveContact={(c) => setArchiveTarget(c)}
              onShowToast={showToast}
            />
          ) : (
            <EmptyWorkspaceView
              platform={platform}
              endpoints={endpoints}
              health={health}
              onOpenServiceSettings={() => setServicePopoverOpen(true)}
              onOpenCreateGroup={() => setCreateGroupOpen(true)}
            />
          )}
        </>
      )}

      {(activeTab === 'favorites' || activeTab === 'discover') && (
        <Phase2PlaceholderView platform={platform} kind={activeTab} listWidth={listWidth} />
      )}

      {/* Modals */}
      {deleteApiTarget && (
        <DeleteApiModal
          endpoint={deleteApiTarget.endpoint}
          review={deleteApiTarget.review}
          onClose={() => setDeleteApiTarget(null)}
          onGoToContacts={() => {
            setActiveTab('contacts')
            const firstAffected = deleteApiTarget.review.affectedContacts[0]
            if (firstAffected) setSelectedContactId(firstAffected.id)
          }}
          onConfirmDelete={handleConfirmDeleteApi}
        />
      )}

      {aboutOpen && (
        <AboutYChatModal version={appVersion} onClose={() => setAboutOpen(false)} />
      )}

      {createContactModal.open && (
        <CreateContactModal
          client={client}
          preferRemoteProtocol={preferRemoteProtocol}
          endpoints={endpoints}
          health={health}
          groups={groups}
          presetAvatars={presetAvatars}
          {...(createContactModal.endpointId
            ? { defaultEndpointId: createContactModal.endpointId }
            : {})}
          {...(createContactModal.groupId !== undefined
            ? { defaultGroupId: createContactModal.groupId }
            : {})}
          {...(createContactModal.cloneHint !== undefined
            ? { cloneHint: createContactModal.cloneHint }
            : {})}
          onOpenAddApi={() => setApiModal({ open: true, editing: null })}
          onClose={() => setCreateContactModal({ open: false })}
          onSubmit={handleCreateContact}
        />
      )}

      {createGroupOpen && (
        <CreateProjectGroupModal
          client={client}
          groups={groups}
          contacts={contacts}
          endpoints={endpoints}
          preferRemoteProtocol={preferRemoteProtocol}
          onClose={() => setCreateGroupOpen(false)}
          onSubmit={handleCreateProjectGroup}
        />
      )}

      {deleteGroupTarget && (
        <DeleteGroupModal
          group={deleteGroupTarget.group}
          memberCount={deleteGroupTarget.memberCount}
          onClose={() => setDeleteGroupTarget(null)}
          onConfirm={handleDeleteGroupConfirm}
        />
      )}

      {addToGroupContact && (
        <AddToGroupModal
          contact={addToGroupContact}
          projectChats={chats.filter((c) => c.chat.kind === 'project')}
          onClose={() => setAddToGroupContact(null)}
          onSelectChat={handleInviteContactToGroup}
          onCreateNewGroup={() => setCreateGroupOpen(true)}
        />
      )}

      {archiveTarget && (
        <ConfirmActionModal
          title={`归档联系人“${archiveTarget.displayName}”`}
          description="归档后该角色将退出所有项目群且不再响应，历史聊天记录与私聊窗口将完整保留。"
          confirmLabel="确认归档"
          danger
          onClose={() => setArchiveTarget(null)}
          onConfirm={handleArchiveContact}
        />
      )}

      {removeMemberTarget && (
        <ConfirmActionModal
          title={`移出群成员“${removeMemberTarget.displayName}”`}
          description="移出后不会删除其历史发言，重新拉入时也不会自动读取此前历史。"
          confirmLabel="确认移出"
          danger
          onClose={() => setRemoveMemberTarget(null)}
          onConfirm={handleRemoveMemberConfirm}
        />
      )}

      {mockWriteConfirm && (
        <WriteConfirmDialog
          request={mockWriteConfirm.request}
          onDecision={(allow) => {
            const { resolve } = mockWriteConfirm
            setMockWriteConfirm(null)
            resolve(allow)
          }}
        />
      )}

      {/* Subtle toast feedback (macOS centered in right pane; win32 clears top-right 120px controls) */}
      {toast && (
        <div
          role="status"
          className="fixed top-[12px] z-50 flex justify-center pointer-events-none"
          style={{
            left: `clamp(0px, 100vw - 560px, var(--wx-rail-width) + min(${listWidth}px, var(--wx-list-limit)))`,
            right: platform === 'win32' ? 120 : 0,
          }}
        >
          <span className="max-w-[85%] line-clamp-2 break-words px-4 py-1 rounded-[8px] bg-[#2B2B2E]/90 text-white text-[12.5px] leading-4 shadow-md">
            {toast}
          </span>
        </div>
      )}
    </div>
  )

  // Saving the first service completes onboarding. Keep the same dialog
  // mounted across that transition so its saved-service actions survive.
  return (
    <>
      {content}
      {apiModal.open && (
        <ApiEndpointModal
          client={client}
          editingEndpoint={apiModal.editing}
          onTestSaved={handleTestSavedApi}
          onClose={() => setApiModal({ open: false, editing: null })}
          onSaved={async (ep, op) => {
            await refreshLeftSnapshot()
            if (op === 'update') {
              showToast(`已更新 API 服务「${ep.label}」`)
              if (ep.health.state === 'untested') setServicePopoverOpen(true)
            }
          }}
          onCreateContactForEndpoint={(ep) => {
            setCreateContactModal({ open: true, endpointId: ep.id })
          }}
        />
      )}
    </>
  )
}
