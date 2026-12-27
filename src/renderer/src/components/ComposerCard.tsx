import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ErrorCode,
  type ContactGroup,
  type ContactView,
  type EndpointView,
  type EndpointViewV3,
  type FileMeta,
  type Id,
  type MessagePart,
  type MessageV2,
  type PathRequest,
  type Selected,
} from '@shared/contracts'
import {
  areComposerSegmentsEqual,
  createEmptySegments,
  detectMentionTrigger,
  extractMentionContactIds,
  getVisibleText,
  hasComposerContent,
  insertMentionKeepingText,
  isImeComposingEvent,
  reconcileMentionMembers,
  removeLastMention,
  removeMentionById,
  segmentsToMessageParts,
  setVisibleText,
  shouldSendOnKeyDown,
  type ComposerSegment,
} from '@renderer/lib/composer-model'
import {
  createComposerDraftStore,
  type ComposerDraftStore,
} from '@renderer/lib/composer-drafts'
import {
  formatBytes,
  formatErrorCode,
  formatMentionEngineLabel,
  partsToPlainText,
  validateRelativeCreatePath,
} from '@renderer/lib/format'
import { asMockYxinClient, type YxinClient } from '@renderer/lib/yxin-client'
import { AttachmentVisual } from './AttachmentVisual'
import { ContactAvatar, type AvatarMemberLookup } from './Avatar'
import {
  AtSignIcon,
  CloseIcon,
  FileCardIcon,
  FilePlusIcon,
  ImageIcon,
  PaperclipIcon,
  PlusIcon,
} from './Icons'

export type PendingAttachment = {
  key: string
  selection: Selected
  meta: FileMeta
  previewId: Id | null
  expiresAt?: number
  sourceLabel?: string
}

type ComposerCardProps = {
  client?: YxinClient | undefined
  draftStore?: ComposerDraftStore | undefined
  chatId: Id
  chatKind: 'dm' | 'project'
  disabledReason: string | null
  groupMembers: readonly ContactView[]
  groups: readonly ContactGroup[]
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  resolveMember: AvatarMemberLookup
  preferRemoteProtocol: boolean
  quotedMessage: MessageV2 | null
  onClearQuote: () => void
  pendingAttachments: readonly PendingAttachment[]
  onAddPendingAttachment: (item: PendingAttachment) => void
  onRemovePendingAttachment: (key: string) => void
  onClearPendingAttachments: () => void
  bannerNotice: { tone: 'warn' | 'info' | 'error'; text: string } | null
  onDismissBanner: () => void
  sending: boolean
  awaitingWriteConfirm: boolean
  hasRunningTask: boolean
  onStopActiveRun: () => Promise<void>
  onSend: (payload: {
    parts: MessagePart[]
    replyToMessageId?: Id
    attachments?: Selected[]
    write?: { createPath: string } | { files: PathRequest[] }
  }) => Promise<boolean>
  initialMentionMenuOpen?: boolean
}

