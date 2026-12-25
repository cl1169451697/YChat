import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ErrorCode,
  type ContactGroup,
  type ContactInput,
  type ContactView,
  type EndpointView,
  type Id,
  type MessagePart,
  type PathRequest,
  type Selected,
  type SnapshotV2 as Snapshot,
} from '@shared/contracts'
import {
  createClientMsgId,
  formatErrorCode,
} from '@renderer/lib/format'
import type { MockWriteConfirmRequest } from '@renderer/lib/mock-yxin-client'
import {
  applyRunEventToTimeline,
  mergeLeftSnapshot,
  type TimelineData,
} from '@renderer/lib/timeline-sync'
import {
  asMockYxinClient,
  getYxinClient,
  type YxinClient,
} from '@renderer/lib/yxin-client'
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

type InitialPreviewOverrides = {
  tab: NavTab
  chatFilter: string | null
  contactFilter: string | null
  openMentionMenu: boolean
  openServicePopover: boolean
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
  const activeChatIdRef = useRef<Id | null>(null)
  const lastEventSeqRef = useRef<number>(0)
  const leftRefreshInFlightRef = useRef(false)
  const leftRefreshDirtyRef = useRef(false)
  const mountedRef = useRef(true)
  const timelineRef = useRef<TimelineData | null>(null)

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

  // Global Cmd+F focuses search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchInputRef.current?.focus()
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
        const ids = new Set(res.data.archivedContacts.map(c => c.id))
        setSnapshot({ ...res.data, archivedContacts: [
          ...res.data.archivedContacts, ...archived.current.filter(c => !ids.has(c.id)),
        ] })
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

  // Load a specific chat's timeline snapshot + mark read if unread
  const loadChatTimeline = useCallback(
    async (chatId: Id): Promise<TimelineData | null> => {
      const res = await client.snapshot({ chatId })
      if (!mountedRef.current || activeChatIdRef.current !== chatId) return null
      if (!res.ok) {
        if (res.error.code !== ErrorCode.INTERNAL) {
          showToast(formatErrorCode(res.error.code, res.error.message))
        }
        return null
      }
      if (!res.data.timeline) return null
      const current = timelineRef.current
      if (current?.chat.id === chatId && current.throughEventSeq > res.data.timeline.throughEventSeq)
        return current
      archived.current = res.data.archivedContacts
      setSnapshot(res.data)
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
  const refreshTimeline = useCallback(async () => {
    if (timelineChatId && activeChatIdRef.current === timelineChatId)
      await Promise.all([loadChatTimeline(timelineChatId), refreshLeftSnapshot()])
  }, [timelineChatId, loadChatTimeline, refreshLeftSnapshot])

  // Initial bootstrap: subscribeChats FIRST, then snapshot({}) per contracts.md §5.2
  useEffect(() => {
    mountedRef.current = true
    let unsubscribeChats: (() => void) | null = null

    async function init() {
      const subRes = await client.subscribeChats(() => {
        void refreshLeftSnapshot()
      })
      if (!mountedRef.current) {
        if (subRes.ok) subRes.data()
        return
      }
      if (subRes.ok) {
        unsubscribeChats = subRes.data
      }

      const [snapRes, presetsRes] = await Promise.all([
        client.snapshot({}),
        client.avatar.presets(),
      ])
      if (!mountedRef.current) return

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
          setServicePopoverOpen(true)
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
  const endpoints = snapshot?.endpoints ?? []
  const health = snapshot?.health ?? []
  const totalUnread = chats.reduce((acc, c) => acc + c.unread, 0)
  const selectedContact = contacts.find((c) => c.id === selectedContactId) ?? null

  return (
    <div
      className="relative flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      {/* Column 1: macOS WeChat 4.0 navigation rail */}
      <NavRail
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
              client={client}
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
              endpoints={endpoints}
              health={health}
              onOpenServiceSettings={() => setServicePopoverOpen(true)}
              onOpenCreateGroup={() => setCreateGroupOpen(true)}
            />
          )}
        </>
      )}

      {(activeTab === 'favorites' || activeTab === 'discover') && (
        <Phase2PlaceholderView kind={activeTab} listWidth={listWidth} />
      )}

      {/* Modals */}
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

      {/* Subtle toast feedback */}
      {toast && (
        <div
          role="status"
          className="fixed top-[12px] right-0 z-50 flex justify-center pointer-events-none"
          style={{ left: `calc(var(--wx-rail-width) + min(${listWidth}px, var(--wx-list-limit)))` }}
        >
          <span className="max-w-[85%] line-clamp-2 break-words px-4 py-1 rounded-[8px] bg-[#2B2B2E]/90 text-white text-[12.5px] leading-4 shadow-md">
            {toast}
          </span>
        </div>
      )}
    </div>
  )
}
