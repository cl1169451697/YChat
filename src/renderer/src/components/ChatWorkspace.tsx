import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ErrorCode,
  type Attachment,
  type ChatSummaryV2,
  type ContactGroup,
  type ContactView,
  type ContactViewV3,
  type DiffSummary,
  type Drift,
  type EndpointHealth,
  type EndpointView,
  type EndpointViewV3,
  type FileMeta,
  type GroupFile,
  type Id,
  type MessagePart,
  type MessageV2,
  type PathRequest,
  type Platform,
  type QuoteSnapshot,
  type Selected,
  type StoredSelection,
} from '@shared/contracts'
import type { ComposerDraftStore } from '@renderer/lib/composer-drafts'
import {
  formatContactListEngineLabel,
  formatErrorCode,
  formatLockState,
} from '@renderer/lib/format'
import type { TimelineData } from '@renderer/lib/timeline-sync'
import type { YxinClient } from '@renderer/lib/yxin-client'
import type { AvatarMemberLookup } from './Avatar'
import { ComposerCard, type PendingAttachment } from './ComposerCard'
import { GroupSettingsDrawer } from './GroupSettingsDrawer'
import {
  ChevronRightIcon,
  FolderIcon,
  MegaphoneIcon,
  MoreHorizontalIcon,
} from './Icons'
import { MessageTimeline } from './MessageTimeline'
import {
  AnnouncementModal,
  DiffViewerModal,
  ImageLightboxModal,
  RollbackConfirmModal,
  RollbackDriftModal,
  TextPreviewModal,
  VerifyStopModal,
  type LightboxImageItem,
} from './Phase2Modals'

type ChatWorkspaceProps = {
  platform?: Platform | undefined
  client?: YxinClient | undefined
  draftStore?: ComposerDraftStore | undefined
  timeline: TimelineData
  chatSummary?: ChatSummaryV2 | undefined
  contacts: readonly (ContactViewV3 | ContactView)[]
  groups: readonly ContactGroup[]
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  health: readonly EndpointHealth[]
  resolveMember: AvatarMemberLookup
  preferRemoteProtocol: boolean
  bannerNotice: { tone: 'warn' | 'info' | 'error'; text: string } | null
  onDismissBanner: () => void
  sending: boolean
  awaitingWriteConfirm: boolean
  loadingOlder?: boolean | undefined
  onLoadOlder?: (() => Promise<void>) | undefined
  onLoadAroundQuote?: ((quote: QuoteSnapshot) => Promise<boolean>) | undefined
  onReturnToLatest?: (() => Promise<void>) | undefined
  onSend: (payload: {
    parts: MessagePart[]
    replyToMessageId?: Id
    attachments?: Selected[]
    write?: { createPath: string } | { files: PathRequest[] }
  }) => Promise<boolean>
  onCancelRun: (runId: Id, generation: number) => Promise<void>
  onRevealDirectory: (workspaceId: Id, displayPath: string) => Promise<void>
  onUpdateProjectGroup: (nextTitle: string, nextMemberIds: Id[]) => Promise<string | null>
  onRequestRemoveMember: (member: ContactView) => void
  onOpenContactCard: (contactId: Id) => void
  onOpenServiceSettings: () => void
  onRefreshTimeline?: (() => Promise<void>) | undefined
  onShowToast: (text: string) => void
  initialMentionMenuOpen?: boolean
  initialDemo?: 'announcement' | 'group-files' | 'diff' | 'rollback-drift' | 'verify-stop' | null
}

