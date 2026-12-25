import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ErrorCode,
  type AnnouncementView,
  type DiffPage,
  type DiffSummary,
  type Drift,
  type Id,
  type Selected,
  type StoredSelection,
  type WorkspaceBlockInspection,
} from '@shared/contracts'
import {
  formatDriftReason,
  formatErrorCode,
  formatTimelineTime,
  utf8ByteLength,
} from '@renderer/lib/format'
import { asMockYxinClient, type YxinClient } from '@renderer/lib/yxin-client'
import { AttachmentVisual } from './AttachmentVisual'
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  DiffFileIcon,
  DownloadIcon,
  FolderIcon,
  MegaphoneIcon,
  ReplyQuoteIcon,
  ShieldAlertIcon,
} from './Icons'

/* ============================================================================
 * 1. Group Announcement Modal (C2)
 * ========================================================================== */
export function AnnouncementModal({
  client,
  chatId,
  startEditing = false,
  unreadRev,
  onClose,
  onUpdated,
  onShowToast,
}: {
  client: YxinClient
  chatId: Id
  startEditing?: boolean
  onClose: () => void
  unreadRev?: number | undefined
  onUpdated: (seenRev?: number) => Promise<void>
  onShowToast: (text: string) => void
}) {
  const [loading, setLoading] = useState(true)
  const [data, setData] = useState<AnnouncementView | null>(null)
  const [editing, setEditing] = useState(startEditing)
  const [draft, setDraft] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [saving, setSaving] = useState(false)
  const [conflictNotice, setConflictNotice] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const updated = useRef(onUpdated)
  useEffect(() => { updated.current = onUpdated }, [onUpdated])
  const notified = useRef(false)
  const published = useRef<number | null>(null)
  const request = useRef(0)
  const loadAnnouncement = useCallback(
    async (preserveDraft = false) => {
      setLoading(true)
      setError(null)
      const id = ++request.current
      const res = await client.announcement.read({ chatId })
      if (request.current !== id) return
      setLoading(false)
      if (!res.ok) {
        setError(formatErrorCode(res.error.code, res.error.message))
        return
      }
      setData(res.data)
      if (!preserveDraft) {
        setDraft(res.data.content)
        if (!res.data.content.trim()) {
          setEditing(true)
        }
      }
      setConflictNotice(false)
    },
    [chatId, client],
  )

  useEffect(() => {
    notified.current = false
    published.current = null
    // StrictMode replays mount effects. Skip a load cancelled before dispatch.
    let active = true
    void Promise.resolve().then(() => { if (active) void loadAnnouncement() })
    return () => { active = false; request.current++ }
  }, [loadAnnouncement])

  useEffect(() => {
    if (!data || loading || data.chatId !== chatId || !data.content.trim()) return
    if (published.current === data.rev) {
      // Updating doesn't count as reading. Only acknowledge the saved
      // version after it is displayed and read back in this same window.
      published.current = null
      const id = request.current
      void client.announcement.read({ chatId }).then(result => {
        if (id !== request.current) return
        const same = result.ok && result.data.rev === data.rev && result.data.content === data.content
        return updated.current(same ? data.rev : undefined)
      })
      return
    }
    if (notified.current || data.rev !== unreadRev) return
    // Only acknowledge the revision just rendered, at most once per opening.
    notified.current = true
    void updated.current(data.rev)
  }, [chatId, client, data, loading, unreadRev])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const bytesUsed = utf8ByteLength(draft)
  const overLimit = bytesUsed > 4096

  const handlePublish = async (nextContent: string) => {
    if (!data || saving) return
    setSaving(true)
    setError(null)
    setConflictNotice(false)
    const res = await client.announcement.update({
      chatId,
      expectedChatRev: data.chatRev,
      expectedRev: data.rev,
      content: nextContent,
    })
    setSaving(false)
    if (!res.ok) {
      if (res.error.code === ErrorCode.REV_CONFLICT) {
        // Strictly preserve user draft on REV_CONFLICT (C2)
        setConflictNotice(true)
        return
      }
      setError(formatErrorCode(res.error.code, res.error.message))
      return
    }
    setData(res.data)
    setDraft(res.data.content)
    setConfirmClear(false)
    setEditing(false)
    notified.current = true
    if (nextContent.trim()) published.current = res.data.rev
    else await updated.current()
    onShowToast(nextContent.trim() ? '群公告已发布并同步' : '已清空群公告')
    if (!nextContent.trim()) {
      onClose()
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="群公告"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[460px] max-w-full rounded-[12px] overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3.5 border-b border-[#EFEFEF] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <MegaphoneIcon size={16} style={{ color: 'var(--wx-banner-announce-icon)' }} className="shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#111111] leading-5">群公告</h2>
              {data?.updatedAt ? (
                <p className="text-[11.5px] text-[#9E9E9E]">
                  更新于 {formatTimelineTime(data.updatedAt)}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!editing && !loading && data && (
              <button
                type="button"
                onClick={() => {
                  setDraft(data.content)
                  setEditing(true)
                }}
                className="px-2.5 py-1 rounded-[5px] text-[12.5px] text-[#07C160] hover:bg-[#EDF9F2] font-medium cursor-pointer"
              >
                编辑
              </button>
            )}
            <button
              type="button"
              aria-label="关闭群公告"
              onClick={onClose}
              className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        <div className="px-5 py-4">
          {conflictNotice && (
            <div
              role="alert"
              className="mb-3 rounded-[8px] px-3 py-2 bg-[#FFF7E6] border border-[#FFD591] text-[12px] text-[#B26A00] flex items-center justify-between gap-2"
            >
              <span>群公告刚被更新，请先加载最新内容（当前草稿已保留）。</span>
              <button
                type="button"
                onClick={() => void loadAnnouncement(true)}
                className="px-2 py-0.5 rounded-[4px] bg-white border border-[#FFD591] text-[#8C5600] font-medium shrink-0 cursor-pointer"
              >
                刷新版本
              </button>
            </div>
          )}

          {error && (
            <div className="mb-3 rounded-[8px] px-3 py-2 bg-[#FFF1F0] border border-[#FFCCC7] text-[12px] text-[#D93025]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="h-[140px] flex items-center justify-center text-[12.5px] text-[#9E9E9E]">
              正在读取群公告…
            </div>
          ) : editing ? (
            <div>
              <textarea
                aria-label="群公告内容"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setError(null)
                }}
                placeholder="写下本项目的长期约定，例如技术栈、命名规范、不要改动的目录等…"
                className="w-full min-h-[160px] rounded-[8px] border border-[#E5E5E5] bg-white p-3 text-[13.5px] leading-[1.6] text-[#191919] resize-y focus:outline-none focus:border-[#07C160]"
              />
              <div className="mt-1.5 flex items-center justify-between text-[11.5px]">
                <span className={overLimit ? 'text-[#D93025]' : bytesUsed > 3400 ? 'text-[#B26A00]' : 'text-[#9E9E9E]'}>
                  {overLimit
                    ? `已超出上限（${bytesUsed} / 4096 字节），请适当精简`
                    : `已用 ${bytesUsed} / 4096 字节`}
                </span>
              </div>

              {confirmClear && (
                <div className="mt-3 rounded-[8px] bg-[#FFF7E6] border border-[#FFD591] px-3 py-2 flex items-center justify-between gap-2 text-[12px] text-[#8C5600]">
                  <span>确定要清空群公告吗？清空后新对话不再附带旧公告。</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="px-2 py-0.5 rounded-[4px] bg-white border border-[#E5E5E5] text-[#555555] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handlePublish('')}
                      className="px-2 py-0.5 rounded-[4px] bg-[#FA5151] text-white font-medium cursor-pointer"
                    >
                      确认清空
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="wx-scroll max-h-[300px] text-[14px] leading-[1.65] text-[#191919] whitespace-pre-wrap break-words">
              {data?.content.trim() ? data.content : '暂未设置群公告'}
            </div>
          )}
        </div>

        {/* Gentle non-authorization notice (ui-spec & C2) */}
        <div className="mx-5 mb-4 rounded-[8px] bg-[#F7F7F8] px-3 py-2 text-[12px] text-[#7A7A7D] leading-[1.55]">
          群公告会自动同步给群内 AI 作为项目背景，但不会自动授权修改文件。
        </div>

        {editing && (
          <div className="px-5 py-3 border-t border-[#EFEFEF] flex items-center justify-between gap-2">
            <div>
              {data && data.content.trim().length > 0 && !confirmClear && (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="text-[12.5px] text-[#8C8C8C] hover:text-[#D93025] cursor-pointer"
                >
                  清空公告
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (data?.content.trim()) {
                    setDraft(data.content)
                    setEditing(false)
                    setConfirmClear(false)
                  } else {
                    onClose()
                  }
                }}
                className="px-3.5 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[12.5px] text-[#333333] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving || overLimit || !draft.trim()}
                onClick={() => void handlePublish(draft)}
                className="px-3.5 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12.5px] font-medium cursor-pointer disabled:opacity-45"
              >
                {saving ? '发布中…' : '发布并同步'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/* ============================================================================
 * 2. Image Lightbox Modal (C1 & C3)
 * ========================================================================== */
export type LightboxImageItem = {
  selection: Selected
  saveSelection?: StoredSelection
  name: string
  width?: number
  height?: number
}

export function ImageLightboxModal({
  client,
  chatId,
  items,
  initialIndex = 0,
  preferRemoteProtocol,
  onClose,
  onQuoteItem,
  onShowToast,
}: {
  client: YxinClient
  chatId: Id
  items: readonly LightboxImageItem[]
  initialIndex?: number
  preferRemoteProtocol: boolean
  onClose: () => void
  onQuoteItem?: (item: LightboxImageItem) => void
  onShowToast: (text: string) => void
}) {
  const [index, setIndex] = useState(initialIndex)
  const [zoom, setZoom] = useState<number>(1)
  const [previewId, setPreviewId] = useState<Id | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const current = items[index] ?? items[0]
  const mockClient = asMockYxinClient(client)

  useEffect(() => {
    if (!current) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setPreviewId(null)
    void client.asset
      .preview({ chatId, ...current.selection, variant: 'full' })
      .then((res) => {
        if (cancelled) return
        setLoading(false)
        if (res.ok && res.data.kind === 'image') {
          setPreviewId(res.data.previewId)
        } else if (!res.ok) {
          setError(formatErrorCode(res.error.code, res.error.message))
        } else {
          setError('图片不可用')
        }
      })
    return () => {
      cancelled = true
    }
  }, [chatId, client, current])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && items.length > 1) {
        setIndex((i) => (i - 1 + items.length) % items.length)
        setZoom(1)
      }
      if (e.key === 'ArrowRight' && items.length > 1) {
        setIndex((i) => (i + 1) % items.length)
        setZoom(1)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [items.length, onClose])

  if (!current) return null

  const handleSaveAs = async () => {
    if (!current.saveSelection) return
    const res = await client.asset.saveAs({ chatId, ...current.saveSelection })
    if (res.ok) {
      if (res.data.saved) onShowToast('图片已另存到本地')
    } else {
      onShowToast(formatErrorCode(res.error.code, res.error.message))
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`图片预览：${current.name}`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6"
      style={{ backgroundColor: 'var(--wx-lightbox-backdrop)' }}
      onClick={onClose}
    >
      {/* Top right close */}
      <button
        type="button"
        aria-label="关闭大图预览"
        onClick={onClose}
        className="absolute top-4 right-5 w-[34px] h-[34px] rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
      >
        <CloseIcon size={16} />
      </button>

      {/* Prev / Next arrows for multi-image */}
      {items.length > 1 && (
        <>
          <button
            type="button"
            aria-label="上一张图片"
            onClick={(e) => {
              e.stopPropagation()
              setIndex((i) => (i - 1 + items.length) % items.length)
              setZoom(1)
            }}
            className="absolute left-5 top-1/2 -translate-y-1/2 w-[38px] h-[38px] rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronLeftIcon size={18} />
          </button>
          <button
            type="button"
            aria-label="下一张图片"
            onClick={(e) => {
              e.stopPropagation()
              setIndex((i) => (i + 1) % items.length)
              setZoom(1)
            }}
            className="absolute right-5 top-1/2 -translate-y-1/2 w-[38px] h-[38px] rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronRightIcon size={18} />
          </button>
        </>
      )}

      {/* Image stage */}
      <div
        onClick={(e) => e.stopPropagation()}
        onWheel={(e) => {
          setZoom((z) => Math.max(0.5, Math.min(3, Number((z + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)))))
        }}
        className="max-w-[86vw] max-h-[76vh] flex items-center justify-center overflow-auto rounded-[10px]"
      >
        {loading ? (
          <div className="w-[320px] h-[200px] rounded-[10px] bg-white/10 text-white/80 text-[13px] flex items-center justify-center">
            正在加载原图…
          </div>
        ) : error ? (
          <div className="w-[320px] h-[200px] rounded-[10px] bg-white/10 text-white text-[13px] flex items-center justify-center px-4 text-center">
            {error}
          </div>
        ) : (
          <AttachmentVisual
            previewId={previewId}
            variant="full"
            alt={current.name}
            preferRemoteProtocol={preferRemoteProtocol}
            mockArtKind={mockClient?.getMockImageArtKind(previewId) ?? 'ui-mockup'}
            className="rounded-[8px] shadow-2xl transition-transform"
            style={{
              maxWidth: zoom === 1 ? '82vw' : undefined,
              maxHeight: zoom === 1 ? '72vh' : undefined,
              width: !preferRemoteProtocol ? Math.round(560 * zoom) : undefined,
              transform: preferRemoteProtocol ? `scale(${zoom})` : undefined,
            }}
          />
        )}
      </div>

      {/* Bottom minimal floating action capsule */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="mt-5 h-[36px] px-4 rounded-full flex items-center gap-4 text-[12.5px] text-white/90"
        style={{ backgroundColor: 'rgba(28, 28, 30, 0.78)' }}
      >
        <span className="max-w-[180px] truncate text-white/70">{current.name}</span>
        {items.length > 1 && (
          <span className="text-[11.5px] text-white/60">
            {index + 1} / {items.length}
          </span>
        )}
        <button
          type="button"
          onClick={() => setZoom((z) => (z === 1 ? 1.5 : 1))}
          className="hover:text-white cursor-pointer"
        >
          {zoom === 1 ? '放大查看' : '适应窗口'}
        </button>
        {current.saveSelection && (
          <button
            type="button"
            onClick={() => void handleSaveAs()}
            className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
          >
            <DownloadIcon size={13} />
            <span>另存为…</span>
          </button>
        )}
        {onQuoteItem && (
          <button
            type="button"
            onClick={() => {
              onQuoteItem(current)
              onClose()
            }}
            className="inline-flex items-center gap-1 text-[#7EF0A9] hover:text-white cursor-pointer"
          >
            <ReplyQuoteIcon size={13} />
            <span>引用给成员</span>
          </button>
        )}
      </div>
    </div>
  )
}

/* ============================================================================
 * 3. Read-Only Text File Preview Modal (C3)
 * ========================================================================== */
export function TextPreviewModal({
  client,
  chatId,
  name,
  selection,
  saveSelection,
  onClose,
  onShowToast,
}: {
  client: YxinClient
  chatId: Id
  name: string
  selection: Selected
  saveSelection?: StoredSelection
  onClose: () => void
  onShowToast: (text: string) => void
}) {
  const [loading, setLoading] = useState(true)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void client.asset
      .preview({ chatId, ...selection, variant: 'text' })
      .then((res) => {
        if (cancelled) return
        setLoading(false)
        if (res.ok && res.data.kind === 'text') {
          setText(res.data.text)
        } else if (!res.ok) {
          setError(formatErrorCode(res.error.code, res.error.message))
        } else {
          setError('暂不支持预览此文件')
        }
      })
    return () => {
      cancelled = true
    }
  }, [chatId, client, selection])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`文件预览：${name}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[600px] max-w-full max-h-[78vh] rounded-[12px] overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3.5 border-b border-[#EFEFEF] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[14.5px] font-semibold text-[#111111] truncate">{name}</h2>
            <p className="text-[11.5px] text-[#9E9E9E]">只读纯文本预览</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {text && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(text)
                    onShowToast('已复制文件内容')
                  } catch {
                    onShowToast('复制失败')
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[5px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[12px] text-[#333333] cursor-pointer"
              >
                <CopyIcon size={12} />
                <span>复制</span>
              </button>
            )}
            {saveSelection && (
              <button
                type="button"
                onClick={async () => {
                  const res = await client.asset.saveAs({ chatId, ...saveSelection })
                  if (res.ok && res.data.saved) onShowToast('文件已另存到本地')
                  else if (!res.ok) onShowToast(formatErrorCode(res.error.code, res.error.message))
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[5px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[12px] text-[#333333] cursor-pointer"
              >
                <DownloadIcon size={12} />
                <span>另存为…</span>
              </button>
            )}
            <button
              type="button"
              aria-label="关闭预览"
              onClick={onClose}
              className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        <div className="wx-scroll flex-1 bg-white p-4">
          {loading ? (
            <div className="py-12 text-center text-[12.5px] text-[#9E9E9E]">正在读取文件内容…</div>
          ) : error ? (
            <div className="py-12 text-center text-[12.5px] text-[#D93025]">{error}</div>
          ) : (
            <pre className="m-0 font-mono text-[12.5px] leading-[1.65] text-[#191919] whitespace-pre-wrap break-words select-text">
              {text}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 4. Light WeChat-Style Read-Only Diff Viewer Modal (C5 & Red Line 11)
 * ========================================================================== */
export function DiffViewerModal({
  client,
  chatId,
  diff,
  onClose,
  onRequestRollback,
  onShowToast,
}: {
  client: YxinClient
  chatId: Id
  diff: DiffSummary
  onClose: () => void
  onRequestRollback: (diff: DiffSummary) => void
  onShowToast: (text: string) => void
}) {
  const [activeIndex, setActiveIndex] = useState<number>(diff.files[0]?.index ?? 0)
  const [pagesByIndex, setPagesByIndex] = useState<Map<number, DiffPage>>(() => new Map())
  const [loadingIndex, setLoadingIndex] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const activeFile = diff.files.find((f) => f.index === activeIndex) ?? diff.files[0]

  const { runId, generation, id: diffId, rev, bindingRev } = diff
  const loadFileDiff = useCallback(
    async (fileIndex: number, offset: number) => {
      if (!activeFile || activeFile.restricted || activeFile.index !== fileIndex) return
      setLoadingIndex(fileIndex)
      setError(null)
      const res = await client.diff.getDetail({
        chatId,
        runId, generation, diffId,
        expectedRev: rev,
        expectedBindingRev: bindingRev,
        index: fileIndex,
        offset,
      })
      setLoadingIndex((cur) => (cur === fileIndex ? null : cur))
      if (!res.ok) {
        setError(formatErrorCode(res.error.code, res.error.message))
        return
      }
      setPagesByIndex((prev) => {
        const next = new Map(prev)
        const existing = next.get(fileIndex)
        if (offset > 0 && existing) {
          next.set(fileIndex, {
            ...res.data,
            hunks: [...existing.hunks, ...res.data.hunks],
          })
        } else {
          next.set(fileIndex, res.data)
        }
        return next
      })
    },
    [chatId, client, runId, generation, diffId, rev, bindingRev, activeFile?.index, activeFile?.restricted],
  )

  useEffect(() => {
    if (!pagesByIndex.has(activeIndex)) {
      void loadFileDiff(activeIndex, 0)
    }
  }, [activeIndex, loadFileDiff, pagesByIndex])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const activePage = pagesByIndex.get(activeIndex)
  const showSidebar = diff.files.length > 1

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="改动详情"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover flex flex-col rounded-[12px] overflow-hidden bg-white"
        style={{ width: 'min(860px, 88vw)', height: 'min(620px, 82vh)' }}
      >
        {/* Light top bar */}
        <div className="shrink-0 h-[48px] px-5 border-b border-[#EFEFEF] flex items-center justify-between gap-3 bg-white">
          <div className="flex items-center gap-2 min-w-0">
            <DiffFileIcon size={16} className="text-[#07C160] shrink-0" />
            <h2 className="text-[15px] font-semibold text-[#111111]">改动详情</h2>
            <span className="text-[12.5px] text-[#7A7A7D] truncate">
              共 {diff.fileCount} 个文件（
              <span style={{ color: 'var(--wx-diff-add-ink)' }}>+{diff.added}</span>
              {' / '}
              <span style={{ color: 'var(--wx-diff-del-ink)' }}>-{diff.deleted}</span> 行）
            </span>
            {diff.state === 'rolled_back' && (
              <span className="px-2 py-0.5 rounded-[4px] bg-[#F2F2F3] text-[#8C8C8C] text-[11px]">
                已撤回
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label="关闭改动详情"
            onClick={onClose}
            className="p-1.5 rounded-[5px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Body: optional file list + light read-only unified diff */}
        <div className="flex-1 min-h-0 flex">
          {showSidebar && (
            <aside
              aria-label="本轮变动文件"
              className="wx-scroll shrink-0 w-[196px] border-r border-[#EFEFEF] bg-[#F7F7F8] py-2"
            >
              {diff.files.map((file) => {
                const selected = file.index === activeIndex
                return (
                  <button
                    key={file.index}
                    type="button"
                    onClick={() => setActiveIndex(file.index)}
                    className="w-full px-3 py-2 text-left transition-colors cursor-pointer flex flex-col gap-0.5"
                    style={{
                      backgroundColor: selected ? '#FFFFFF' : 'transparent',
                      borderLeft: selected ? '2px solid #07C160' : '2px solid transparent',
                    }}
                  >
                    {file.restricted ? (
                      <span className="text-[12px] text-[#8C8C8C]">受限文件 #{file.index + 1}</span>
                    ) : (
                      <>
                        <span className="font-mono text-[12px] text-[#191919] truncate">
                          {file.path}
                        </span>
                        <span className="text-[11px] flex items-center gap-1.5 text-[#8C8C8C]">
                          <span>{file.op === 'create' ? '新建' : '修改'}</span>
                          <span style={{ color: 'var(--wx-diff-add-ink)' }}>+{file.added}</span>
                          {file.deleted > 0 && (
                            <span style={{ color: 'var(--wx-diff-del-ink)' }}>-{file.deleted}</span>
                          )}
                        </span>
                      </>
                    )}
                  </button>
                )
              })}
            </aside>
          )}

          <div className="flex-1 min-w-0 flex flex-col bg-white">
            {/* File header bar */}
            {activeFile && !activeFile.restricted && (
              <div className="shrink-0 h-[34px] px-4 border-b border-[#EFEFEF] bg-[#FAFAFB] flex items-center justify-between gap-2 text-[12px]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-[#333333] truncate">{activeFile.path}</span>
                  <span className="px-1.5 py-0.5 rounded-[4px] bg-[#EFEFF1] text-[#6E6E70] text-[10.5px] shrink-0">
                    {activeFile.op === 'create' ? '新建' : '修改'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(activeFile.path)
                      onShowToast('已复制文件路径')
                    } catch {
                      onShowToast('复制失败')
                    }
                  }}
                  className="shrink-0 text-[11.5px] text-[#6E6E70] hover:text-[#191919] cursor-pointer"
                >
                  复制路径
                </button>
              </div>
            )}

            {/* Read-only diff lines */}
            <div className="wx-scroll flex-1 bg-white">
              {activeFile?.restricted ? (
                <div className="py-16 text-center text-[13px] text-[#8C8C8C]">
                  该文件内容受限，暂不展示行级对比。
                </div>
              ) : loadingIndex === activeIndex && !activePage ? (
                <div className="py-16 text-center text-[12.5px] text-[#9E9E9E]">
                  正在加载改动详情…
                </div>
              ) : error ? (
                <div className="py-16 text-center text-[12.5px] text-[#D93025]">{error}</div>
              ) : activePage ? (
                <div className="font-mono text-[12.5px] leading-[1.65] select-text">
                  {activePage.hunks.map((hunk, hunkIdx) => (
                    <div key={hunkIdx}>
                      <div
                        className="px-4 py-1 text-[11.5px] text-[#7A7A7D] font-sans border-y border-[#EFEFEF]"
                        style={{ backgroundColor: 'var(--wx-diff-hunk-bg)' }}
                      >
                        {hunk.oldStart === 0
                          ? `新建文件（共从第 ${hunk.newStart} 行起）`
                          : `第 ${hunk.newStart} 行附近`}
                      </div>
                      {hunk.lines.map((line, lineIdx) => {
                        const rowBg =
                          line.kind === 'add'
                            ? 'var(--wx-diff-add-bg)'
                            : line.kind === 'remove'
                              ? 'var(--wx-diff-del-bg)'
                              : line.kind === 'omitted'
                                ? '#FAFAFB'
                                : '#FFFFFF'
                        const signColor =
                          line.kind === 'add'
                            ? 'var(--wx-diff-add-ink)'
                            : line.kind === 'remove'
                              ? 'var(--wx-diff-del-ink)'
                              : 'var(--wx-diff-lineno)'
                        const sign =
                          line.kind === 'add'
                            ? '+'
                            : line.kind === 'remove'
                              ? '-'
                              : line.kind === 'omitted'
                                ? '…'
                                : ' '

                        return (
                          <div
                            key={lineIdx}
                            className="flex items-stretch px-2"
                            style={{ backgroundColor: rowBg }}
                          >
                            <span
                              className="w-[36px] shrink-0 text-right pr-2 select-none text-[11px]"
                              style={{ color: 'var(--wx-diff-lineno)' }}
                            >
                              {line.oldLine ?? ''}
                            </span>
                            <span
                              className="w-[36px] shrink-0 text-right pr-2 select-none text-[11px]"
                              style={{ color: 'var(--wx-diff-lineno)' }}
                            >
                              {line.newLine ?? ''}
                            </span>
                            <span
                              className="w-[16px] shrink-0 text-center select-none font-semibold"
                              style={{ color: signColor }}
                            >
                              {sign}
                            </span>
                            <span className="flex-1 min-w-0 whitespace-pre-wrap break-all text-[#191919] pr-3">
                              {line.text}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  ))}
                  {activePage.truncated && activePage.next !== null && (
                    <div className="py-4 text-center border-t border-[#EFEFEF]">
                      <button
                        type="button"
                        disabled={loadingIndex === activeIndex}
                        onClick={() => void loadFileDiff(activeIndex, activePage.next!)}
                        className="px-3.5 py-1.5 rounded-[6px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[12px] font-sans text-[#333333] cursor-pointer"
                      >
                        {loadingIndex === activeIndex ? '加载中…' : '加载更多改动'}
                      </button>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Light footer */}
        <div className="shrink-0 h-[48px] px-5 border-t border-[#EFEFEF] flex items-center justify-between bg-white">
          <span className="text-[12px] text-[#8C8C8C]">仅展示本次回复改动（只读）</span>
          <div className="flex items-center gap-2.5">
            {diff.canRollback && diff.state === 'applied' && (
              <button
                type="button"
                onClick={() => onRequestRollback(diff)}
                className="px-3.5 py-1.5 rounded-[6px] border border-[#E5E5E7] bg-white hover:bg-[#FFF1F0] hover:border-[#FFCCC7] hover:text-[#D93025] text-[12.5px] text-[#555555] cursor-pointer"
              >
                撤回本次改动
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[12.5px] text-[#191919] cursor-pointer"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 5. Safe Rollback Confirmation & Drift Protection Modals (C5)
 * ========================================================================== */
export function RollbackConfirmModal({
  authorName,
  diff,
  affectedFiles,
  busy,
  onClose,
  onConfirm,
}: {
  authorName: string
  diff: DiffSummary
  affectedFiles: { index: number; action: 'restore' | 'remove_created' }[]
  busy: boolean
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="确认撤回本次改动"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
    >
      <div className="wx-popover w-[400px] max-w-full rounded-[12px] p-5 bg-white">
        <h2 className="text-[15px] font-semibold text-[#111111]">确认撤回本次改动？</h2>
        <p className="mt-2 text-[12.5px] text-[#6E6E70] leading-[1.55]">
          仅撤回「{authorName}」在本次回复中产生的改动，不影响项目里的其他文件，也不会删除聊天记录。
        </p>

        <div className="mt-3.5 rounded-[8px] bg-[#F7F7F8] p-3 space-y-1.5 text-[12.5px]">
          {affectedFiles.map((item) => {
            const file = diff.files.find((f) => f.index === item.index)
            const pathLabel = file && !file.restricted ? file.path : `文件 #${item.index + 1}`
            return (
              <div key={item.index} className="flex items-center justify-between gap-2">
                <span className="text-[#555555] shrink-0">
                  {item.action === 'remove_created' ? '移出新建文件：' : '恢复原内容：'}
                </span>
                <span className="font-mono text-[#191919] truncate">{pathLabel}</span>
              </div>
            )
          })}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            className="px-4 py-1.5 rounded-[6px] bg-[#D93025] hover:bg-[#B9251C] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
          >
            {busy ? '撤回中…' : '确认撤回'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function RollbackDriftModal({
  diff,
  driftedFiles,
  workspaceId,
  displayPath,
  onRevealDirectory,
  onClose,
}: {
  diff: DiffSummary
  driftedFiles: readonly Drift[]
  workspaceId: Id | null
  displayPath: string | null
  onRevealDirectory: (workspaceId: Id, displayPath: string) => Promise<void>
  onClose: () => void
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="无法自动撤回"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[420px] max-w-full rounded-[12px] p-5 bg-white"
      >
        <div className="flex items-start gap-2.5">
          <span className="w-[32px] h-[32px] rounded-[8px] bg-[#FFF7E6] text-[#B26A00] flex items-center justify-center shrink-0">
            <AlertTriangleIcon size={17} />
          </span>
          <div>
            <h2 className="text-[15px] font-semibold text-[#111111]">
              无法自动撤回：文件在之后被修改过
            </h2>
            <p className="mt-1 text-[12.5px] text-[#555555] leading-[1.6]">
              检测到以下文件在本次回复之后又有新改动（可能由您手动编辑或后续轮次修改）。为保护您的最新工作，已拒绝覆盖：
            </p>
          </div>
        </div>

        <div className="mt-3.5 rounded-[8px] bg-[#FFF7E6] border border-[#FFD591] px-3 py-2.5 space-y-1.5 text-[12px]">
          {driftedFiles.map((d, i) => {
            const file = d.index !== null ? diff.files.find((f) => f.index === d.index) : undefined
            const label = file && !file.restricted ? file.path : '项目目录中的相关文件'
            return (
              <div key={i} className="flex items-center justify-between gap-2 text-[#8C5600]">
                <span className="font-mono truncate">{label}</span>
                <span className="shrink-0 font-medium">{formatDriftReason(d.reason)}</span>
              </div>
            )
          })}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          {workspaceId && displayPath && (
            <button
              type="button"
              onClick={() => void onRevealDirectory(workspaceId, displayPath)}
              className="px-3.5 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[12.5px] text-[#333333] cursor-pointer"
            >
              在访达中打开目录
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12.5px] font-medium cursor-pointer"
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 6. Manual Verification & Unlock Write-Lock Modal (C7 & Red Line 12)
 * ========================================================================== */
export function VerifyStopModal({
  client,
  chatId,
  workspaceId,
  displayPath,
  bindingRev,
  onClose,
  onRevealDirectory,
  onUnlocked,
  onShowToast,
}: {
  client: YxinClient
  chatId: Id
  workspaceId: Id
  displayPath: string
  bindingRev: number
  onClose: () => void
  onRevealDirectory: (workspaceId: Id, displayPath: string) => Promise<void>
  onUnlocked: () => Promise<void>
  onShowToast: (text: string) => void
}) {
  const [inspection, setInspection] = useState<WorkspaceBlockInspection | null>(null)
  const [checking, setChecking] = useState(true)
  const [confirmed, setConfirmed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const runRecheck = useCallback(
    async (target: { runId: Id; generation: number }) => {
      setChecking(true)
      setConfirmed(false)
      setError(null)
      const res = await client.workspace.inspectBlock({
        chatId,
        workspaceId,
        expectedBindingRev: bindingRev,
        mode: 'recheck',
        runId: target.runId,
        generation: target.generation,
      })
      setChecking(false)
      if (!res.ok) {
        setError(formatErrorCode(res.error.code, res.error.message))
        return
      }
      setInspection(res.data)
    },
    [bindingRev, chatId, client, workspaceId],
  )

  useEffect(() => {
    let cancelled = false
    setChecking(true)
    setConfirmed(false)
    setError(null)

    void client.workspace
      .inspectBlock({
        chatId,
        workspaceId,
        expectedBindingRev: bindingRev,
        mode: 'inspect',
      })
      .then((res) => {
        if (cancelled) return
        if (!res.ok) {
          setChecking(false)
          setError(formatErrorCode(res.error.code, res.error.message))
          return
        }
        setInspection(res.data)
        if (res.data.blocked && res.data.target) {
          void runRecheck(res.data.target)
        } else {
          setChecking(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [bindingRev, chatId, client, runRecheck, workspaceId])

  const handleConfirmUnlock = async () => {
    if (!inspection || !inspection.canConfirm || !confirmed || submitting) return
    setSubmitting(true)
    setError(null)
    const res = await client.run.verifyStop({
      chatId,
      runId: inspection.target.runId,
      generation: inspection.target.generation,
      workspaceId,
      expectedBindingRev: bindingRev,
      reviewId: inspection.reviewId,
    })
    setSubmitting(false)
    if (!res.ok) {
      setError(formatErrorCode(res.error.code, res.error.message))
      if (inspection.target) {
        void runRecheck(inspection.target)
      }
      return
    }
    await onUnlocked()
    onShowToast(
      res.data.lockState === 'blocked'
        ? '已完成本条核实，该目录仍有其他待核实任务'
        : '已恢复项目目录写入权限',
    )
    onClose()
  }

  const canCheckBox = Boolean(!checking && inspection?.canConfirm)

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="核实目录状态并恢复写入"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
    >
      <div className="wx-popover w-[440px] max-w-full rounded-[12px] p-5 bg-white">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-[34px] h-[34px] rounded-[8px] bg-[#FFF7E6] text-[#B26A00] flex items-center justify-center shrink-0">
              <ShieldAlertIcon size={18} />
            </span>
            <h2 className="text-[15px] font-semibold text-[#111111]">
              核实目录状态并恢复写入
            </h2>
          </div>
          <button
            type="button"
            aria-label="暂不解锁"
            onClick={onClose}
            className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <p className="mt-2.5 text-[12.5px] text-[#555555] leading-[1.6]">
          上次中途停止任务时，未能确认后台操作已完全结束。为保护项目文件，已暂时锁定该目录的新任务与写入操作。
        </p>

        {/* Inspection summary card */}
        <div className="mt-3.5 rounded-[8px] bg-[#F7F7F8] p-3.5 space-y-2 text-[12.5px]">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[#7A7A7D] shrink-0">项目目录</span>
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono text-[#191919] truncate">{displayPath}</span>
              <button
                type="button"
                onClick={() => void onRevealDirectory(workspaceId, displayPath)}
                className="shrink-0 inline-flex items-center gap-0.5 text-[12px] text-[#07C160] hover:underline cursor-pointer"
              >
                <FolderIcon size={12} />
                <span>在访达中打开</span>
              </button>
            </div>
          </div>

          {inspection?.contactName && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[#7A7A7D] shrink-0">中断成员</span>
              <span className="text-[#191919] font-medium">
                {inspection.contactName}
                {inspection.providerLabel ? `（${inspection.providerLabel}）` : ''}
              </span>
            </div>
          )}

          {inspection?.interruptedAt && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[#7A7A7D] shrink-0">中断时间</span>
              <span className="text-[#191919]">{formatTimelineTime(inspection.interruptedAt)}</span>
            </div>
          )}

          {inspection?.actionSummary && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[#7A7A7D] shrink-0">当时操作</span>
              <span className="text-[#191919] truncate">{inspection.actionSummary}</span>
            </div>
          )}

          <div className="pt-1.5 border-t border-[#EAEAEA] flex items-center justify-between gap-2">
            <span className="text-[#7A7A7D] shrink-0">后台复检</span>
            <div className="flex items-center gap-2">
              {checking ? (
                <span className="text-[#8C8C8C]">正在复检后台任务…</span>
              ) : inspection?.reason === 'clear' ? (
                <span className="px-2 py-0.5 rounded-full bg-[#EDF9F2] text-[#06994C] text-[11.5px] font-medium">
                  目录已恢复就绪
                </span>
              ) : inspection?.reason === 'unavailable' ? (
                <span className="px-2 py-0.5 rounded-full bg-[#FFF7E6] text-[#B26A00] text-[11.5px]">
                  由其他群聊任务暂停
                </span>
              ) : inspection?.processState === 'alive' || inspection?.reason === 'alive' ? (
                <span className="px-2 py-0.5 rounded-full bg-[#FFF1F0] text-[#D93025] text-[11.5px] font-medium">
                  检测到后台任务仍可能运行中
                </span>
              ) : inspection?.reason === 'drift' ? (
                <span className="px-2 py-0.5 rounded-full bg-[#FFF7E6] text-[#B26A00] text-[11.5px] font-medium">
                  检测到目录文件已有变化
                </span>
              ) : inspection?.reason === 'evidence_missing' ? (
                <span className="px-2 py-0.5 rounded-full bg-[#FFF7E6] text-[#B26A00] text-[11.5px] font-medium">
                  缺少运行前目录记录
                </span>
              ) : inspection?.canConfirm ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EDF9F2] text-[#06994C] text-[11.5px] font-medium">
                  <CheckIcon size={11} />
                  <span>后台未检测到残留运行任务</span>
                </span>
              ) : (
                <span className="text-[#8C8C8C]">等待复检</span>
              )}

              {inspection?.target && (
                <button
                  type="button"
                  disabled={checking}
                  onClick={() => void runRecheck(inspection.target!)}
                  className="text-[12px] text-[#07C160] hover:underline disabled:opacity-45 cursor-pointer shrink-0"
                >
                  重新检查
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Unexpected paths warning if any */}
        {inspection && inspection.unexpectedPaths.length > 0 && (
          <div className="mt-3 rounded-[8px] bg-[#FFF7E6] border border-[#FFD591] px-3 py-2 text-[12px] text-[#8C5600] leading-[1.5]">
            检测到目录中有 {inspection.unexpectedPaths.length} 个文件可能已被改动：
            <span className="font-mono ml-1">{inspection.unexpectedPaths.slice(0, 3).join('、')}</span>
            ，建议先在访达中确认。
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-[8px] bg-[#FFF1F0] border border-[#FFCCC7] px-3 py-2 text-[12px] text-[#D93025]"
          >
            {error}
          </div>
        )}

        {/* Explicit human confirmation checkbox */}
        <div className="mt-3.5">
          <label
            className={`flex items-start gap-2 text-[12.5px] leading-[1.5] ${
              canCheckBox ? 'text-[#191919] cursor-pointer' : 'text-[#A5A4A8] cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              disabled={!canCheckBox}
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 accent-[#07C160]"
            />
            <span>我已确认上次任务已结束，恢复该目录写入</span>
          </label>
          {!checking && inspection?.reason === 'alive' && (
            <p className="mt-1.5 text-[11.5px] text-[#D93025]">
              检测到后台任务仍在运行，请先等待任务结束或关闭对应应用后，再点击「重新检查」。
            </p>
          )}
          {!checking && inspection?.reason === 'evidence_missing' && (
            <p className="mt-1.5 text-[11.5px] text-[#B26A00]">
              缺少运行前目录记录，暂不能安全恢复写入，请先在访达中核对目录文件。
            </p>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            暂不解锁
          </button>
          <button
            type="button"
            disabled={!canCheckBox || !confirmed || submitting}
            onClick={() => void handleConfirmUnlock()}
            className="px-4 py-1.5 rounded-[6px] text-[13px] font-medium cursor-pointer disabled:cursor-default transition-colors"
            style={
              canCheckBox && confirmed && !submitting
                ? { backgroundColor: '#07C160', color: '#FFFFFF' }
                : { backgroundColor: '#ECECEC', color: '#B5B5B5' }
            }
          >
            {submitting ? '正在恢复…' : '确认恢复写入'}
          </button>
        </div>
      </div>
    </div>
  )
}
