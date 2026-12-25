import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ErrorCode,
  MEMORY_PHRASES,
  type Attachment,
  type ContactGroup,
  type ContactView,
  type DiffSummary,
  type Dispatch,
  type EndpointHealth,
  type EndpointView,
  type ExecutionStepView,
  type ExecutionSummary,
  type Id,
  type MemorySuggestion,
  type MessagePart,
  type MessageV2,
  type Phrase,
} from '@shared/contracts'
import {
  formatBytes,
  formatDurationMs,
  formatErrorCode,
  formatTimelineTime,
  getProviderDisplayName,
  isEndpointReady,
  partsToPlainText,
  shouldShowTimestamp,
} from '@renderer/lib/format'
import type { TimelineRunView } from '@renderer/lib/timeline-sync'
import { asMockYxinClient, type YxinClient } from '@renderer/lib/yxin-client'
import { AttachmentVisual } from './AttachmentVisual'
import { ContactAvatar, UserAvatar, type AvatarMemberLookup } from './Avatar'
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  DiffFileIcon,
  DownloadIcon,
  FileCardIcon,
  LightbulbIcon,
  ReplyQuoteIcon,
  StopSquareIcon,
} from './Icons'

type MessageTimelineProps = {
  client?: YxinClient | undefined
  chatId: Id
  chatKind: 'dm' | 'project'
  messages: readonly MessageV2[]
  dispatches: readonly (Dispatch & { patch?: boolean })[]
  runs: readonly TimelineRunView[]
  activeContacts: readonly ContactView[]
  groups: readonly ContactGroup[]
  endpoints: readonly EndpointView[]
  health: readonly EndpointHealth[]
  resolveMember: AvatarMemberLookup
  preferRemoteProtocol: boolean
  highlightedMessageId: Id | null
  onJumpToMessage: (messageId: Id) => void
  onQuoteMessage: (message: MessageV2) => void
  onQuoteAttachment?: ((message: MessageV2, attachment: Attachment) => void) | undefined
  onSaveAttachmentToGroup?: ((attachment: Attachment) => Promise<void>) | undefined
  onOpenImageLightbox?: ((message: MessageV2, imageIndex: number) => void) | undefined
  onOpenTextPreview?: ((attachment: Attachment) => void) | undefined
  onCopyMessage: (text: string) => void
  onCancelRun: (runId: Id, generation: number) => Promise<void>
  onOpenDiffViewer?: ((diff: DiffSummary) => void) | undefined
  onRequestRollback?: ((diff: DiffSummary, authorName: string) => void) | undefined
  onOpenVerifyStop?: (() => void) | undefined
  onOpenContactCard?: ((contactId: Id) => void) | undefined
  onOpenServiceSettings: () => void
  onTimelineMutated?: (() => Promise<void>) | undefined
  onShowToast?: ((text: string) => void) | undefined
}