export function ChatWorkspace({
  platform = 'darwin',
  client,
  draftStore,
  timeline,
  chatSummary,
  contacts,
  groups,
  endpoints,
  health,
  resolveMember,
  preferRemoteProtocol,
  bannerNotice,
  onDismissBanner,
  sending,
  awaitingWriteConfirm,
  loadingOlder = false,
  onLoadOlder,
  onLoadAroundQuote,
  onReturnToLatest,
  onSend,
  onCancelRun,
  onRevealDirectory,
  onUpdateProjectGroup,
  onRequestRemoveMember,
  onOpenContactCard,
  onOpenServiceSettings,
  onRefreshTimeline,
  onShowToast,
  initialMentionMenuOpen = false,
  initialDemo = null,
}: ChatWorkspaceProps) {
  const [drawerOpen, setDrawerOpen] = useState(initialDemo === 'group-files')
  const [drawerInitialSubView, setDrawerInitialSubView] = useState<'settings' | 'files'>(
    initialDemo === 'group-files' ? 'files' : 'settings',
  )
  const [workspacePopoverOpen, setWorkspacePopoverOpen] = useState(false)
  const [quotedMessage, setQuotedMessage] = useState<MessageV2 | null>(null)
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([])
  const [highlightedMsgId, setHighlightedMsgId] = useState<Id | null>(null)

  // Phase 2 modals state
  const [announcementModal, setAnnouncementModal] = useState<{
    open: boolean
    startEditing: boolean
  }>(() => ({ open: initialDemo === 'announcement', startEditing: false }))
  const [lightbox, setLightbox] = useState<{
    items: LightboxImageItem[]
    source: MessageV2 | GroupFile
    initialIndex: number
  } | null>(null)
  const [textPreview, setTextPreview] = useState<{
    name: string
    selection: Selected
    saveSelection?: StoredSelection
  } | null>(null)
  const [activeDiffId, setActiveDiffId] = useState<Id | null>(() => {
    if (initialDemo !== 'diff') return null
    return timeline.messages.find((m) => m.diffSummary !== null)?.diffSummary?.id ?? null
  })
  const [rollbackConfirm, setRollbackConfirm] = useState<{
    diff: DiffSummary
    authorName: string
    checkId: Id
    affectedFiles: { index: number; action: 'restore' | 'remove_created' }[]
  } | null>(null)
  const [rollbackBusy, setRollbackBusy] = useState(false)
  const [rollbackDrift, setRollbackDrift] = useState<{
    diff: DiffSummary
    driftedFiles: Drift[]
  } | null>(() => {
    if (initialDemo !== 'rollback-drift') return null
    const sampleDiff = timeline.messages.find((m) => m.diffSummary !== null)?.diffSummary
    return sampleDiff
      ? { diff: sampleDiff, driftedFiles: [{ index: 0, reason: 'changed' }] }
      : null
  })
  const [verifyStopOpen, setVerifyStopOpen] = useState(initialDemo === 'verify-stop')

  const onAnnouncementUpdated = useCallback(async (seenRev?: number) => {
    if (seenRev !== undefined) {
      // Receipts are separate from the content read. The main process requires
      // this window to have read the same revision before it can mark it seen.
      const receipt = await client?.announcement.read({ chatId: timeline.chat.id, seenRev })
      if (!receipt?.ok) return
    }
    await onRefreshTimeline?.()
  }, [client, timeline.chat.id, onRefreshTimeline])

  const wsPopoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setDrawerOpen(initialDemo === 'group-files')
    setDrawerInitialSubView(initialDemo === 'group-files' ? 'files' : 'settings')
    setWorkspacePopoverOpen(false)
    setQuotedMessage(null)
    setPendingAttachments([])
    setHighlightedMsgId(null)
    setAnnouncementModal({ open: initialDemo === 'announcement', startEditing: false })
    setLightbox(null)
    setTextPreview(null)
    setVerifyStopOpen(initialDemo === 'verify-stop')
  }, [initialDemo, timeline.chat.id])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (wsPopoverRef.current && !wsPopoverRef.current.contains(e.target as Node)) {
        setWorkspacePopoverOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkspacePopoverOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const contactById = useMemo(
    () => new Map(contacts.map((c) => [c.id, c])),
    [contacts],
  )
  const endpointById = useMemo(
    () => new Map(endpoints.map((e) => [e.id, e])),
    [endpoints],
  )

  const activeGroupMembers = useMemo(() => {
    return timeline.members
      .filter((m) => m.leftSeq === null && contactById.has(m.contactId))
      .sort((a, b) => a.joinedSeq - b.joinedSeq || a.contactId.localeCompare(b.contactId))
      .map((m) => contactById.get(m.contactId)!)
  }, [contactById, timeline.members])

  const dmContact =
    timeline.chat.kind === 'dm' ? contactById.get(timeline.chat.dmContactId) : undefined
  const dmEndpoint = dmContact ? endpointById.get(dmContact.endpointId) : undefined
  const dmArchived = timeline.chat.kind === 'dm' && !dmContact
  const dmEndpointRemoved =
    timeline.chat.kind === 'dm' &&
    Boolean(dmContact && (('endpointRemoved' in dmContact && dmContact.endpointRemoved) || !dmEndpoint))

  const cancellableRun = timeline.runs.find(
    (r) => r.state === 'queued' || r.state === 'starting' || r.state === 'running',
  )

  const lockPresentation = timeline.workspace
    ? formatLockState(timeline.workspace.lockState)
    : null

  const announcementPreview =
    timeline.announcement?.preview ?? chatSummary?.announcementPreview ?? null
  const hasUnreadAnnouncement = Boolean(chatSummary?.hasUnreadAnnouncement && announcementPreview)

  const activeDiff = useMemo(() => {
    if (!activeDiffId) return null
    return (
      timeline.messages.find((m) => m.diffSummary?.id === activeDiffId)?.diffSummary ?? null
    )
  }, [activeDiffId, timeline.messages])

  const triggerHighlight = (messageId: Id) => {
    setHighlightedMsgId(null)
    requestAnimationFrame(() => {
      setHighlightedMsgId(messageId)
      setTimeout(() => {
        setHighlightedMsgId((cur) => (cur === messageId ? null : cur))
      }, 1300)
    })
  }

  const handleJumpToQuote = async (quote: QuoteSnapshot) => {
    if (timeline.messages.some((m) => m.id === quote.sourceMessageId)) {
      triggerHighlight(quote.sourceMessageId)
      return
    }
    if (!onLoadAroundQuote) {
      triggerHighlight(quote.sourceMessageId)
      return
    }
    const found = await onLoadAroundQuote(quote)
    if (found) {
      triggerHighlight(quote.sourceMessageId)
    }
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      onShowToast('已复制到剪贴板')
    } catch {
      onShowToast('复制失败，请重试')
    }
  }

  const addPendingAttachment = (item: PendingAttachment) => {
    setPendingAttachments((prev) => {
      if (prev.some((p) => p.key === item.key)) return prev
      if (prev.length >= 4) {
        onShowToast('单条消息最多附带 4 份附件')
        return prev
      }
      return [...prev, item]
    })
  }

  const handleQuoteMessageAttachment = async (message: MessageV2, attachment: Attachment) => {
    setQuotedMessage(message)
    const selection: Selected = { kind: 'message', attachmentId: attachment.attachmentId }
    let previewId: Id | null = null
    if (client && attachment.kind === 'image') {
      const res = await client.asset.preview({
        chatId: timeline.chat.id,
        ...selection,
        variant: 'thumb',
      })
      if (res.ok && res.data.kind === 'image') previewId = res.data.previewId
    }
    const meta: FileMeta =
      attachment.kind === 'image'
        ? {
            kind: 'image',
            mime: 'image/png',
            name: attachment.name,
            bytes: attachment.bytes,
            ext: attachment.ext,
            width: attachment.width,
            height: attachment.height,
          }
        : {
            kind: 'file',
            mime: 'text/plain',
            name: attachment.name,
            bytes: attachment.bytes,
            ext: attachment.ext,
          }
    addPendingAttachment({
      key: `msg:${attachment.attachmentId}`,
      selection,
      meta,
      previewId,
      sourceLabel: '引用文件',
    })
    onShowToast(`已引用「${attachment.name}」，@成员即可发送`)
  }

  const handleQuoteGroupFile = async (file: GroupFile) => {
    const selection: Selected = { kind: 'group', groupFileId: file.id, expectedRev: file.rev }
    let previewId: Id | null = null
    if (client && file.kind === 'image') {
      const res = await client.asset.preview({
        chatId: timeline.chat.id,
        ...selection,
        variant: 'thumb',
      })
      if (res.ok && res.data.kind === 'image') previewId = res.data.previewId
    }
    const meta: FileMeta =
      file.kind === 'image'
        ? {
            kind: 'image',
            mime: 'image/png',
            name: file.name,
            bytes: file.bytes,
            ext: file.ext,
            width: file.width,
            height: file.height,
          }
        : {
            kind: 'file',
            mime: 'text/plain',
            name: file.name,
            bytes: file.bytes,
            ext: file.ext,
          }
    addPendingAttachment({
      key: `gf:${file.id}:${file.rev}`,
      selection,
      meta,
      previewId,
      sourceLabel: '群文件',
    })
    onShowToast(`已引用群文件「${file.name}」`)
  }

  const handleSaveAttachmentToGroup = async (attachment: Attachment) => {
    if (!client) return
    const res = await client.groupFile.apply({
      chatId: timeline.chat.id,
      op: 'save',
      attachmentId: attachment.attachmentId,
    })
    if (!res.ok) {
      onShowToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    onShowToast(`已将「${attachment.name}」存为群文件`)
    await onRefreshTimeline?.()
  }

  const handleUploadFromDrawer = async (kind: 'image' | 'text') => {
    if (!client) return
    const res = await client.asset.pick({ chatId: timeline.chat.id, kind })
    if (!res.ok) {
      if (res.error.code !== ErrorCode.INVALID) {
        onShowToast(formatErrorCode(res.error.code, res.error.message))
      }
      return
    }
    const selection: Selected = { kind: 'picked', pickId: res.data.pickId }
    let previewId: Id | null = null
    if (res.data.kind === 'image') {
      const prevRes = await client.asset.preview({
        chatId: timeline.chat.id,
        ...selection,
        variant: 'thumb',
      })
      if (prevRes.ok && prevRes.data.kind === 'image') previewId = prevRes.data.previewId
    }
    const meta: FileMeta =
      res.data.kind === 'image'
        ? {
            kind: 'image',
            mime: 'image/png',
            name: res.data.name,
            bytes: res.data.bytes,
            ext: res.data.ext,
            width: res.data.width,
            height: res.data.height,
          }
        : {
            kind: 'file',
            mime: 'text/plain',
            name: res.data.name,
            bytes: res.data.bytes,
            ext: res.data.ext,
          }
    addPendingAttachment({
      key: `picked:${res.data.pickId}`,
      selection,
      meta,
      previewId,
      expiresAt: res.data.expiresAt,
    })
    onShowToast('已添加到输入框，发送即可存入群文件')
  }

  const handleRequestRollback = async (diff: DiffSummary, authorName: string) => {
    if (!client) return
    const res = await client.diff.checkRollback({
      chatId: timeline.chat.id,
      runId: diff.runId,
      generation: diff.generation,
      diffId: diff.id,
      expectedRev: diff.rev,
      expectedBindingRev: diff.bindingRev,
    })
    if (!res.ok) {
      if (res.error.code === ErrorCode.ROLLBACK_CONFLICT) {
        setActiveDiffId(null)
        setRollbackDrift({ diff, driftedFiles: res.error.driftedFiles })
        await onRefreshTimeline?.()
        return
      }
      onShowToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    if (!res.data.canRollback) {
      setActiveDiffId(null)
      setRollbackDrift({ diff, driftedFiles: res.data.driftedFiles })
      await onRefreshTimeline?.()
      return
    }
    setActiveDiffId(null)
    setRollbackConfirm({
      diff,
      authorName,
      checkId: res.data.checkId,
      affectedFiles: res.data.affectedFiles,
    })
  }

  const handleConfirmRollback = async () => {
    if (!client || !rollbackConfirm || rollbackBusy) return
    setRollbackBusy(true)
    const { diff, checkId } = rollbackConfirm
    const res = await client.diff.rollback({
      chatId: timeline.chat.id,
      runId: diff.runId,
      generation: diff.generation,
      diffId: diff.id,
      expectedRev: diff.rev,
      expectedBindingRev: diff.bindingRev,
      checkId,
    })
    setRollbackBusy(false)
    setRollbackConfirm(null)
    if (!res.ok) {
      if (res.error.code === ErrorCode.ROLLBACK_CONFLICT) {
        setRollbackDrift({ diff, driftedFiles: res.error.driftedFiles })
      } else {
        onShowToast(formatErrorCode(res.error.code, res.error.message))
      }
      await onRefreshTimeline?.()
      return
    }
    await onRefreshTimeline?.()
    onShowToast(`已安全撤回 ${diff.fileCount} 个文件的改动`)
  }

  const lockColor =
    lockPresentation?.tone === 'blocked'
      ? 'var(--wx-badge-red)'
      : lockPresentation?.tone === 'writing'
        ? 'var(--wx-status-warn-text)'
        : lockPresentation?.tone === 'reading'
          ? 'var(--wx-list-selected)'
          : '#8C8C8C'

  const folderIconColor =
    lockPresentation?.tone === 'blocked'
      ? '#FA5151'
      : lockPresentation?.tone === 'writing'
        ? '#B26A00'
        : '#07C160'

  return (
    <main
      aria-label="聊天工作区"
      className="relative flex-1 min-w-0 flex flex-col"
      style={{
        minWidth: 'var(--wx-chat-min-width)',
        backgroundColor: 'var(--wx-chat-bg)',
      }}
    >
      {/* Top 52px WeChat Header (reserves 120px right zone on win32 so window controls never overlap '...') */}
      <header
        className="window-drag shrink-0 flex items-center justify-between border-b"
        style={{
          height: 'var(--wx-header-height)',
          paddingLeft: 20,
          paddingRight: platform === 'win32' ? 128 : 20,
          backgroundColor: 'var(--wx-header-bg)',
          borderColor: timeline.chat.kind === 'project' ? 'transparent' : 'var(--wx-divider)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <h1
            className="truncate"
            style={{
              font: 'var(--wx-font-header)',
              color: 'var(--wx-header-title)',
            }}
          >
            {timeline.chat.kind === 'project'
              ? `${timeline.chat.title} (${activeGroupMembers.length + 1})`
              : timeline.chat.title}
          </h1>
          {timeline.chat.kind === 'dm' && dmEndpoint && !dmEndpointRemoved && (
            <span className="shrink-0 text-[11px] text-[#9E9E9E]">
              {formatContactListEngineLabel(dmEndpoint)}
            </span>
          )}
          {dmEndpointRemoved && dmContact && (
            <button
              type="button"
              onClick={() => onOpenContactCard(dmContact.id)}
              className="shrink-0 text-[11px] text-[#B26A00] hover:underline cursor-pointer"
            >
              原服务已移除 · 去更换 &gt;
            </button>
          )}
          {dmArchived && (
            <span className="shrink-0 text-[11px] text-[#A5A4A8]">（已归档 · 只读）</span>
          )}
        </div>

        {/* Strictly max 2 outline icons on right */}
        <div className="no-drag flex items-center gap-[6px] shrink-0">
          {timeline.chat.kind === 'project' && timeline.workspace && (
            <button
              type="button"
              title={`在访达中打开目录：${timeline.workspace.displayPath}`}
              aria-label="在访达中打开项目目录"
              onClick={() =>
                void onRevealDirectory(
                  timeline.workspace!.id,
                  timeline.workspace!.displayPath,
                )
              }
              className="flex items-center justify-center rounded-[6px] text-[#555555] hover:bg-black/[0.05] transition-colors cursor-pointer"
              style={{ width: 32, height: 32 }}
            >
              <FolderIcon size={18} />
            </button>
          )}

          <button
            type="button"
            title={timeline.chat.kind === 'project' ? '群聊设置' : '聊天信息'}
            aria-label="聊天设置"
            aria-expanded={drawerOpen}
            onClick={() => {
              setDrawerInitialSubView('settings')
              setDrawerOpen((v) => !v)
            }}
            className="flex items-center justify-center rounded-[6px] text-[#555555] hover:bg-black/[0.05] transition-colors cursor-pointer"
            style={{
              width: 32,
              height: 32,
              backgroundColor: drawerOpen ? 'rgba(0, 0, 0, 0.05)' : undefined,
            }}
          >
            <MoreHorizontalIcon size={18} />
          </button>
        </div>
      </header>

      {/* Phase 2 C2/C7: 42px Dual-Slot Lightweight Banner (1:1 WeChat 4.0 top strip, project group only) */}
      {timeline.chat.kind === 'project' && timeline.workspace && lockPresentation && (
        <div
          aria-label="项目目录状态横幅"
          className="relative shrink-0 flex items-center gap-4 px-[20px] border-b select-none"
          style={{
            height: 'var(--wx-banner-height)',
            backgroundColor: 'var(--wx-chat-bg)',
            borderColor: 'var(--wx-divider)',
            fontSize: 12.5,
            color: 'var(--wx-banner-text)',
          }}
        >
          {/* Left slot: workspace displayPath + lock state */}
          <div
            ref={wsPopoverRef}
            className={`relative flex items-center gap-1.5 min-w-0 ${
              announcementPreview ? 'shrink-0 max-w-[46%]' : 'flex-1'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                if (lockPresentation.tone === 'blocked') {
                  setVerifyStopOpen(true)
                } else {
                  setWorkspacePopoverOpen((v) => !v)
                }
              }}
              className="flex items-center gap-1.5 min-w-0 text-left hover:opacity-85 cursor-pointer"
            >
              <FolderIcon size={14} className="shrink-0" style={{ color: folderIconColor }} />
              <span className="font-mono text-[12px] text-[#555555] truncate">
                {timeline.workspace.displayPath}
              </span>
              <span className="text-[#D0D0D2] shrink-0">·</span>
              <span
                className={`truncate ${lockPresentation.tone === 'blocked' ? 'font-medium' : ''}`}
                style={{ color: lockColor }}
              >
                {lockPresentation.tone === 'blocked'
                  ? `${lockPresentation.label} · 去核实 >`
                  : lockPresentation.label}
              </span>
            </button>

            {/* 280px lightweight workspace popover for non-blocked states */}
            {workspacePopoverOpen && lockPresentation.tone !== 'blocked' && (
              <div
                role="dialog"
                aria-label="项目目录状态"
                className="wx-popover absolute left-0 top-[34px] z-40 w-[280px] rounded-[10px] p-3.5 text-[12.5px]"
              >
                <div className="font-medium text-[#111111]">绑定项目目录</div>
                <div className="mt-1.5 font-mono text-[12px] text-[#444444] break-all">
                  {timeline.workspace.displayPath}
                </div>
                <div className="mt-2 flex items-center justify-between text-[12px]">
                  <span className="text-[#8C8C8C]">当前状态</span>
                  <span style={{ color: lockColor }} className="font-medium">
                    {lockPresentation.label}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setWorkspacePopoverOpen(false)
                    void onRevealDirectory(
                      timeline.workspace!.id,
                      timeline.workspace!.displayPath,
                    )
                  }}
                  className="mt-3 w-full py-1.5 rounded-[6px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[#191919] text-[12px] font-medium cursor-pointer"
                >
                  在访达中打开
                </button>
              </div>
            )}
          </div>

          {/* Middle 1px x 14px divider + Right slot ONLY when announcement exists (never placeholder!) */}
          {announcementPreview && (
            <>
              <span
                aria-hidden="true"
                className="shrink-0 block"
                style={{
                  width: 1,
                  height: 14,
                  backgroundColor: 'var(--wx-banner-slot-divider)',
                }}
              />
              <button
                type="button"
                aria-label="查看群公告"
                onClick={() => setAnnouncementModal({ open: true, startEditing: false })}
                className="flex-1 min-w-0 flex items-center gap-1.5 text-left hover:opacity-80 cursor-pointer"
              >
                <MegaphoneIcon
                  size={14}
                  className="shrink-0"
                  style={{ color: 'var(--wx-banner-announce-icon)' }}
                />
                <span className="truncate text-[#6E6E70]">
                  群公告：{announcementPreview}
                </span>
                {hasUnreadAnnouncement && (
                  <span
                    aria-label="有未读群公告"
                    className="shrink-0 w-[6px] h-[6px] rounded-full bg-[#FA5151]"
                  />
                )}
                <ChevronRightIcon size={13} className="shrink-0 text-[#B0B0B4] ml-auto" />
              </button>
            </>
          )}
        </div>
      )}

      {/* Timeline */}
      <MessageTimeline
        client={client}
        chatId={timeline.chat.id}
        chatKind={timeline.chat.kind}
        messages={timeline.messages}
        dispatches={timeline.dispatches}
        runs={timeline.runs}
        activeContacts={contacts}
        groups={groups}
        endpoints={endpoints}
        health={health}
        resolveMember={resolveMember}
        preferRemoteProtocol={preferRemoteProtocol}
        highlightedMessageId={highlightedMsgId}
        hasMoreBefore={timeline.hasMoreBefore}
        hasMoreAfter={timeline.hasMoreAfter}
        loadingOlder={loadingOlder}
        onLoadOlder={onLoadOlder}
        onReturnToLatest={onReturnToLatest}
        onJumpToMessage={triggerHighlight}
        onJumpToQuote={handleJumpToQuote}
        onQuoteMessage={(msg) => setQuotedMessage(msg)}
        onQuoteAttachment={(msg, att) => void handleQuoteMessageAttachment(msg, att)}
        onSaveAttachmentToGroup={handleSaveAttachmentToGroup}
        onOpenImageLightbox={(msg, imgIdx) => {
          const imgs = msg.attachments
            .filter((a): a is Extract<Attachment, { kind: 'image' }> => a.kind === 'image')
            .map((a): LightboxImageItem => ({
              selection: { kind: 'message', attachmentId: a.attachmentId },
              saveSelection: { kind: 'message', attachmentId: a.attachmentId },
              name: a.name,
              width: a.width,
              height: a.height,
            }))
          if (imgs.length > 0) {
            setLightbox({ items: imgs, source: msg, initialIndex: imgIdx })
          }
        }}
        onOpenTextPreview={(att) => {
          setTextPreview({
            name: att.name,
            selection: { kind: 'message', attachmentId: att.attachmentId },
            saveSelection: { kind: 'message', attachmentId: att.attachmentId },
          })
        }}
        onCopyMessage={handleCopy}
        onCancelRun={onCancelRun}
        onOpenDiffViewer={(diff) => setActiveDiffId(diff.id)}
        onRequestRollback={(diff, authorName) => void handleRequestRollback(diff, authorName)}
        onOpenVerifyStop={
          timeline.workspace ? () => setVerifyStopOpen(true) : undefined
        }
        onOpenContactCard={onOpenContactCard}
        onOpenServiceSettings={onOpenServiceSettings}
        onTimelineMutated={onRefreshTimeline}
        onShowToast={onShowToast}
      />

      {/* Embedded 10px rounded composer card */}
      <ComposerCard
        client={client}
        draftStore={draftStore}
        chatId={timeline.chat.id}
        chatKind={timeline.chat.kind}
        disabledReason={
          dmArchived
            ? '该联系人已归档，当前私聊为只读历史记录。'
            : dmEndpointRemoved
              ? '原 API 服务已移除，历史聊天记录与记忆仍保留。请前往该联系人名片重新选择底层服务。'
              : null
        }
        groupMembers={activeGroupMembers}
        groups={groups}
        endpoints={endpoints}
        resolveMember={resolveMember}
        preferRemoteProtocol={preferRemoteProtocol}
        quotedMessage={quotedMessage}
        onClearQuote={() => setQuotedMessage(null)}
        pendingAttachments={pendingAttachments}
        onAddPendingAttachment={addPendingAttachment}
        onRemovePendingAttachment={(key) =>
          setPendingAttachments((prev) => prev.filter((item) => item.key !== key))
        }
        onClearPendingAttachments={() => setPendingAttachments([])}
        bannerNotice={bannerNotice}
        onDismissBanner={onDismissBanner}
        sending={sending}
        awaitingWriteConfirm={awaitingWriteConfirm}
        hasRunningTask={cancellableRun !== undefined}
        onStopActiveRun={async () => {
          if (cancellableRun) {
            await onCancelRun(cancellableRun.id, cancellableRun.generation)
          }
        }}
        onSend={onSend}
        initialMentionMenuOpen={initialMentionMenuOpen}
      />

      {/* Right slide-over 280px Group Settings & Group Files Drawer */}
      {client && (
        <GroupSettingsDrawer
          open={drawerOpen}
          initialSubView={drawerInitialSubView}
          client={client}
          chat={timeline.chat}
          workspace={timeline.workspace}
          announcementPreview={announcementPreview}
          hasUnreadAnnouncement={hasUnreadAnnouncement}
          groupFileCount={timeline.groupFileCount}
          activeMembers={
            timeline.chat.kind === 'project'
              ? activeGroupMembers
              : dmContact
                ? [dmContact]
                : []
          }
          allContacts={contacts}
          preferRemoteProtocol={preferRemoteProtocol}
          onClose={() => setDrawerOpen(false)}
          onUpdateProjectGroup={onUpdateProjectGroup}
          onRequestRemoveMember={onRequestRemoveMember}
          onOpenContactCard={(contactId) => {
            setDrawerOpen(false)
            onOpenContactCard(contactId)
          }}
          onOpenAnnouncement={(startEditing) => {
            setDrawerOpen(false)
            setAnnouncementModal({ open: true, startEditing })
          }}
          onPreviewGroupFile={(file) => {
            const selection: StoredSelection = {
              kind: 'group',
              groupFileId: file.id,
              expectedRev: file.rev,
            }
            if (file.kind === 'image') {
              setLightbox({
                source: file,
                items: [{ selection, saveSelection: selection, name: file.name, width: file.width, height: file.height }],
                initialIndex: 0,
              })
            } else {
              setTextPreview({ name: file.name, selection, saveSelection: selection })
            }
          }}
          onQuoteGroupFile={(file) => void handleQuoteGroupFile(file)}
          onUploadFileToChat={handleUploadFromDrawer}
          onGroupFilesChanged={async () => {
            await onRefreshTimeline?.()
          }}
          onShowToast={onShowToast}
        />
      )}

      {/* Phase 2 Modals */}
      {client && announcementModal.open && timeline.chat.kind === 'project' && (
        <AnnouncementModal
          client={client}
          chatId={timeline.chat.id}
          startEditing={announcementModal.startEditing}
          onClose={() => setAnnouncementModal({ open: false, startEditing: false })}
          unreadRev={hasUnreadAnnouncement ? timeline.announcement?.rev : undefined}
          onUpdated={onAnnouncementUpdated}
          onShowToast={onShowToast}
        />
      )}

      {client && lightbox && (
        <ImageLightboxModal
          client={client}
          chatId={timeline.chat.id}
          items={lightbox.items}
          initialIndex={lightbox.initialIndex}
          preferRemoteProtocol={preferRemoteProtocol}
          onClose={() => setLightbox(null)}
          onQuoteItem={({ selection }) => {
            const { source } = lightbox
            if ('attachments' in source && selection.kind === 'message') {
              const image = source.attachments.find(item => item.attachmentId === selection.attachmentId)
              if (image) void handleQuoteMessageAttachment(source, image)
            } else if (!('attachments' in source) && selection.kind === 'group' && source.id === selection.groupFileId) {
              setDrawerOpen(false)
              void handleQuoteGroupFile(source)
            }
          }}
          onShowToast={onShowToast}
        />
      )}

      {client && textPreview && (
        <TextPreviewModal
          client={client}
          chatId={timeline.chat.id}
          name={textPreview.name}
          selection={textPreview.selection}
          {...(textPreview.saveSelection ? { saveSelection: textPreview.saveSelection } : {})}
          onClose={() => setTextPreview(null)}
          onShowToast={onShowToast}
        />
      )}

      {client && activeDiff && (
        <DiffViewerModal
          key={activeDiff.id + ':' + activeDiff.rev}
          client={client}
          chatId={timeline.chat.id}
          diff={activeDiff}
          onClose={() => setActiveDiffId(null)}
          onRequestRollback={(diff) => {
            const ownerMsg = timeline.messages.find((m) => m.diffSummary?.id === diff.id)
            void handleRequestRollback(diff, ownerMsg?.authorName ?? '群成员')
          }}
          onShowToast={onShowToast}
        />
      )}

      {rollbackConfirm && (
        <RollbackConfirmModal
          authorName={rollbackConfirm.authorName}
          diff={rollbackConfirm.diff}
          affectedFiles={rollbackConfirm.affectedFiles}
          busy={rollbackBusy}
          onClose={() => setRollbackConfirm(null)}
          onConfirm={handleConfirmRollback}
        />
      )}

      {rollbackDrift && (
        <RollbackDriftModal
          diff={rollbackDrift.diff}
          driftedFiles={rollbackDrift.driftedFiles}
          workspaceId={timeline.workspace?.id ?? null}
          displayPath={timeline.workspace?.displayPath ?? null}
          onRevealDirectory={onRevealDirectory}
          onClose={() => setRollbackDrift(null)}
        />
      )}

      {client && verifyStopOpen && timeline.workspace && (
        <VerifyStopModal
          client={client}
          chatId={timeline.chat.id}
          workspaceId={timeline.workspace.id}
          displayPath={timeline.workspace.displayPath}
          bindingRev={timeline.workspace.bindingRev}
          onClose={() => setVerifyStopOpen(false)}
          onRevealDirectory={onRevealDirectory}
          onUnlocked={async () => {
            await onRefreshTimeline?.()
          }}
          onShowToast={onShowToast}
        />
      )}
    </main>
  )
}