export function ComposerCard({
  client,
  draftStore,
  chatId,
  chatKind,
  disabledReason,
  groupMembers,
  groups,
  endpoints,
  resolveMember,
  preferRemoteProtocol,
  quotedMessage,
  onClearQuote,
  pendingAttachments,
  onAddPendingAttachment,
  onRemovePendingAttachment,
  onClearPendingAttachments,
  bannerNotice,
  onDismissBanner,
  sending,
  awaitingWriteConfirm,
  hasRunningTask,
  onStopActiveRun,
  onSend,
  initialMentionMenuOpen = false,
}: ComposerCardProps) {
  const [fallbackDraftStore] = useState(createComposerDraftStore)
  const activeDraftStore = draftStore ?? fallbackDraftStore
  const [height, setHeight] = useState(130)
  // A receipt can arrive after the user has left and reopened this chat.
  const snapshot = () => activeDraftStore.snapshot(chatId)
  const stored = useSyncExternalStore(activeDraftStore.subscribe, snapshot, snapshot)
  const segments = useMemo(
    () => stored ? reconcileMentionMembers(stored, chatKind, groupMembers) : createEmptySegments(),
    [stored, chatKind, groupMembers],
  )
  const [writeEnabled, setWriteEnabled] = useState(false)
  const [writeFiles, setWriteFiles] = useState<PathRequest[]>([{ op: 'create', path: '' }])
  const [focused, setFocused] = useState(false)
  const [isComposing, setIsComposing] = useState(false)
  const [draggingOver, setDraggingOver] = useState(false)
  const [localGuidance, setLocalGuidance] = useState<string | null>(null)
  const [pickingAsset, setPickingAsset] = useState(false)
  const [mentionMenu, setMentionMenu] = useState<{
    open: boolean
    query: string
    startOffset: number | null
    caretOffset: number
    activeIndex: number
  }>(() => ({
    open: initialMentionMenuOpen && chatKind === 'project',
    query: '',
    startOffset: null,
    caretOffset: 0,
    activeIndex: 0,
  }))
  const [memoFlash, setMemoFlash] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const resizeOriginRef = useRef<{ startY: number; startH: number } | null>(null)
  const mountedRef = useRef(true)
  const activeChatIdRef = useRef(chatId)
  activeChatIdRef.current = chatId
  const isComposingRef = useRef(false)
  const latestQuotedIdRef = useRef<Id | null>(quotedMessage?.id ?? null)
  latestQuotedIdRef.current = quotedMessage?.id ?? null
  const latestPendingAttachmentsRef = useRef(pendingAttachments)
  latestPendingAttachmentsRef.current = pendingAttachments
  const latestWriteSignatureRef = useRef<string | null>(
    writeEnabled && chatKind === 'project' ? JSON.stringify(writeFiles) : null,
  )
  latestWriteSignatureRef.current =
    writeEnabled && chatKind === 'project' ? JSON.stringify(writeFiles) : null
  const prevChatScopeRef = useRef(`${chatId}:${chatKind}:${initialMentionMenuOpen ? '1' : '0'}`)
  const mockClient = client ? asMockYxinClient(client) : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const scopeKey = `${chatId}:${chatKind}:${initialMentionMenuOpen ? '1' : '0'}`
    if (prevChatScopeRef.current === scopeKey) return
    prevChatScopeRef.current = scopeKey

    setWriteEnabled(false)
    setWriteFiles([{ op: 'create', path: '' }])
    setLocalGuidance(null)
    setDraggingOver(false)
    isComposingRef.current = false
    setIsComposing(false)
    setMentionMenu({
      open: initialMentionMenuOpen && chatKind === 'project',
      query: '',
      startOffset: null,
      caretOffset: 0,
      activeIndex: 0,
    })
  }, [chatId, chatKind, initialMentionMenuOpen])

  useEffect(() => {
    if (stored && !areComposerSegmentsEqual(stored, segments)) {
      activeDraftStore.reconcile(chatId, chatKind, groupMembers)
    }
  }, [activeDraftStore, chatId, chatKind, groupMembers, stored, segments])

  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])
  const endpointById = useMemo(
    () => new Map(endpoints.map((e) => [e.id, e])),
    [endpoints],
  )

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const m of groupMembers) {
      counts.set(m.displayName, (counts.get(m.displayName) ?? 0) + 1)
    }
    const set = new Set<string>()
    for (const [k, v] of counts) {
      if (v > 1) set.add(k)
    }
    return set
  }, [groupMembers])

  const filteredCandidates = useMemo(() => {
    if (chatKind !== 'project') return []
    const q = mentionMenu.query.trim().toLowerCase()
    if (!q) return groupMembers
    return groupMembers.filter((m) => {
      if (m.displayName.toLowerCase().includes(q)) return true
      const grp = m.groupId ? groupById.get(m.groupId)?.name ?? '' : '未分组'
      if (grp.toLowerCase().includes(q)) return true
      const ep = endpointById.get(m.endpointId)
      if (ep && formatMentionEngineLabel(ep).toLowerCase().includes(q)) return true
      return false
    })
  }, [chatKind, endpointById, groupById, groupMembers, mentionMenu.query])

  const mentionPills = segments.filter(
    (s): s is Extract<ComposerSegment, { type: 'mention' }> => s.type === 'mention',
  )
  const visibleText = getVisibleText(segments)

  const commitUserSegments = (next: ComposerSegment[]) => {
    activeDraftStore.save(chatId, next)
  }

  const mentionTargetIds = useMemo(() => extractMentionContactIds(segments), [segments])

  const writePathError = useMemo(() => {
    if (!writeEnabled) return null
    for (const f of writeFiles) {
      const err = validateRelativeCreatePath(f.path)
      if (err) return err
    }
    return null
  }, [writeEnabled, writeFiles])

  const writeTargetError =
    writeEnabled && mentionTargetIds.length !== 1
      ? '文件写入权限一次只能指定 1 位群成员'
      : null

  const hasExpiredAttachment = pendingAttachments.some(
    (att) => att.expiresAt !== undefined && att.expiresAt < Date.now(),
  )

  const hasContent = hasComposerContent(segments) || pendingAttachments.length > 0
  const canSubmit =
    !disabledReason &&
    !sending &&
    hasContent &&
    !hasExpiredAttachment &&
    (!writeEnabled || (!writePathError && !writeTargetError))

  const handlePickAsset = async (kind: 'image' | 'text') => {
    if (!client || pickingAsset) return
    if (pendingAttachments.length >= 4) {
      setLocalGuidance('单条消息最多附带 4 份附件，请先移除部分后再选择。')
      return
    }
    setLocalGuidance(null)
    setPickingAsset(true)
    try {
      const res = await client.asset.pick({ chatId, kind })
      if (!res.ok) {
        if (res.error.code !== ErrorCode.INVALID) {
          setLocalGuidance(formatErrorCode(res.error.code, res.error.message))
        }
        return
      }
      const selection: Selected = { kind: 'picked', pickId: res.data.pickId }
      let previewId: Id | null = null
      if (res.data.kind === 'image') {
        const prevRes = await client.asset.preview({
          chatId,
          ...selection,
          variant: 'thumb',
        })
        if (prevRes.ok && prevRes.data.kind === 'image') {
          previewId = prevRes.data.previewId
        }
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

      onAddPendingAttachment({
        key: `picked:${res.data.pickId}`,
        selection,
        meta,
        previewId,
        expiresAt: res.data.expiresAt,
      })
    } finally {
      setPickingAsset(false)
    }
  }

  const handleSelectCandidate = (member: ContactView) => {
    const trigger =
      mentionMenu.startOffset !== null
        ? { startOffset: mentionMenu.startOffset, caretOffset: mentionMenu.caretOffset }
        : undefined
    const res = insertMentionKeepingText(
      segments,
      member.id,
      member.displayName,
      trigger,
    )
    commitUserSegments(res.segments)
    setMentionMenu({ open: false, query: '', startOffset: null, caretOffset: 0, activeIndex: 0 })
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.focus()
        const pos = Math.min(res.caretOffset, el.value.length)
        el.setSelectionRange(pos, pos)
      }
    })
  }

  const handleTextChange = (nextVal: string, caret: number) => {
    commitUserSegments(setVisibleText(segments, nextVal))
    if (chatKind === 'project') {
      const trigger = detectMentionTrigger(nextVal, caret)
      if (trigger) {
        setMentionMenu({
          open: true,
          query: trigger.query,
          startOffset: trigger.startOffset,
          caretOffset: caret,
          activeIndex: 0,
        })
      } else if (mentionMenu.open) {
        setMentionMenu((prev) => ({ ...prev, open: false, query: '', startOffset: null }))
      }
    }
  }

  const handleSubmit = async () => {
    if (!canSubmit) return
    const currentSegments = activeDraftStore.reconcile(chatId, chatKind, groupMembers)
    const parts = segmentsToMessageParts(currentSegments)
    if (parts.length === 0 && pendingAttachments.length === 0) return

    const submittedChatId = chatId
    const submittedDraftStore = activeDraftStore
    const submittedDraftRev = submittedDraftStore.getRev(submittedChatId)
    const submittedQuoteId = quotedMessage?.id ?? null
    const submittedAttachmentKeys = pendingAttachments.map((a) => a.key)
    const submittedWriteSignature =
      writeEnabled && chatKind === 'project' ? JSON.stringify(writeFiles) : null
    const wasZeroMentionProject =
      chatKind === 'project' && extractMentionContactIds(currentSegments).length === 0

    const payload: {
      parts: MessagePart[]
      replyToMessageId?: Id
      attachments?: Selected[]
      write?: { createPath: string } | { files: PathRequest[] }
    } = { parts }

    if (quotedMessage) {
      payload.replyToMessageId = quotedMessage.id
    }
    if (pendingAttachments.length > 0) {
      payload.attachments = pendingAttachments.map((a) => a.selection)
    }
    if (writeEnabled && chatKind === 'project') {
      const cleaned = writeFiles.map((f) => ({ op: f.op, path: f.path.trim() }))
      if (cleaned.length === 1 && cleaned[0]!.op === 'create') {
        payload.write = { createPath: cleaned[0]!.path }
      } else {
        payload.write = { files: cleaned }
      }
    }

    const accepted = await onSend(payload)
    // Strictly preserve text, mentions, quote, attachments, and write scope on failure/cancel!
    if (!accepted) return

    const clearedDraft = submittedDraftStore.clearIfUnchanged(
      submittedChatId,
      submittedDraftRev,
    )
    if (!mountedRef.current || activeChatIdRef.current !== submittedChatId) {
      return
    }

    if (clearedDraft) setLocalGuidance(null)
    if (
      submittedWriteSignature !== null &&
      latestWriteSignatureRef.current === submittedWriteSignature
    ) {
      setWriteEnabled(false)
      setWriteFiles([{ op: 'create', path: '' }])
    }
    if (submittedQuoteId !== null && latestQuotedIdRef.current === submittedQuoteId) {
      onClearQuote()
    }
    if (submittedAttachmentKeys.length > 0) {
      const submittedSet = new Set(submittedAttachmentKeys)
      const currentAttachments = latestPendingAttachmentsRef.current
      if (
        currentAttachments.length > 0 &&
        currentAttachments.every((item) => submittedSet.has(item.key))
      ) {
        onClearPendingAttachments()
      } else {
        for (const key of submittedAttachmentKeys) {
          onRemovePendingAttachment(key)
        }
      }
    }
    if (wasZeroMentionProject) {
      setMemoFlash(true)
      setTimeout(() => {
        if (mountedRef.current) setMemoFlash(false)
      }, 2400)
    }
  }

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    resizeOriginRef.current = { startY: e.clientY, startH: height }
    const onMove = (moveEvent: MouseEvent) => {
      const origin = resizeOriginRef.current
      if (!origin) return
      const delta = origin.startY - moveEvent.clientY
      setHeight(Math.max(112, Math.min(240, origin.startH + delta)))
    }
    const onUp = () => {
      resizeOriginRef.current = null
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  if (disabledReason) {
    return (
      <div className="shrink-0 mx-[12px] mb-[12px] mt-[8px] rounded-[10px] border border-[#E5E5E5] bg-[#F5F5F6] px-4 py-4 text-center text-[12.5px] text-[#8C8C8C]">
        {disabledReason}
      </div>
    )
  }

  return (
    <div className="relative shrink-0" style={{ margin: 'var(--wx-composer-margin)' }}>
      {memoFlash && (
        <div className="mb-1.5 text-center text-[11.5px] text-[#8C8C8C]">
          未 @ 任何成员，仅记录为群内共享与备忘
        </div>
      )}

      {/* Drag/paste guidance notice (C3: guide to native picker, never read arbitrary local paths) */}
      {localGuidance && (
        <div
          role="status"
          className="mb-2 rounded-[8px] border border-[#D8E8DF] bg-[#F5FBF7] px-3 py-2 text-[12px] text-[#2F6F4E] flex items-center justify-between gap-2"
        >
          <span>{localGuidance}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handlePickAsset('image')}
              className="px-2 py-0.5 rounded-[4px] bg-white border border-[#BCEAD0] text-[#06994C] hover:bg-[#EDF9F2] cursor-pointer"
            >
              选择图片
            </button>
            <button
              type="button"
              onClick={() => void handlePickAsset('text')}
              className="px-2 py-0.5 rounded-[4px] bg-white border border-[#BCEAD0] text-[#06994C] hover:bg-[#EDF9F2] cursor-pointer"
            >
              选择文件
            </button>
            <button
              type="button"
              aria-label="关闭引导"
              onClick={() => setLocalGuidance(null)}
              className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <CloseIcon size={12} />
            </button>
          </div>
        </div>
      )}

      {/* REV_CONFLICT / error banner above composer (never wipes draft) */}
      {bannerNotice && (
        <div
          role="status"
          className="mb-2 rounded-[8px] border px-3 py-2 text-[12px] flex items-center justify-between gap-2"
          style={
            bannerNotice.tone === 'error'
              ? {
                  backgroundColor: 'var(--wx-status-err-bg)',
                  borderColor: 'var(--wx-status-err-border)',
                  color: 'var(--wx-status-err-text)',
                }
              : bannerNotice.tone === 'warn'
                ? {
                    backgroundColor: 'var(--wx-status-warn-bg)',
                    borderColor: 'var(--wx-status-warn-border)',
                    color: 'var(--wx-status-warn-text)',
                  }
                : {
                    backgroundColor: '#F2F2F3',
                    borderColor: '#E5E5E5',
                    color: '#555555',
                  }
          }
        >
          <span>{bannerNotice.text}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={onDismissBanner}
            className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {/* @ Member Picker Popover */}
      {mentionMenu.open && chatKind === 'project' && (
        <div
          role="listbox"
          aria-label="选择要提及的群成员"
          className="wx-popover absolute left-[12px] bottom-[calc(100%+8px)] z-40 rounded-[8px] py-1.5 overflow-hidden"
          style={{
            width: 'var(--wx-mention-width)',
            maxHeight: 'var(--wx-mention-max-height)',
          }}
        >
          <div className="px-3 py-1 text-[11px] text-[#9E9E9E] border-b border-[#F2F2F3]">
            选择群成员（↑↓ 切换，Enter 确认）
          </div>
          <div className="wx-scroll max-h-[204px] py-1">
            {filteredCandidates.length === 0 ? (
              <div className="px-3 py-3 text-[12px] text-[#9E9E9E] text-center">
                未找到匹配的群成员
              </div>
            ) : (
              filteredCandidates.map((member, idx) => {
                const active = idx === mentionMenu.activeIndex
                const groupLabel = member.groupId
                  ? (groupById.get(member.groupId)?.name ?? '未分组')
                  : '未分组'
                const ep = endpointById.get(member.endpointId)
                const engineLabel = ep ? formatMentionEngineLabel(ep) : ''
                const isDup = duplicateNames.has(member.displayName)

                return (
                  <button
                    key={member.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() =>
                      setMentionMenu((prev) => ({ ...prev, activeIndex: idx }))
                    }
                    onMouseDown={(e) => {
                      e.preventDefault()
                      handleSelectCandidate(member)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? '#EDF9F2' : 'transparent',
                    }}
                  >
                    <ContactAvatar
                      contactId={member.id}
                      displayName={member.displayName}
                      avatarAssetId={member.avatarAssetId}
                      size={24}
                      radius={4}
                      preferRemoteProtocol={preferRemoteProtocol}
                    />
                    <span className="text-[13px] font-medium text-[#191919] truncate">
                      {member.displayName}
                    </span>
                    <span
                      className="ml-auto shrink-0 text-[11px] truncate max-w-[116px]"
                      style={{
                        color: isDup ? '#06994C' : '#999999',
                        fontWeight: isDup ? 500 : 400,
                      }}
                    >
                      {groupLabel} · {engineLabel}
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}

      {/* Embedded 10px rounded composer card */}
      <div
        onDragOver={(e) => {
          if (e.dataTransfer?.types.includes('Files')) {
            e.preventDefault()
            setDraggingOver(true)
          }
        }}
        onDragLeave={() => setDraggingOver(false)}
        onDrop={(e) => {
          if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
            e.preventDefault()
            setDraggingOver(false)
            setLocalGuidance(
              '为保护本机文件隐私，Y信不直接读取拖放路径。请点击工具栏的「选择图片」或「选择文件」安全选取。',
            )
          }
        }}
        className="relative flex flex-col border transition-colors"
        style={{
          minHeight: height,
          borderRadius: 'var(--wx-composer-radius)',
          backgroundColor: 'var(--wx-composer-bg)',
          borderColor: focused
            ? 'var(--wx-composer-border-focus)'
            : 'var(--wx-composer-border)',
        }}
      >
        {/* Drag overlay guidance */}
        {draggingOver && (
          <div
            className="absolute inset-0 z-20 flex items-center justify-center rounded-[10px] pointer-events-none px-4 text-center text-[12.5px] font-medium text-[#06994C]"
            style={{
              backgroundColor: 'var(--wx-dropzone-bg)',
              border: '1.5px dashed var(--wx-dropzone-border)',
            }}
          >
            松开后请通过底部「选择图片 / 文件」按钮安全导入附件
          </div>
        )}

        {/* Top resize edge */}
        <div
          onMouseDown={startResize}
          aria-hidden="true"
          className="absolute -top-[3px] left-3 right-3 h-[6px] cursor-ns-resize"
        />

        {/* Pending quote preview bar */}
        {quotedMessage && (
          <div
            className="flex items-center justify-between gap-2 px-2.5 text-[12px] text-[#6E6E70]"
            style={{
              height: 'var(--wx-composer-quote-height)',
              margin: 'var(--wx-composer-quote-margin)',
              backgroundColor: 'var(--wx-composer-quote-bg)',
              borderRadius: 6,
            }}
          >
            <span className="truncate">
              回复 {quotedMessage.authorName}：
              {partsToPlainText(quotedMessage.parts, (id) => resolveMember(id).displayName) ||
                (quotedMessage.attachments[0]
                  ? quotedMessage.attachments[0].kind === 'image'
                    ? '[图片]'
                    : `[文件] ${quotedMessage.attachments[0].name}`
                  : '')}
            </span>
            <button
              type="button"
              aria-label="取消引用"
              onClick={onClearQuote}
              className="p-0.5 text-[#8C8C8C] hover:text-[#333333] cursor-pointer shrink-0"
            >
              <CloseIcon size={12} />
            </button>
          </div>
        )}

        {/* Pending attachments preview strip (C3) */}
        {pendingAttachments.length > 0 && (
          <div className="mx-[12px] mt-[8px] flex items-center gap-2 overflow-x-auto pb-1">
            {pendingAttachments.map((att) => {
              const expired = att.expiresAt !== undefined && att.expiresAt < Date.now()
              if (att.meta.kind === 'image') {
                return (
                  <div
                    key={att.key}
                    className="relative shrink-0 w-[48px] h-[48px] rounded-[6px] overflow-hidden border border-black/[0.08] bg-[#EFEFF1]"
                    title={att.meta.name}
                  >
                    <AttachmentVisual
                      previewId={att.previewId}
                      variant="thumb"
                      alt={att.meta.name}
                      width={48}
                      height={48}
                      preferRemoteProtocol={preferRemoteProtocol}
                      mockArtKind={mockClient?.getMockImageArtKind(att.previewId) ?? 'picked'}
                      className="w-[48px] h-[48px] object-cover"
                    />
                    {expired && (
                      <div className="absolute inset-0 bg-black/55 text-white text-[9px] flex items-center justify-center text-center px-0.5">
                        已过期
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label={`移除附件 ${att.meta.name}`}
                      onClick={() => onRemovePendingAttachment(att.key)}
                      className="absolute top-[2px] right-[2px] w-[16px] h-[16px] rounded-full bg-black/55 hover:bg-black/75 text-white flex items-center justify-center cursor-pointer"
                    >
                      <CloseIcon size={9} />
                    </button>
                  </div>
                )
              }

              return (
                <div
                  key={att.key}
                  className="relative shrink-0 h-[42px] w-[172px] px-2 rounded-[6px] bg-[#F3F3F5] border border-[#E5E5E7] flex items-center gap-2"
                >
                  <FileCardIcon ext={att.meta.ext} width={22} height={26} />
                  <div className="flex-1 min-w-0 pr-3">
                    <div className="text-[12px] text-[#191919] truncate">{att.meta.name}</div>
                    <div className="text-[10.5px] text-[#8C8C8C] truncate">
                      {expired ? '已过期，请重选' : `${formatBytes(att.meta.bytes)}${att.sourceLabel ? ` · ${att.sourceLabel}` : ''}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`移除附件 ${att.meta.name}`}
                    onClick={() => onRemovePendingAttachment(att.key)}
                    className="absolute top-[4px] right-[4px] w-[15px] h-[15px] rounded-full bg-black/15 hover:bg-black/30 text-[#333333] flex items-center justify-center cursor-pointer"
                  >
                    <CloseIcon size={9} />
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {/* Restricted file write scope bar (project group only, supports 1–8 create/modify) */}
        {writeEnabled && chatKind === 'project' && (
          <div style={{ margin: 'var(--wx-write-margin)' }} className="space-y-1">
            {writeFiles.map((wf, idx) => (
              <div
                key={idx}
                className="flex items-center gap-1.5 px-2.5 border text-[12px]"
                style={{
                  height: 'var(--wx-write-height)',
                  backgroundColor: 'var(--wx-write-bg)',
                  borderColor: 'var(--wx-write-border)',
                  borderRadius: 6,
                }}
              >
                {idx === 0 && (
                  <span className="text-[#06994C] font-medium shrink-0">允许本次写文件：</span>
                )}
                <select
                  aria-label={`第 ${idx + 1} 个文件操作类型`}
                  value={wf.op}
                  onChange={(e) => {
                    const op = e.target.value as 'create' | 'modify'
                    setWriteFiles((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, op } : item)),
                    )
                  }}
                  className="bg-transparent text-[11.5px] font-medium text-[#06994C] focus:outline-none cursor-pointer"
                >
                  <option value="create">新建</option>
                  <option value="modify">修改</option>
                </select>
                <input
                  type="text"
                  value={wf.path}
                  onChange={(e) => {
                    const path = e.target.value
                    setWriteFiles((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, path } : item)),
                    )
                  }}
                  placeholder="相对路径，如 src/limit.ts"
                  aria-label={idx === 0 ? '允许新建的相对文件路径' : `第 ${idx + 1} 个相对文件路径`}
                  className="flex-1 min-w-0 bg-transparent font-mono text-[12px] text-[#191919] placeholder:text-[#9AB9A6] focus:outline-none"
                />
                {idx === 0 && writeFiles.length < 8 && (
                  <button
                    type="button"
                    title="再添加一个文件"
                    aria-label="再添加一个文件"
                    onClick={() =>
                      setWriteFiles((prev) => [...prev, { op: 'modify', path: '' }])
                    }
                    className="p-0.5 text-[#06994C] hover:bg-[#DDF5E7] rounded cursor-pointer shrink-0"
                  >
                    <PlusIcon size={12} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={idx === 0 && writeFiles.length === 1 ? '关闭写文件权限' : '移除此文件'}
                  onClick={() => {
                    if (writeFiles.length === 1) {
                      setWriteEnabled(false)
                      setWriteFiles([{ op: 'create', path: '' }])
                    } else {
                      setWriteFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                  }}
                  className="p-0.5 text-[#5D8A70] hover:text-[#191919] cursor-pointer shrink-0"
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            ))}
            {(writeTargetError || (writeFiles.some((f) => f.path.trim().length > 0) && writePathError)) && (
              <p className="mt-1 px-1 text-[11.5px] text-[#D93025]">
                {writeTargetError ?? writePathError}
              </p>
            )}
          </div>
        )}

        {/* Structured mention chips + multi-line text input */}
        <div
          className="flex-1 flex flex-col px-[12px] pt-[10px] pb-[4px] min-h-[60px] cursor-text"
          onClick={() => textareaRef.current?.focus()}
        >
          {mentionPills.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
              {mentionPills.map((pill) => (
                <span
                  key={pill.id}
                  className="inline-flex items-center gap-1 px-2 py-[2px] rounded-[5px] text-[12.5px] font-medium"
                  style={{
                    backgroundColor: '#E7F8EE',
                    color: '#0B5D2A',
                  }}
                >
                  <span>@{pill.displayName}</span>
                  <button
                    type="button"
                    aria-label={`移除提及 ${pill.displayName}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      commitUserSegments(removeMentionById(segments, pill.id))
                    }}
                    className="text-[#4B8A65] hover:text-[#0B5D2A] cursor-pointer"
                  >
                    <CloseIcon size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={visibleText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onCompositionStart={() => {
              isComposingRef.current = true
              setIsComposing(true)
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false
              setIsComposing(false)
              handleTextChange(
                e.currentTarget.value,
                e.currentTarget.selectionStart ?? e.currentTarget.value.length,
              )
            }}
            onChange={(e) => {
              handleTextChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
            }}
            onPaste={(e) => {
              const items = e.clipboardData?.items
              if (!items) return
              const hasFileOrImage = Array.from(items).some(
                (item) => item.kind === 'file' || item.type.startsWith('image/'),
              )
              if (hasFileOrImage) {
                e.preventDefault()
                setLocalGuidance(
                  '为保护剪贴板与文件安全，请点击下方「选择图片」或「选择文件」按钮导入附件。',
                )
              }
            }}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e, isComposing || isComposingRef.current)) {
                return
              }

              if (mentionMenu.open && chatKind === 'project') {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setMentionMenu((prev) => ({
                    ...prev,
                    activeIndex:
                      filteredCandidates.length > 0
                        ? (prev.activeIndex + 1) % filteredCandidates.length
                        : 0,
                  }))
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setMentionMenu((prev) => ({
                    ...prev,
                    activeIndex:
                      filteredCandidates.length > 0
                        ? (prev.activeIndex - 1 + filteredCandidates.length) %
                          filteredCandidates.length
                        : 0,
                  }))
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  const safeIdx =
                    filteredCandidates.length > 0
                      ? Math.min(mentionMenu.activeIndex, filteredCandidates.length - 1)
                      : 0
                  const chosen = filteredCandidates[safeIdx]
                  if (chosen) {
                    e.preventDefault()
                    handleSelectCandidate(chosen)
                    return
                  }
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setMentionMenu((prev) => ({ ...prev, open: false, startOffset: null }))
                  return
                }
              }

              if (
                e.key === 'Backspace' &&
                mentionPills.length > 0 &&
                e.currentTarget.selectionStart === 0 &&
                e.currentTarget.selectionEnd === 0
              ) {
                e.preventDefault()
                commitUserSegments(removeLastMention(segments))
                return
              }

              if (shouldSendOnKeyDown(e, mentionMenu.open, isComposing || isComposingRef.current)) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
            placeholder={
              chatKind === 'project'
                ? '输入消息，键入 @ 选择群成员（Enter 发送，Shift+Enter 换行）'
                : '输入消息（Enter 发送，Shift+Enter 换行）'
            }
            aria-label="聊天输入框"
            className="flex-1 w-full bg-transparent resize-none text-[14px] leading-[1.5] text-[#191919] placeholder:text-[#B5B5B8] focus:outline-none"
          />
        </div>

        {/* Bottom 38px minimal toolbar (strictly 4 icons in project group, 2 in DM; zero dead buttons) */}
        <div
          className="shrink-0 flex items-center justify-between"
          style={{
            height: 'var(--wx-toolbar-height)',
            padding: 'var(--wx-toolbar-padding)',
          }}
        >
          <div className="flex items-center gap-1">
            {chatKind === 'project' && (
              <button
                type="button"
                title="提及群成员 (@)"
                aria-label="提及群成员"
                onClick={() => {
                  setMentionMenu((prev) => ({
                    open: !prev.open,
                    query: '',
                    startOffset: null,
                    caretOffset: textareaRef.current?.selectionStart ?? visibleText.length,
                    activeIndex: 0,
                  }))
                  textareaRef.current?.focus()
                }}
                className="w-[28px] h-[28px] rounded-[6px] flex items-center justify-center text-[#666664] hover:bg-black/[0.05] transition-colors cursor-pointer"
                style={mentionMenu.open ? { color: '#07C160', backgroundColor: '#EDF9F2' } : undefined}
              >
                <AtSignIcon size={17} />
              </button>
            )}

            <button
              type="button"
              title="选择图片"
              aria-label="选择图片"
              disabled={pickingAsset}
              onClick={() => void handlePickAsset('image')}
              className="w-[28px] h-[28px] rounded-[6px] flex items-center justify-center text-[#666664] hover:bg-black/[0.05] transition-colors cursor-pointer disabled:opacity-45"
            >
              <ImageIcon size={17} />
            </button>

            <button
              type="button"
              title="选择文件"
              aria-label="选择文件"
              disabled={pickingAsset}
              onClick={() => void handlePickAsset('text')}
              className="w-[28px] h-[28px] rounded-[6px] flex items-center justify-center text-[#666664] hover:bg-black/[0.05] transition-colors cursor-pointer disabled:opacity-45"
            >
              <PaperclipIcon size={17} />
            </button>

            {chatKind === 'project' && (
              <button
                type="button"
                title="允许本次写文件"
                aria-label="允许本次写文件"
                onClick={() => setWriteEnabled((v) => !v)}
                className="w-[28px] h-[28px] rounded-[6px] flex items-center justify-center text-[#666664] hover:bg-black/[0.05] transition-colors cursor-pointer"
                style={writeEnabled ? { color: '#07C160', backgroundColor: '#EDF9F2' } : undefined}
              >
                <FilePlusIcon size={17} />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {hasRunningTask && (
              <button
                type="button"
                onClick={() => void onStopActiveRun()}
                className="px-2.5 h-[28px] rounded-[6px] border border-[#E0E0E2] bg-white hover:bg-[#F5F5F6] text-[12px] text-[#555555] cursor-pointer"
              >
                停止回复
              </button>
            )}

            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
              className="px-3 text-[12.5px] font-medium transition-colors cursor-pointer disabled:cursor-default"
              style={{
                minWidth: 'var(--wx-send-width)',
                height: 'var(--wx-send-height)',
                borderRadius: 'var(--wx-send-radius)',
                backgroundColor: canSubmit
                  ? 'var(--wx-send-active-bg)'
                  : 'var(--wx-send-disabled-bg)',
                color: canSubmit
                  ? 'var(--wx-send-active-text)'
                  : 'var(--wx-send-disabled-text)',
              }}
            >
              {awaitingWriteConfirm ? '等待确认…' : sending ? '发送中…' : '发送'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