function SafeTextRuns({ text, isSelf }: { text: string; isSelf: boolean }) {
  const segments = text.split(/(`[^`\n]+`)/g)
  return (
    <>
      {segments.map((seg, i) => {
        if (seg.length >= 2 && seg.startsWith('`') && seg.endsWith('`')) {
          return (
            <code
              key={i}
              className="mx-0.5 px-1.5 py-[1px] rounded-[4px] font-mono text-[12.5px]"
              style={{
                backgroundColor: isSelf ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.06)',
              }}
            >
              {seg.slice(1, -1)}
            </code>
          )
        }
        return <span key={i}>{seg}</span>
      })}
    </>
  )
}

function SafeMessageParts({
  parts,
  isSelf,
  resolveName,
}: {
  parts: readonly MessagePart[]
  isSelf: boolean
  resolveName: (contactId: Id) => string
}) {
  return (
    <div className="space-y-1.5">
      {parts.map((part, idx) => {
        if (part.kind === 'code') {
          return (
            <div
              key={idx}
              className="rounded-[6px] overflow-hidden border border-black/[0.06]"
              style={{
                backgroundColor: isSelf ? 'rgba(255, 255, 255, 0.55)' : '#E9E9EC',
              }}
            >
              {part.language && (
                <div className="px-2.5 py-1 text-[10.5px] font-mono text-[#7A7A7D] border-b border-black/[0.05]">
                  {part.language}
                </div>
              )}
              <pre className="m-0 px-2.5 py-2 overflow-x-auto font-mono text-[12.5px] leading-[1.55] text-[#191919] whitespace-pre">
                <code>{part.text}</code>
              </pre>
            </div>
          )
        }
        if (part.kind === 'mention') {
          return (
            <span
              key={idx}
              className="font-semibold mr-0.5"
              style={{
                color: isSelf ? 'var(--wx-mention-self-ink)' : 'var(--wx-mention-peer-ink)',
              }}
            >
              @{resolveName(part.contactId)}
            </span>
          )
        }
        return (
          <span key={idx} className="whitespace-pre-wrap break-words">
            <SafeTextRuns text={part.text} isSelf={isSelf} />
          </span>
        )
      })}
    </div>
  )
}

/* ============================================================================
 * Phase 2 C4: Strictly Default-Collapsed 1-Line Execution Trace (Red Line 9)
 * ========================================================================== */
function ExecutionTracePill({
  client,
  chatId,
  runId,
  generation,
  summary,
}: {
  client?: YxinClient | undefined
  chatId: Id
  runId: Id
  generation: number
  summary: ExecutionSummary
}) {
  // Strictly collapsed by default (Red Line 9)
  const [expanded, setExpanded] = useState(false)
  const [steps, setSteps] = useState<ExecutionStepView[]>([])
  const [nextStep, setNextStep] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expandedStepId, setExpandedStepId] = useState<number | null>(null)

  const traceRequest = useRef(0)
  const fetchSteps = async (afterStep: number) => {
    if (!client) return
    const request = ++traceRequest.current
    setLoading(true)
    setError(null)
    const res = await client.run.getTrace({
      chatId,
      runId,
      generation,
      afterStep,
      expectedRev: summary.rev,
    })
    if (traceRequest.current !== request) return
    setLoading(false)
    if (!res.ok) {
      setError(formatErrorCode(res.error.code, res.error.message))
      return
    }
    setSteps((prev) => (afterStep > 0 ? [...prev, ...res.data.steps] : res.data.steps))
    setNextStep(res.data.next)
  }

  useEffect(() => {
    if (expanded) void fetchSteps(0)
    // A slower page from a previous revision must not overwrite new steps.
    return () => { traceRequest.current++ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, chatId, runId, generation, summary.rev])

  const isRunning =
    summary.state === 'queued' || summary.state === 'starting' || summary.state === 'running'
  const summaryLabel = isRunning
    ? summary.activeLabel
      ? `${summary.activeLabel}（共 ${summary.totalSteps} 步）`
      : `正在处理（已执行 ${summary.totalSteps} 步）`
    : summary.doneSummary
      ? summary.doneSummary
      : summary.hasFailure
        ? `已执行 ${summary.totalSteps} 步（含未通过项）`
        : `已完成 ${summary.totalSteps} 个步骤`

  return (
    <div className="mb-[4px] max-w-full">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1.5 h-[24px] px-2 rounded-[6px] text-[12px] hover:bg-[#F2F2F4] transition-colors cursor-pointer"
        style={{ color: 'var(--wx-trace-trigger-text)' }}
      >
        {isRunning ? (
          <span className="inline-block w-[6px] h-[6px] rounded-full bg-[#8C8C8C] wx-dot-1 shrink-0" />
        ) : summary.hasFailure ? (
          <AlertTriangleIcon size={12} className="text-[#D93025] shrink-0" />
        ) : (
          <CheckIcon size={12} className="text-[#07C160] shrink-0" />
        )}
        <span className="truncate">{summaryLabel}</span>
        <span className="shrink-0 text-[#A5A4A8]">·</span>
        <span className="shrink-0">{expanded ? '收起 ▴' : '展开过程 ▾'}</span>
      </button>

      {expanded && (
        <div
          aria-label="执行过程步骤"
          className="mt-1 rounded-[8px] border px-3 py-2 text-[12px] wx-scroll max-h-[220px]"
          style={{
            backgroundColor: 'var(--wx-trace-panel-bg)',
            borderColor: 'var(--wx-trace-panel-border)',
          }}
        >
          <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#EFEFEF] text-[11.5px] text-[#8C8C8C]">
            <span>执行过程（{summary.totalSteps} 步）</span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="hover:text-[#333333] cursor-pointer"
            >
              收起 ▴
            </button>
          </div>

          {loading && steps.length === 0 ? (
            <div className="py-2 text-[#9E9E9E]">正在加载执行步骤…</div>
          ) : error ? (
            <div className="py-2 text-[#D93025]">{error}</div>
          ) : steps.length === 0 ? (
            <div className="py-2 text-[#9E9E9E]">暂无可展示的详细步骤</div>
          ) : (
            <ul className="space-y-1.5 m-0 p-0 list-none">
              {steps.map((step) => {
                const dur = formatDurationMs(step.durationMs)
                const openSummary = expandedStepId === step.step
                return (
                  <li key={`${runId}-${generation}-${step.step}`}>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          step.summary &&
                          setExpandedStepId(openSummary ? null : step.step)
                        }
                        className={`flex items-start gap-1.5 text-left min-w-0 ${
                          step.summary ? 'cursor-pointer hover:text-[#111111]' : 'cursor-default'
                        }`}
                      >
                        <span className="mt-[3px] shrink-0">
                          {step.status === 'done' ? (
                            <CheckIcon size={11} className="text-[#07C160]" />
                          ) : step.status === 'failed' ? (
                            <AlertTriangleIcon size={11} className="text-[#D93025]" />
                          ) : (
                            <span className="inline-block w-[6px] h-[6px] rounded-full bg-[#8C8C8C] wx-dot-1" />
                          )}
                        </span>
                        <span className="text-[12.5px] text-[#333333] leading-[1.45] break-words">
                          {step.label}
                        </span>
                      </button>
                      {dur && (
                        <span className="shrink-0 text-[11px] text-[#A5A4A8]">{dur}</span>
                      )}
                    </div>
                    {step.summary && (openSummary || steps.length <= 3) && (
                      <div className="pl-[17px] mt-0.5 text-[11.5px] text-[#7A7A7D] leading-[1.45] whitespace-pre-wrap break-words">
                        {step.summary}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {nextStep !== null && (
            <div className="mt-2 pt-1.5 border-t border-[#EFEFEF] text-center">
              <button
                type="button"
                disabled={loading}
                onClick={() => void fetchSteps(nextStep)}
                className="text-[11.5px] text-[#07C160] hover:underline cursor-pointer"
              >
                {loading ? '加载中…' : '加载更多步骤'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * Phase 2 C1 & C3: Image Bubbles & WeChat Native White File Cards
 * ========================================================================== */
function MessageImageTile({
  client,
  chatId,
  attachment,
  single,
  preferRemoteProtocol,
  onClick,
}: {
  client?: YxinClient | undefined
  chatId: Id
  attachment: Extract<Attachment, { kind: 'image' }>
  single: boolean
  preferRemoteProtocol: boolean
  onClick: () => void
}) {
  const [previewId, setPreviewId] = useState<Id | null>(null)
  const mockClient = client ? asMockYxinClient(client) : null

  useEffect(() => {
    if (!client) return
    let cancelled = false
    void client.asset
      .preview({
        chatId,
        kind: 'message',
        attachmentId: attachment.attachmentId,
        variant: 'thumb',
      })
      .then((res) => {
        if (!cancelled && res.ok && res.data.kind === 'image') {
          setPreviewId(res.data.previewId)
        }
      })
    return () => {
      cancelled = true
    }
  }, [attachment.attachmentId, chatId, client])

  const ratio = attachment.width && attachment.height ? attachment.width / attachment.height : 1.5
  const isLong = ratio < 0.45
  let displayW = 96
  let displayH = 96
  if (single) {
    if (ratio >= 1) {
      displayW = Math.min(240, Math.max(120, Math.round(attachment.width * 0.2)))
      displayH = Math.max(60, Math.min(240, Math.round(displayW / ratio)))
    } else {
      displayH = Math.min(240, Math.max(120, Math.round(attachment.height * 0.2)))
      displayW = Math.max(60, Math.min(240, Math.round(displayH * ratio)))
    }
  }

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`查看图片 ${attachment.name}`}
      className="relative block rounded-[8px] overflow-hidden cursor-pointer bg-[#EFEFF1] hover:brightness-[0.97] transition"
      style={{
        width: displayW,
        height: displayH,
        border: '1px solid var(--wx-image-bubble-border)',
      }}
    >
      <AttachmentVisual
        previewId={previewId}
        variant="thumb"
        alt={attachment.name}
        width={displayW}
        height={displayH}
        preferRemoteProtocol={preferRemoteProtocol}
        mockArtKind={mockClient?.getMockImageArtKind(previewId) ?? 'ui-mockup'}
        className="w-full h-full object-cover"
      />
      {isLong && single && (
        <span className="absolute right-1.5 bottom-1.5 px-1.5 py-0.5 rounded-[4px] bg-black/50 text-white text-[10px]">
          长图
        </span>
      )}
    </button>
  )
}

function MessageFileCard({
  client,
  chatId,
  chatKind,
  isSelf,
  message,
  attachment,
  onOpenPreview,
  onQuoteAttachment,
  onSaveToGroup,
  onCopyFilename,
  onShowToast,
}: {
  client?: YxinClient | undefined
  chatId: Id
  chatKind: 'dm' | 'project'
  isSelf: boolean
  message: MessageV2
  attachment: Extract<Attachment, { kind: 'file' }>
  onOpenPreview?: (() => void) | undefined
  onQuoteAttachment?: (() => void) | undefined
  onSaveToGroup?: (() => void) | undefined
  onCopyFilename: () => void
  onShowToast?: ((text: string) => void) | undefined
}) {
  const handleSaveAs = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!client) return
    const res = await client.asset.saveAs({
      chatId,
      kind: 'message',
      attachmentId: attachment.attachmentId,
    })
    if (res.ok && res.data.saved) {
      onShowToast?.(`已另存到本地：${attachment.name}`)
    } else if (!res.ok) {
      onShowToast?.(formatErrorCode(res.error.code, res.error.message))
    }
  }

  return (
    <div
      className="group/file rounded-[8px] border bg-white transition-colors hover:border-[#D5D5D8]"
      style={{
        width: 'min(100%, var(--wx-file-card-width))',
        borderColor: 'var(--wx-file-card-border)',
        backgroundColor: 'var(--wx-file-card-bg)',
      }}
    >
      <button
        type="button"
        onClick={onOpenPreview}
        className="w-full px-[14px] py-[12px] flex items-center gap-3 text-left cursor-pointer"
      >
        <div className="flex-1 min-w-0">
          <div className="text-[13.5px] font-medium text-[#191919] leading-[1.4] wx-line-clamp-2 break-all">
            {attachment.name}
          </div>
          <div className="mt-1.5 text-[11.5px] text-[#8C8C8C]">
            {formatBytes(attachment.bytes)} · {attachment.ext.toUpperCase()}
          </div>
        </div>
        <FileCardIcon ext={attachment.ext} width={36} height={42} />
      </button>

      <div className="px-[12px] h-[30px] border-t border-[#F2F2F3] flex items-center justify-between text-[11.5px] text-[#7A7A7D]">
        <div className="flex items-center gap-2.5">
          {onQuoteAttachment && message.state === 'complete' && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onQuoteAttachment()
              }}
              className="hover:text-[#07C160] cursor-pointer"
            >
              引用
            </button>
          )}
          {chatKind === 'project' && isSelf && onSaveToGroup && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onSaveToGroup()
              }}
              className="hover:text-[#07C160] cursor-pointer"
            >
              存为群文件
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            title="另存为…"
            aria-label={`另存 ${attachment.name}`}
            onClick={(e) => void handleSaveAs(e)}
            className="hover:text-[#191919] cursor-pointer"
          >
            <DownloadIcon size={12} />
          </button>
          <button
            type="button"
            title="复制文件名"
            aria-label={`复制文件名 ${attachment.name}`}
            onClick={(e) => {
              e.stopPropagation()
              onCopyFilename()
            }}
            className="hover:text-[#191919] cursor-pointer"
          >
            <CopyIcon size={12} />
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * Phase 2 C5: WeChat White Code Change Summary Card (Red Line 11)
 * ========================================================================== */
function DiffSummaryCard({
  diff,
  authorName,
  onOpenViewer,
  onRequestRollback,
}: {
  diff: DiffSummary
  authorName: string
  onOpenViewer?: ((diff: DiffSummary) => void) | undefined
  onRequestRollback?: ((diff: DiffSummary, authorName: string) => void) | undefined
}) {
  const isRolledBack = diff.state === 'rolled_back'
  const isDrifted = diff.state === 'drifted'
  const isBlocked = diff.state === 'blocked'
  const titleText = isRolledBack
    ? `已撤回 ${diff.fileCount} 个文件的改动`
    : isBlocked
      ? `改动待核实（${diff.fileCount} 个文件）`
      : `已更新 ${diff.fileCount} 个文件`

  const footerNote = isRolledBack
    ? '已恢复至修改前'
    : isDrifted
      ? '文件之后有新改动'
      : isBlocked
        ? '需人工核对目录'
        : '本次回复产生'

  return (
    <div
      aria-label="代码改动卡片"
      className="mt-[6px] rounded-[8px] border bg-white overflow-hidden"
      style={{
        width: 'min(100%, 340px)',
        backgroundColor: 'var(--wx-diff-card-bg)',
        borderColor: 'var(--wx-diff-card-border)',
        boxShadow: 'var(--wx-diff-card-shadow)',
      }}
    >
      <div className="px-[14px] pt-[12px] pb-[10px]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <DiffFileIcon
              size={16}
              className="shrink-0"
              style={{ color: isRolledBack ? '#8C8C8C' : isBlocked ? '#B26A00' : '#07C160' }}
            />
            <span className="text-[13.5px] font-semibold text-[#191919] truncate">
              {titleText}
            </span>
          </div>

          {isRolledBack ? (
            <span className="shrink-0 px-1.5 py-0.5 rounded-[4px] bg-[#F2F2F3] text-[#8C8C8C] text-[11px]">
              已撤回
            </span>
          ) : (
            <span className="shrink-0 text-[11.5px] font-mono">
              <span style={{ color: 'var(--wx-diff-add-ink)' }}>+{diff.added}</span>
              <span className="text-[#A5A4A8]"> / </span>
              <span style={{ color: 'var(--wx-diff-del-ink)' }}>-{diff.deleted}</span>
              <span className="text-[#8C8C8C] font-sans ml-0.5">行</span>
            </span>
          )}
        </div>

        {/* First 3 files preview */}
        <div className="mt-2 space-y-1">
          {diff.files.slice(0, 3).map((file) => (
            <div
              key={file.index}
              className="flex items-center justify-between gap-2 text-[12px]"
            >
              {file.restricted ? (
                <span className="text-[#9E9E9E]">受限文件（内容受限）</span>
              ) : (
                <>
                  <span className="font-mono text-[#555555] truncate">{file.path}</span>
                  <span className="shrink-0 flex items-center gap-1.5 text-[11px]">
                    <span className="text-[#8C8C8C]">{file.op === 'create' ? '新建' : '修改'}</span>
                    <span className="font-mono" style={{ color: 'var(--wx-diff-add-ink)' }}>
                      +{file.added}
                    </span>
                    {file.deleted > 0 && (
                      <span className="font-mono" style={{ color: 'var(--wx-diff-del-ink)' }}>
                        -{file.deleted}
                      </span>
                    )}
                  </span>
                </>
              )}
            </div>
          ))}
          {diff.fileCount > 3 && (
            <div className="text-[11.5px] text-[#9E9E9E]">等共 {diff.fileCount} 个文件</div>
          )}
        </div>
      </div>

      {/* Bottom divider & actions */}
      <div className="h-[34px] px-[12px] border-t border-[#F0F0F2] flex items-center justify-between gap-2 text-[12px]">
        <span className="text-[#9E9E9E] truncate">{footerNote}</span>
        <div className="flex items-center gap-3.5 shrink-0">
          <button
            type="button"
            onClick={() => onOpenViewer?.(diff)}
            className="text-[#07C160] hover:text-[#06AD56] font-medium cursor-pointer"
          >
            查看改动
          </button>
          {diff.canRollback && diff.state === 'applied' && (
            <button
              type="button"
              onClick={() => onRequestRollback?.(diff, authorName)}
              className="text-[#6E6E70] hover:text-[#D93025] cursor-pointer"
            >
              撤回本次改动
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * Phase 2 C6: Local-Rule "建议记住" Light Card (Red Line 12)
 * ========================================================================== */
function MemorySuggestionStrip({
  client,
  authorName,
  suggestion,
  written,
  onRemembered,
  onOpenContactCard,
  onMutated,
  onShowToast,
}: {
  client?: YxinClient | undefined
  authorName: string
  suggestion: MemorySuggestion
  written: boolean
  onRemembered: () => void
  onOpenContactCard?: ((contactId: Id) => void) | undefined
  onMutated?: (() => Promise<void>) | undefined
  onShowToast?: ((text: string) => void) | undefined
}) {
  const [editing, setEditing] = useState(false)
  const [selectedPhrase, setSelectedPhrase] = useState<Phrase>(suggestion.content)
  const [busy, setBusy] = useState(false)
  const [resultState, setResultState] = useState<'pending' | 'dismissed' | 'conflict'>(
    'pending',
  )

  const phrases = MEMORY_PHRASES[suggestion.preference]

  if (resultState === 'dismissed') return null

  if (written) {
    return (
      <div
        className="mt-[6px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border text-[12px]"
        style={{
          backgroundColor: 'var(--wx-memory-tip-bg)',
          borderColor: 'var(--wx-memory-tip-border)',
          color: '#06994C',
        }}
      >
        <CheckIcon size={12} className="shrink-0" />
        <span>已写入「{authorName}」的独立记忆</span>
        {onOpenContactCard && (
          <button
            type="button"
            onClick={() => onOpenContactCard(suggestion.contactId)}
            className="ml-1 text-[#07C160] hover:underline font-medium cursor-pointer"
          >
            查看 &gt;
          </button>
        )}
      </div>
    )
  }

  if (resultState === 'conflict') {
    return (
      <div
        className="mt-[6px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border text-[12px]"
        style={{
          backgroundColor: 'var(--wx-status-warn-bg)',
          borderColor: 'var(--wx-status-warn-border)',
          color: 'var(--wx-status-warn-text)',
        }}
      >
        <span>「{authorName}」的记忆文件存在外部修改，暂未写入</span>
        {onOpenContactCard && (
          <button
            type="button"
            onClick={() => onOpenContactCard(suggestion.contactId)}
            className="ml-1 font-medium underline cursor-pointer"
          >
            去处理 &gt;
          </button>
        )}
      </div>
    )
  }

  const handleDecision = async (action: 'remember' | 'dismiss') => {
    if (!client || busy) return
    setBusy(true)
    const res = await client.contacts.decideSuggestion(
      action === 'remember'
        ? {
            contactId: suggestion.contactId,
            suggestionId: suggestion.id,
            expectedRev: suggestion.rev,
            expectedPersonaRev: suggestion.personaRev,
            action: 'remember',
            ...(selectedPhrase !== suggestion.content ? { editedContent: selectedPhrase } : {}),
          }
        : {
            contactId: suggestion.contactId,
            suggestionId: suggestion.id,
            expectedRev: suggestion.rev,
            expectedPersonaRev: suggestion.personaRev,
            action: 'dismiss',
          },
    )
    setBusy(false)
    if (!res.ok) {
      if (res.error.code === ErrorCode.BASE_CHANGED) {
        setResultState('conflict')
        return
      }
      onShowToast?.(formatErrorCode(res.error.code, res.error.message))
      return
    }
    if (action === 'remember') {
      onRemembered()
      onShowToast?.(`已让「${authorName}」记住：${selectedPhrase}`)
    } else {
      setResultState('dismissed')
    }
    await onMutated?.()
  }

  return (
    <div
      aria-label="记忆建议"
      className="mt-[6px] rounded-[8px] border px-2.5 py-1.5 text-[12px] space-y-1.5"
      style={{
        backgroundColor: 'var(--wx-memory-tip-bg)',
        borderColor: 'var(--wx-memory-tip-border)',
        color: 'var(--wx-memory-tip-text)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <LightbulbIcon size={13} className="shrink-0 text-[#E8A825]" />
          <span className="break-words">
            要让「{authorName}」以后都记住：
            <strong className="font-medium text-[#191919]">“{selectedPhrase}”</strong>
            吗？
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDecision('remember')}
            className="h-[24px] px-2.5 rounded-[5px] bg-[#E7F8EE] hover:bg-[#D7F3E3] text-[#06994C] font-medium cursor-pointer disabled:opacity-50"
          >
            记住
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing((v) => !v)}
            className="h-[24px] px-1.5 rounded-[5px] text-[#7A7A7D] hover:text-[#191919] cursor-pointer"
          >
            改一下
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDecision('dismiss')}
            className="h-[24px] px-1.5 rounded-[5px] text-[#8C8C8C] hover:text-[#333333] cursor-pointer"
          >
            忽略
          </button>
        </div>
      </div>

      {/* Inline fixed-phrase switcher per C6 */}
      {editing && (
        <div className="pt-1 border-t border-[#EAEAEF] flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-[#8C8C8C]">选择措辞：</span>
          {phrases.map((phrase) => (
            <button
              key={phrase}
              type="button"
              onClick={() => {
                setSelectedPhrase(phrase)
                setEditing(false)
              }}
              className="px-2 py-0.5 rounded-[4px] border text-[11.5px] cursor-pointer"
              style={
                selectedPhrase === phrase
                  ? { backgroundColor: '#EDF9F2', borderColor: '#07C160', color: '#06994C' }
                  : { backgroundColor: '#FFFFFF', borderColor: '#E5E5E7', color: '#555555' }
              }
            >
              {phrase}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * Main MessageTimeline
 * ========================================================================== */
export function MessageTimeline({
  client,
  chatId,
  chatKind,
  messages,
  dispatches,
  runs,
  activeContacts,
  groups,
  endpoints,
  health,
  resolveMember,
  preferRemoteProtocol,
  highlightedMessageId,
  onJumpToMessage,
  onQuoteMessage,
  onQuoteAttachment,
  onSaveAttachmentToGroup,
  onOpenImageLightbox,
  onOpenTextPreview,
  onCopyMessage,
  onCancelRun,
  onOpenDiffViewer,
  onRequestRollback,
  onOpenVerifyStop,
  onOpenContactCard,
  onOpenServiceSettings,
  onTimelineMutated,
  onShowToast,
}: MessageTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const msgRefs = useRef<Map<Id, HTMLDivElement>>(new Map())
  const prevCountRef = useRef(messages.length)
  const [unseenCount, setUnseenCount] = useState(0)
  // A refreshed snapshot removes accepted suggestions immediately. Keep the
  // receipt outside the strip, which may already be unmounted when IPC resolves.
  const [written, setWritten] = useState<{ messageId: Id; suggestion: MemorySuggestion } | null>(null)
  useEffect(() => {
    if (!written) return
    const timer = setTimeout(() => setWritten(null), 5000)
    return () => clearTimeout(timer)
  }, [written])
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    message: MessageV2
  } | null>(null)

  const contactById = useMemo(
    () => new Map(activeContacts.map((c) => [c.id, c])),
    [activeContacts],
  )
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])
  const endpointById = useMemo(
    () => new Map(endpoints.map((e) => [e.id, e])),
    [endpoints],
  )
  const healthById = useMemo(
    () => new Map(health.map((h) => [h.endpointId, h])),
    [health],
  )

  const dispatchByReplyId = useMemo(
    () => new Map(dispatches.map((d) => [d.replyId, d])),
    [dispatches],
  )
  const runByDispatchId = useMemo(
    () => new Map(runs.map((r) => [r.dispatchId, r])),
    [runs],
  )

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of activeContacts) {
      counts.set(c.displayName, (counts.get(c.displayName) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [name, count] of counts) {
      if (count > 1) dups.add(name)
    }
    return dups
  }, [activeContacts])

  const resolveName = (contactId: Id): string => resolveMember(contactId).displayName

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = messages.length ? el.scrollHeight : 0
    prevCountRef.current = messages.length
    setUnseenCount(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const delta = messages.length - prevCountRef.current
    prevCountRef.current = messages.length

    if (!messages.length) {
      el.scrollTop = 0
      setUnseenCount(0)
      return
    }
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    if (delta > 0 && distFromBottom > 120) {
      setUnseenCount((c) => c + delta)
    } else if (delta !== 0) {
      el.scrollTop = el.scrollHeight
    }
  }, [messages.length])

  useEffect(() => {
    if (!highlightedMessageId) return
    const target = msgRefs.current.get(highlightedMessageId)
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [highlightedMessageId])

  useEffect(() => {
    const closeMenu = () => setContextMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null)
    }
    document.addEventListener('mousedown', closeMenu)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', closeMenu)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const scrollToBottom = () => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setUnseenCount(0)
  }

  // Only show unready service banner for non-optional unready endpoints (or if NO endpoint is ready)
  const anyReady = endpoints.some((ep) => isEndpointReady(healthById.get(ep.id)))
  const unreadyEndpoints = endpoints.filter((ep) => {
    const h = healthById.get(ep.id)
    if (isEndpointReady(h)) return false
    if (anyReady && ep.provider === 'claude-code' && (h?.probeIssue === 'NOT_INSTALLED' || h?.cli === 'missing')) {
      return false
    }
    return true
  })

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {unseenCount > 0 && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="wx-popover absolute right-[20px] top-[12px] z-20 px-3.5 flex items-center gap-1 text-[12px] font-medium text-[#07C160] hover:bg-[#F7FBF8] cursor-pointer"
          style={{
            height: 'var(--wx-new-message-height)',
            borderRadius: 'var(--wx-new-message-radius)',
          }}
        >
          <span>↓ {unseenCount} 条新消息</span>
        </button>
      )}

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 60 && unseenCount > 0) {
            setUnseenCount(0)
          }
        }}
        className={`wx-scroll flex-1 px-[20px] py-[14px] ${messages.length ? '' : 'flex flex-col'}`}
      >
        {unreadyEndpoints.length > 0 && (
          <div className="mb-4 mx-auto max-w-[520px] rounded-[10px] border border-[#EAEAEA] bg-white px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[12.5px] font-medium text-[#191919]">
                {unreadyEndpoints.map((e) => getProviderDisplayName(e.provider)).join(' / ')} 尚未就绪
              </div>
              <p className="text-[12px] text-[#7A7A7D] mt-0.5">
                请先确认本机服务已登录，再点击「检测服务」。
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenServiceSettings}
              className="shrink-0 px-3 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12px] font-medium cursor-pointer"
            >
              检测服务
            </button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="flex-1 min-h-[110px] flex flex-col items-center justify-center text-center px-6">
            <p className="text-[13px] text-[#9E9E9E]">
              {chatKind === 'project'
                ? '在下方输入 @ 即可点名群里的 AI 成员开始协作；不 @ 则仅记录为群内共享与备忘。'
                : '直接发送消息即可与该 AI 联系人开始 1v1 对话。'}
            </p>
          </div>
        ) : (
          <div>
            {messages.map((msg, idx) => {
              const prev = idx > 0 ? messages[idx - 1] : undefined
              const showTime = shouldShowTimestamp(prev ? prev.createdAt : null, msg.createdAt)
              const sameAuthorAsPrev =
                !showTime &&
                prev !== undefined &&
                prev.authorContactId === msg.authorContactId
              const isSelf = msg.authorContactId === null
              const dispatch = dispatchByReplyId.get(msg.id)
              const run = dispatch ? runByDispatchId.get(dispatch.id) : undefined
              const isHighlighted = highlightedMessageId === msg.id

              const peerInfo =
                msg.authorContactId !== null ? resolveMember(msg.authorContactId) : null
              const activeContact =
                msg.authorContactId !== null ? contactById.get(msg.authorContactId) : undefined
              const isArchivedSender = msg.authorContactId !== null && !activeContact
              const disambiguateGroup =
                activeContact && duplicateNames.has(activeContact.displayName)
                  ? (activeContact.groupId ? groupById.get(activeContact.groupId)?.name : '未分组')
                  : null
              const disambiguateEngine =
                activeContact && duplicateNames.has(activeContact.displayName)
                  ? (() => {
                      const ep = endpointById.get(activeContact.endpointId)
                      return ep ? getProviderDisplayName(ep.provider) : null
                    })()
                  : null

              const canStop =
                run !== undefined &&
                (run.state === 'queued' || run.state === 'starting' || run.state === 'running')
              const isStopUnverified = run?.state === 'stop_unverified'
              const isReconciling = run?.state === 'reconciling'
              const isStopping = run?.state === 'stopping'
              const isQueuedOrStarting = run?.state === 'queued' || run?.state === 'starting'
              const isStreaming = run?.state === 'running' || msg.state === 'streaming'
              const hasCreatedFile =
                run?.state === 'succeeded' &&
                dispatch?.mode === 'write' &&
                dispatch.createPath !== null &&
                run.outputVersionId !== null &&
                !msg.diffSummary

              const imageAttachments = msg.attachments.filter(
                (a): a is Extract<Attachment, { kind: 'image' }> => a.kind === 'image',
              )
              const fileAttachments = msg.attachments.filter(
                (a): a is Extract<Attachment, { kind: 'file' }> => a.kind === 'file',
              )
              const showTextBubble =
                msg.parts.length > 0 ||
                msg.attachments.length === 0 ||
                !isSelf

              const receipt = written?.messageId === msg.id ? written.suggestion : null
              const suggestion = msg.suggestion ?? receipt
              const plainCopyText = partsToPlainText(msg.parts, resolveName)

              return (
                <div
                  key={msg.id}
                  ref={(node) => {
                    if (node) msgRefs.current.set(msg.id, node)
                    else msgRefs.current.delete(msg.id)
                  }}
                  className={isHighlighted ? 'wx-quote-flash' : undefined}
                  style={{
                    marginTop: idx === 0 ? 0 : sameAuthorAsPrev ? 8 : 14,
                  }}
                >
                  {showTime && (
                    <div
                      className="text-center my-3 select-none"
                      style={{
                        fontSize: 11,
                        lineHeight: '15px',
                        color: 'var(--wx-timeline-time)',
                      }}
                    >
                      {formatTimelineTime(msg.createdAt)}
                    </div>
                  )}

                  <div
                    className={`group/msg flex items-start gap-[10px] ${
                      isSelf ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    {!isSelf && (
                      <div className="shrink-0 mt-[2px]">
                        <ContactAvatar
                          contactId={msg.authorContactId ?? msg.id}
                          displayName={msg.authorName}
                          avatarAssetId={peerInfo?.avatarAssetId ?? null}
                          size={36}
                          radius={6}
                          preferRemoteProtocol={preferRemoteProtocol}
                        />
                      </div>
                    )}

                    <div
                      className={`flex flex-col min-w-0 ${
                        isSelf ? 'items-end' : 'items-start'
                      }`}
                      style={{ maxWidth: 'var(--wx-bubble-max-width)' }}
                    >
                      {!isSelf && chatKind === 'project' && (
                        <div className="mb-1 flex items-center gap-1.5 px-0.5 text-[12px] leading-[16px]">
                          <span style={{ color: 'var(--wx-author-text)' }}>
                            {msg.authorName}
                          </span>
                          {(disambiguateGroup || disambiguateEngine) && (
                            <span className="text-[11px] text-[#A5A4A8]">
                              · {[disambiguateGroup, disambiguateEngine].filter(Boolean).join(' ')}
                            </span>
                          )}
                          {isArchivedSender && (
                            <span className="text-[10.5px] text-[#B0B0B4]">（已归档）</span>
                          )}
                        </div>
                      )}

                      {/* Phase 2 C4: Default-collapsed 1-line execution process ABOVE AI reply bubble */}
                      {!isSelf && msg.executionSummary && run && (
                        <ExecutionTracePill
                          client={client}
                          chatId={chatId}
                          runId={run.id}
                          generation={run.generation}
                          summary={msg.executionSummary}
                        />
                      )}

                      {/* Text bubble + inline stop / hover actions */}
                      {showTextBubble && (
                        <div
                          className={`flex items-end gap-2 ${
                            isSelf ? 'flex-row-reverse' : 'flex-row'
                          }`}
                        >
                          <div
                            onContextMenu={(e) => {
                              e.preventDefault()
                              setContextMenu({ x: e.clientX, y: e.clientY, message: msg })
                            }}
                            className="text-[14px] leading-[1.55] select-text"
                            style={{
                              borderRadius: 'var(--wx-bubble-radius)',
                              padding: 'var(--wx-bubble-padding)',
                              backgroundColor: isSelf
                                ? 'var(--wx-bubble-self-bg)'
                                : 'var(--wx-bubble-peer-bg)',
                              color: isSelf
                                ? 'var(--wx-bubble-self-text)'
                                : 'var(--wx-bubble-peer-text)',
                            }}
                          >
                            {msg.parts.length > 0 ? (
                              <div>
                                <SafeMessageParts
                                  parts={msg.parts}
                                  isSelf={isSelf}
                                  resolveName={resolveName}
                                />
                                {isStreaming && !isStopUnverified && !isStopping && (
                                  <span className="wx-stream-caret" aria-hidden="true" />
                                )}
                              </div>
                            ) : isQueuedOrStarting ? (
                              <div className="flex items-center gap-2 text-[13px] text-[#6E6E70]">
                                <span className="inline-flex items-center gap-1" aria-hidden="true">
                                  <span className="w-[5px] h-[5px] rounded-full bg-[#8C8C8C] wx-dot-1" />
                                  <span className="w-[5px] h-[5px] rounded-full bg-[#8C8C8C] wx-dot-2" />
                                  <span className="w-[5px] h-[5px] rounded-full bg-[#8C8C8C] wx-dot-3" />
                                </span>
                                <span>
                                  {run?.state === 'queued'
                                    ? dispatch?.mode === 'write'
                                      ? '排队等待目录锁…'
                                      : '排队等待中…'
                                    : `正在连接 ${msg.authorName}…`}
                                </span>
                              </div>
                            ) : msg.state === 'cancelled' ? (
                              <span className="text-[13px] text-[#888888]">已停止回复</span>
                            ) : msg.state === 'failed' ? (
                              <span className="text-[13px] text-[#888888]">未能生成回复</span>
                            ) : (
                              <span className="text-[13px] text-[#888888]">正在思考…</span>
                            )}

                            {isStopping && (
                              <div className="mt-1.5 text-[11.5px] text-[#8C8C8C]">
                                正在安全停止并核对任务状态…
                              </div>
                            )}

                            {msg.state === 'cancelled' && msg.parts.length > 0 && !run?.manuallyReviewed && (
                              <div className="mt-1.5 text-[11.5px] text-[#9E9E9E]">已停止生成</div>
                            )}

                            {hasCreatedFile && (
                              <div className="mt-2 pt-1.5 border-t border-black/[0.06] flex items-center gap-1.5 text-[12px] text-[#06994C]">
                                <CheckIcon size={13} className="shrink-0" />
                                <span>
                                  已在项目目录新建文件：
                                  <code className="font-mono">{dispatch.createPath}</code>
                                </span>
                              </div>
                            )}
                          </div>

                          {canStop && run && (
                            <button
                              type="button"
                              onClick={() => void onCancelRun(run.id, run.generation)}
                              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#E0E0E2] bg-white hover:bg-[#F5F5F6] text-[11.5px] text-[#555555] cursor-pointer"
                            >
                              <StopSquareIcon size={10} className="text-[#777777]" />
                              <span>{run.state === 'running' ? '停止生成' : '停止'}</span>
                            </button>
                          )}

                          {!canStop && !isStopUnverified && (
                            <div className="opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1 shrink-0 pb-0.5">
                              {msg.state === 'complete' && (
                                <button
                                  type="button"
                                  title="引用这条消息"
                                  aria-label="引用消息"
                                  onClick={() => onQuoteMessage(msg)}
                                  className="p-1.5 rounded-[5px] text-[#8C8C8C] hover:text-[#191919] hover:bg-black/[0.05] cursor-pointer"
                                >
                                  <ReplyQuoteIcon size={13} />
                                </button>
                              )}
                              {plainCopyText && (
                                <button
                                  type="button"
                                  title="复制内容"
                                  aria-label="复制消息"
                                  onClick={() => onCopyMessage(plainCopyText)}
                                  className="p-1.5 rounded-[5px] text-[#8C8C8C] hover:text-[#191919] hover:bg-black/[0.05] cursor-pointer"
                                >
                                  <CopyIcon size={13} />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Phase 2 C1/C3: Image bubbles (standalone rounded or below text) */}
                      {imageAttachments.length > 0 && (
                        <div
                          className={`${showTextBubble ? 'mt-[6px]' : ''} ${
                            imageAttachments.length > 1 ? 'grid grid-cols-2 gap-1' : ''
                          }`}
                        >
                          {imageAttachments.map((att, imgIdx) => (
                            <MessageImageTile
                              key={att.attachmentId}
                              client={client}
                              chatId={chatId}
                              attachment={att}
                              single={imageAttachments.length === 1}
                              preferRemoteProtocol={preferRemoteProtocol}
                              onClick={() => onOpenImageLightbox?.(msg, imgIdx)}
                            />
                          ))}
                        </div>
                      )}

                      {/* Phase 2 C3: WeChat native white file cards */}
                      {fileAttachments.length > 0 && (
                        <div
                          className={`mt-[6px] flex flex-col gap-1.5 w-full ${
                            isSelf ? 'items-end' : 'items-start'
                          }`}
                        >
                          {fileAttachments.map((att) => (
                            <MessageFileCard
                              key={att.attachmentId}
                              client={client}
                              chatId={chatId}
                              chatKind={chatKind}
                              isSelf={isSelf}
                              message={msg}
                              attachment={att}
                              onOpenPreview={() => onOpenTextPreview?.(att)}
                              onQuoteAttachment={
                                onQuoteAttachment ? () => onQuoteAttachment(msg, att) : undefined
                              }
                              onSaveToGroup={
                                onSaveAttachmentToGroup
                                  ? () => void onSaveAttachmentToGroup(att)
                                  : undefined
                              }
                              onCopyFilename={() => onCopyMessage(att.name)}
                              onShowToast={onShowToast}
                            />
                          ))}
                        </div>
                      )}

                      {/* Phase 2 C5: WeChat white code change DiffSummary card */}
                      {!isSelf && msg.diffSummary && (
                        <DiffSummaryCard
                          diff={msg.diffSummary}
                          authorName={msg.authorName}
                          onOpenViewer={onOpenDiffViewer}
                          onRequestRollback={onRequestRollback}
                        />
                      )}

                      {/* Phase 2 C6: Local-rule "建议记住" light card */}
                      {!isSelf && suggestion && (
                        <MemorySuggestionStrip
                          client={client}
                          authorName={msg.authorName}
                          key={suggestion.id}
                          suggestion={suggestion}
                          written={receipt?.id === suggestion.id}
                          onRemembered={() => setWritten({ messageId: msg.id, suggestion })}
                          onOpenContactCard={onOpenContactCard}
                          onMutated={onTimelineMutated}
                          onShowToast={onShowToast}
                        />
                      )}

                      {/* Below-bubble frozen QuoteSnapshot card */}
                      {msg.quote && (
                        <button
                          type="button"
                          onClick={() => onJumpToMessage(msg.quote!.sourceMessageId)}
                          className="mt-[4px] text-left cursor-pointer hover:brightness-[0.97] transition"
                          style={{
                            backgroundColor: 'var(--wx-bubble-quote-bg)',
                            color: 'var(--wx-bubble-quote-text)',
                            borderRadius: 'var(--wx-quote-radius)',
                            padding: 'var(--wx-quote-padding)',
                            fontSize: 12,
                            lineHeight: '17px',
                            maxWidth: '100%',
                          }}
                        >
                          <div className="wx-line-clamp-2 break-words">
                            <span>
                              {msg.quote.authorName}：
                              {partsToPlainText(msg.quote.parts, resolveName)}
                            </span>
                            {msg.quote.codeVersionId !== null && (
                              <span className="ml-1.5 text-[11px] text-[#8C8C8C]">
                                · 已锁定该版文件
                              </span>
                            )}
                            {msg.quotedAttachments.length > 0 && (
                              <span className="ml-1.5 text-[11px] text-[#8C8C8C]">
                                · 含 {msg.quotedAttachments.length} 份附件（附件未随引用发送）
                              </span>
                            )}
                          </div>
                        </button>
                      )}

                      {/* Phase 2 C7: Amber warning card for stop_unverified with manual verify action */}
                      {isStopUnverified && (
                        <div
                          role="alert"
                          className="mt-2 rounded-[8px] border px-3 py-2.5 text-[12px] leading-[1.55]"
                          style={{
                            backgroundColor: 'var(--wx-status-warn-bg)',
                            borderColor: 'var(--wx-status-warn-border)',
                          }}
                        >
                          <div
                            className="flex items-center justify-between gap-2 font-semibold"
                            style={{ color: 'var(--wx-status-warn-text)' }}
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <AlertTriangleIcon size={14} />
                              <span>停止待核实 · 可能已执行</span>
                            </span>
                            <span className="px-1.5 py-0.5 rounded-[4px] bg-white/80 text-[11px] font-medium">
                              核实中
                            </span>
                          </div>
                          <p className="mt-1 text-[#7A5915]">
                            尚未确认后台任务已彻底退出，为保护项目文件，已暂时锁定该目录写入。
                          </p>
                          {onOpenVerifyStop && (
                            <div className="mt-2 flex justify-end">
                              <button
                                type="button"
                                onClick={onOpenVerifyStop}
                                className="px-2.5 py-1 rounded-[5px] bg-white border border-[#FFD591] hover:bg-[#FFFDF7] text-[12px] font-medium text-[#8C5600] cursor-pointer"
                              >
                                核实并恢复写入
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Manually verified stop badge */}
                      {run?.manuallyReviewed && (
                        <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] bg-[#F2F2F3] text-[11.5px] text-[#7A7A7D]">
                          <CheckIcon size={12} className="text-[#07C160]" />
                          <span>已由人工核实并恢复目录写入</span>
                        </div>
                      )}

                      {isReconciling && (
                        <div
                          className="mt-2 rounded-[8px] border px-3 py-2 text-[12px]"
                          style={{
                            backgroundColor: 'var(--wx-status-warn-bg)',
                            borderColor: 'var(--wx-status-warn-border)',
                            color: 'var(--wx-status-warn-text)',
                          }}
                        >
                          {run?.error === ErrorCode.DELIVERY_UNKNOWN
                            ? formatErrorCode(ErrorCode.DELIVERY_UNKNOWN)
                            : run?.error === ErrorCode.BASE_CHANGED
                              ? '检测到外部修改，已暂停写入。请核对新建文件和项目中的其他变化。'
                              : '正在核对上次任务与文件结果，请稍候…'}
                        </div>
                      )}

                      {msg.state === 'failed' &&
                        (dispatch?.mode === 'write' && run?.error === ErrorCode.UNAUTHORIZED ? (
                          <p className="mt-1.5 text-[12px] text-[#888888]">
                            未获得写入授权，文件未改动。
                          </p>
                        ) : (
                          <div
                            className="mt-1.5 rounded-[8px] border px-3 py-2 text-[12px]"
                            style={{
                              backgroundColor: 'var(--wx-status-err-bg)',
                              borderColor: 'var(--wx-status-err-border)',
                              color: 'var(--wx-status-err-text)',
                            }}
                          >
                            {formatErrorCode(run?.error ?? ErrorCode.RUN_FAILED)}
                          </div>
                        ))}
                    </div>

                    {isSelf && (
                      <div className="shrink-0 mt-[2px]">
                        <UserAvatar size={36} radius={6} />
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          role="menu"
          className="wx-popover fixed z-50 w-[136px] rounded-[8px] py-1 text-[13px] text-[#191919]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            disabled={contextMenu.message.state !== 'complete'}
            onClick={() => {
              onQuoteMessage(contextMenu.message)
              setContextMenu(null)
            }}
            className="w-full text-left px-3.5 py-1.5 hover:bg-[#F2F2F3] disabled:opacity-40 disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
          >
            引用
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const text = partsToPlainText(contextMenu.message.parts, resolveName)
              if (text) onCopyMessage(text)
              setContextMenu(null)
            }}
            className="w-full text-left px-3.5 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
          >
            复制
          </button>
        </div>
      )}
    </div>
  )
}
