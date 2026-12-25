import { useCallback, useEffect, useState } from 'react'
import type {
  ContactView,
  Conversation,
  GroupFile,
  Id,
  WorkspaceView,
} from '@shared/contracts'
import { formatBytes, formatChatTime, formatErrorCode } from '@renderer/lib/format'
import { asMockYxinClient, type YxinClient } from '@renderer/lib/yxin-client'
import { AttachmentVisual } from './AttachmentVisual'
import { ContactAvatar, UserAvatar } from './Avatar'
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  EditPencilIcon,
  FileCardIcon,
  MegaphoneIcon,
  MinusIcon,
  PlusIcon,
  ReplyQuoteIcon,
  SearchIcon,
  TrashIcon,
} from './Icons'

type GroupSettingsDrawerProps = {
  open: boolean
  initialSubView?: 'settings' | 'files'
  client: YxinClient
  chat: Conversation
  workspace: WorkspaceView | null
  announcementPreview: string | null
  hasUnreadAnnouncement: boolean
  groupFileCount: number
  activeMembers: readonly ContactView[]
  allContacts: readonly ContactView[]
  preferRemoteProtocol: boolean
  onClose: () => void
  onUpdateProjectGroup: (nextTitle: string, nextMemberIds: Id[]) => Promise<string | null>
  onRequestRemoveMember: (member: ContactView) => void
  onOpenContactCard: (contactId: Id) => void
  onOpenAnnouncement: (startEditing: boolean) => void
  onPreviewGroupFile: (file: GroupFile) => void
  onQuoteGroupFile: (file: GroupFile) => void
  onUploadFileToChat: (kind: 'image' | 'text') => Promise<void>
  onGroupFilesChanged: () => Promise<void>
  onShowToast: (text: string) => void
}

function GroupFileThumb({
  client,
  chatId,
  file,
  preferRemoteProtocol,
}: {
  client: YxinClient
  chatId: Id
  file: GroupFile
  preferRemoteProtocol: boolean
}) {
  const [previewId, setPreviewId] = useState<Id | null>(null)
  const mockClient = asMockYxinClient(client)

  useEffect(() => {
    if (file.kind !== 'image') return
    let cancelled = false
    void client.asset
      .preview({
        chatId,
        kind: 'group',
        groupFileId: file.id,
        expectedRev: file.rev,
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
  }, [chatId, client, file.id, file.kind, file.rev])

  if (file.kind === 'image') {
    return (
      <div className="w-[32px] h-[32px] rounded-[5px] overflow-hidden border border-black/[0.06] shrink-0 bg-[#EFEFF1]">
        <AttachmentVisual
          previewId={previewId}
          variant="thumb"
          alt={file.name}
          width={32}
          height={32}
          preferRemoteProtocol={preferRemoteProtocol}
          mockArtKind={mockClient?.getMockImageArtKind(previewId) ?? 'ui-mockup'}
          className="w-[32px] h-[32px] object-cover"
        />
      </div>
    )
  }

  return <FileCardIcon ext={file.ext} width={30} height={36} />
}

export function GroupSettingsDrawer({
  open,
  initialSubView = 'settings',
  client,
  chat,
  workspace,
  announcementPreview,
  hasUnreadAnnouncement,
  groupFileCount,
  activeMembers,
  allContacts,
  preferRemoteProtocol,
  onClose,
  onUpdateProjectGroup,
  onRequestRemoveMember,
  onOpenContactCard,
  onOpenAnnouncement,
  onPreviewGroupFile,
  onQuoteGroupFile,
  onUploadFileToChat,
  onGroupFilesChanged,
  onShowToast,
}: GroupSettingsDrawerProps) {
  const [subView, setSubView] = useState<'settings' | 'files'>(initialSubView)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(chat.title)
  const [removeMode, setRemoveMode] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteSelected, setInviteSelected] = useState<Id[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Group files sub-panel state
  const [fileFilter, setFileFilter] = useState<'all' | 'image' | 'file'>('all')
  const [fileQuery, setFileQuery] = useState('')
  const [groupFiles, setGroupFiles] = useState<GroupFile[]>([])
  const [nextCursor, setNextCursor] = useState<Id | null>(null)
  const [filesLoading, setFilesLoading] = useState(false)
  const [confirmRemoveFile, setConfirmRemoveFile] = useState<GroupFile | null>(null)
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false)

  useEffect(() => {
    setTitleDraft(chat.title)
    setEditingTitle(false)
    setRemoveMode(false)
    setInviteOpen(false)
    setInviteSelected([])
    setError(null)
    setSubView(initialSubView)
    setConfirmRemoveFile(null)
    setUploadMenuOpen(false)
  }, [chat.id, chat.title, initialSubView, open])

  const loadGroupFiles = useCallback(
    async (afterId?: Id) => {
      if (chat.kind !== 'project') return
      setFilesLoading(true)
      const res = await client.groupFile.list({
        chatId: chat.id,
        filter: fileFilter,
        ...(fileQuery.trim() ? { query: fileQuery.trim() } : {}),
        ...(afterId ? { afterId } : {}),
      })
      setFilesLoading(false)
      if (!res.ok) {
        onShowToast(formatErrorCode(res.error.code, res.error.message))
        return
      }
      setGroupFiles((prev) => (afterId ? [...prev, ...res.data.items] : res.data.items))
      setNextCursor(res.data.next)
    },
    [chat.id, chat.kind, client, fileFilter, fileQuery, onShowToast],
  )

  useEffect(() => {
    if (open && subView === 'files' && chat.kind === 'project') {
      void loadGroupFiles()
    }
  }, [chat.kind, loadGroupFiles, open, subView, groupFileCount])

  if (!open) return null

  const activeIds = new Set(activeMembers.map((m) => m.id))
  const invitableContacts = allContacts.filter((c) => !activeIds.has(c.id))

  const handleSaveTitle = async () => {
    const trimmed = titleDraft.trim()
    if (!trimmed) {
      setTitleDraft(chat.title)
      setEditingTitle(false)
      return
    }
    if (trimmed === chat.title) {
      setEditingTitle(false)
      return
    }
    setSaving(true)
    setError(null)
    const err = await onUpdateProjectGroup(
      trimmed,
      activeMembers.map((m) => m.id),
    )
    setSaving(false)
    if (err) {
      setError(err)
      return
    }
    setEditingTitle(false)
  }

  const handleCommitInvite = async () => {
    if (inviteSelected.length === 0) {
      setInviteOpen(false)
      return
    }
    setSaving(true)
    setError(null)
    const nextIds = [...activeMembers.map((m) => m.id), ...inviteSelected]
    const err = await onUpdateProjectGroup(chat.title, nextIds)
    setSaving(false)
    if (err) {
      setError(err)
      return
    }
    setInviteSelected([])
    setInviteOpen(false)
  }

  const handleRemoveGroupFile = async (file: GroupFile) => {
    const res = await client.groupFile.apply({
      chatId: chat.id,
      op: 'remove',
      groupFileId: file.id,
      expectedRev: file.rev,
    })
    setConfirmRemoveFile(null)
    if (!res.ok) {
      onShowToast(formatErrorCode(res.error.code, res.error.message))
      return
    }
    onShowToast(`已从群文件移出「${file.name}」`)
    await onGroupFilesChanged()
    await loadGroupFiles()
  }

  const handleSaveAs = async (file: GroupFile) => {
    const res = await client.asset.saveAs({
      chatId: chat.id,
      kind: 'group',
      groupFileId: file.id,
      expectedRev: file.rev,
    })
    if (res.ok && res.data.saved) {
      onShowToast(`已另存为本地文件：${file.name}`)
    } else if (!res.ok) {
      onShowToast(formatErrorCode(res.error.code, res.error.message))
    }
  }

  return (
    <aside
      aria-label={subView === 'files' ? '群文件' : '聊天设置'}
      className="absolute right-0 top-[52px] bottom-0 z-30 flex flex-col border-l bg-[#FDFDFD]"
      style={{
        width: 'var(--wx-drawer-width)',
        borderColor: 'var(--wx-divider)',
        boxShadow: '-4px 0 18px rgba(0, 0, 0, 0.06)',
      }}
    >
      {subView === 'files' && chat.kind === 'project' ? (
        /* ==================================================================
         * Sub-panel: Group Files inside existing 280px drawer (Red Line 10)
         * ================================================================ */
        <>
          <div className="px-3 py-3 border-b border-[#EFEFEF] flex items-center justify-between gap-2 relative">
            <button
              type="button"
              onClick={() => setSubView('settings')}
              className="inline-flex items-center gap-0.5 text-[13.5px] font-semibold text-[#111111] hover:text-[#07C160] cursor-pointer"
            >
              <ChevronLeftIcon size={15} />
              <span>群文件</span>
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setUploadMenuOpen((v) => !v)}
                className="px-2 py-1 rounded-[5px] text-[12px] text-[#07C160] hover:bg-[#EDF9F2] font-medium cursor-pointer"
              >
                + 上传
              </button>
              <button
                type="button"
                aria-label="收起设置"
                onClick={onClose}
                className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
              >
                <CloseIcon size={14} />
              </button>
            </div>

            {uploadMenuOpen && (
              <div
                role="menu"
                className="wx-popover absolute right-3 top-[42px] z-40 w-[144px] rounded-[8px] py-1 text-[12.5px] text-[#191919]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setUploadMenuOpen(false)
                    onClose()
                    void onUploadFileToChat('image')
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
                >
                  选择图片发送到群
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setUploadMenuOpen(false)
                    onClose()
                    void onUploadFileToChat('text')
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
                >
                  选择文档发送到群
                </button>
              </div>
            )}
          </div>

          {/* Search & filter bar */}
          <div className="px-3 pt-2.5 pb-2 border-b border-[#F0F0F2] space-y-2">
            <div className="flex items-center gap-1.5 h-[26px] px-2 rounded-[6px] bg-[#F5F5F6] border border-[#EAEAEA]">
              <SearchIcon size={12} className="text-[#9E9E9E] shrink-0" />
              <input
                type="text"
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
                placeholder="按文件名筛选"
                aria-label="筛选群文件"
                className="flex-1 min-w-0 bg-transparent text-[12px] text-[#191919] placeholder:text-[#9E9E9E] focus:outline-none"
              />
              {fileQuery && (
                <button
                  type="button"
                  aria-label="清空筛选"
                  onClick={() => setFileQuery('')}
                  className="text-[#9E9E9E] hover:text-[#555555] cursor-pointer"
                >
                  <CloseIcon size={10} />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {(
                [
                  ['all', '全部'],
                  ['image', '图片'],
                  ['file', '文档'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFileFilter(key)}
                  className="px-2.5 py-0.5 rounded-full text-[11.5px] cursor-pointer transition-colors"
                  style={
                    fileFilter === key
                      ? { backgroundColor: '#EDF9F2', color: '#06994C', fontWeight: 500 }
                      : { backgroundColor: '#F2F2F3', color: '#6E6E70' }
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Remove confirmation inline strip */}
          {confirmRemoveFile && (
            <div className="mx-3 mt-2.5 rounded-[8px] bg-[#FFF7E6] border border-[#FFD591] p-2.5 text-[12px] text-[#8C5600]">
              <div>确定将「{confirmRemoveFile.name}」移出群文件列表吗？不会删除电脑原文件。</div>
              <div className="mt-2 flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmRemoveFile(null)}
                  className="px-2 py-0.5 rounded-[4px] bg-white border border-[#E5E5E5] text-[#555555] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemoveGroupFile(confirmRemoveFile)}
                  className="px-2 py-0.5 rounded-[4px] bg-[#FA5151] text-white font-medium cursor-pointer"
                >
                  确认移出
                </button>
              </div>
            </div>
          )}

          {/* File list */}
          <div className="wx-scroll flex-1 px-3 py-1">
            {filesLoading && groupFiles.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-[#9E9E9E]">正在加载群文件…</div>
            ) : groupFiles.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-[#9E9E9E] leading-relaxed">
                暂无群文件记录
                <div className="mt-1 text-[11px] text-[#B0B0B4]">
                  发送图片或文档到群里后可沉淀在这里
                </div>
              </div>
            ) : (
              <div>
                {groupFiles.map((file) => (
                  <div
                    key={file.id}
                    className="group/gf flex items-center gap-2.5 py-2.5 border-b border-[#F2F2F3]"
                  >
                    <button
                      type="button"
                      onClick={() => onPreviewGroupFile(file)}
                      className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer"
                    >
                      <GroupFileThumb
                        client={client}
                        chatId={chat.id}
                        file={file}
                        preferRemoteProtocol={preferRemoteProtocol}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] text-[#191919] truncate group-hover/gf:text-[#07C160]">
                          {file.name}
                        </div>
                        <div className="text-[11px] text-[#9E9E9E] truncate mt-0.5">
                          {file.uploader} · {formatChatTime(file.createdAt)} · {formatBytes(file.bytes)}
                        </div>
                      </div>
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        title="引用到输入框"
                        aria-label={`引用 ${file.name}`}
                        onClick={() => {
                          onQuoteGroupFile(file)
                          onClose()
                        }}
                        className="p-1.5 rounded-[5px] text-[#7A7A7D] hover:text-[#07C160] hover:bg-[#EDF9F2] cursor-pointer"
                      >
                        <ReplyQuoteIcon size={13} />
                      </button>
                      <button
                        type="button"
                        title="另存为…"
                        aria-label={`另存 ${file.name}`}
                        onClick={() => void handleSaveAs(file)}
                        className="p-1.5 rounded-[5px] text-[#7A7A7D] hover:text-[#191919] hover:bg-[#F2F2F3] cursor-pointer"
                      >
                        <DownloadIcon size={13} />
                      </button>
                      <button
                        type="button"
                        title="移出群文件"
                        aria-label={`移出 ${file.name}`}
                        onClick={() => setConfirmRemoveFile(file)}
                        className="p-1.5 rounded-[5px] text-[#9E9E9E] hover:text-[#D93025] hover:bg-[#FFF1F0] cursor-pointer"
                      >
                        <TrashIcon size={13} />
                      </button>
                    </div>
                  </div>
                ))}

                {nextCursor && (
                  <div className="py-3 text-center">
                    <button
                      type="button"
                      disabled={filesLoading}
                      onClick={() => void loadGroupFiles(nextCursor)}
                      className="text-[12px] text-[#07C160] hover:underline cursor-pointer"
                    >
                      {filesLoading ? '加载中…' : '加载更多'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="px-3.5 py-2.5 border-t border-[#EFEFEF] bg-[#FAFAFB] text-[11px] text-[#9E9E9E] leading-[1.5]">
            这里收纳本群聊中分享的图片与资料，不直接对应项目代码目录。
          </div>
        </>
      ) : (
        /* ==================================================================
         * Main Settings View
         * ================================================================ */
        <>
          <div className="px-4 py-3 border-b border-[#EFEFEF] flex items-center justify-between">
            <span className="text-[13.5px] font-semibold text-[#111111]">
              {chat.kind === 'project' ? '群聊设置' : '聊天信息'}
            </span>
            <button
              type="button"
              aria-label="收起设置"
              onClick={onClose}
              className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
            >
              <CloseIcon size={14} />
            </button>
          </div>

          <div className="wx-scroll flex-1 px-4 py-4 space-y-5">
            {error && (
              <div className="rounded-[8px] px-3 py-2 text-[12px] bg-[#FFF1F0] border border-[#FFCCC7] text-[#D93025]">
                {error}
              </div>
            )}

            {/* 4-column member grid */}
            <div>
              <div className="grid grid-cols-4 gap-x-2.5 gap-y-3.5">
                <div className="flex flex-col items-center">
                  <UserAvatar size={40} radius={6} />
                  <span className="mt-1 text-[11px] text-[#6E6E70] truncate max-w-full">我</span>
                </div>

                {activeMembers.map((member) => (
                  <div key={member.id} className="relative flex flex-col items-center">
                    <button
                      type="button"
                      onClick={() => {
                        if (removeMode) onRequestRemoveMember(member)
                        else onOpenContactCard(member.id)
                      }}
                      className="relative rounded-[6px] cursor-pointer"
                    >
                      <ContactAvatar
                        contactId={member.id}
                        displayName={member.displayName}
                        avatarAssetId={member.avatarAssetId}
                        size={40}
                        radius={6}
                        preferRemoteProtocol={preferRemoteProtocol}
                      />
                      {removeMode && (
                        <span
                          aria-label={`移出 ${member.displayName}`}
                          className="absolute -top-[5px] -right-[5px] w-[16px] h-[16px] rounded-full bg-[#FA5151] text-white flex items-center justify-center"
                        >
                          <MinusIcon size={10} />
                        </span>
                      )}
                    </button>
                    <span className="mt-1 text-[11px] text-[#6E6E70] truncate max-w-full">
                      {member.displayName}
                    </span>
                  </div>
                ))}

                {chat.kind === 'project' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRemoveMode(false)
                        setInviteOpen((v) => !v)
                      }}
                      className="flex flex-col items-center cursor-pointer"
                    >
                      <span className="w-[40px] h-[40px] rounded-[6px] border border-dashed border-[#C8C8CC] hover:border-[#07C160] hover:text-[#07C160] text-[#8C8C8C] flex items-center justify-center">
                        <PlusIcon size={17} />
                      </span>
                      <span className="mt-1 text-[11px] text-[#8C8C8C]">添加</span>
                    </button>

                    {activeMembers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setInviteOpen(false)
                          setRemoveMode((v) => !v)
                        }}
                        className="flex flex-col items-center cursor-pointer"
                      >
                        <span
                          className="w-[40px] h-[40px] rounded-[6px] border border-dashed flex items-center justify-center"
                          style={
                            removeMode
                              ? { borderColor: '#FA5151', color: '#FA5151', backgroundColor: '#FFF1F0' }
                              : { borderColor: '#C8C8CC', color: '#8C8C8C' }
                          }
                        >
                          <MinusIcon size={17} />
                        </span>
                        <span className="mt-1 text-[11px] text-[#8C8C8C]">
                          {removeMode ? '完成' : '移出'}
                        </span>
                      </button>
                    )}
                  </>
                )}
              </div>

              {inviteOpen && chat.kind === 'project' && (
                <div className="mt-3 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFB] p-2.5">
                  <div className="text-[12px] font-medium text-[#191919] mb-2">选择要拉进群的成员</div>
                  {invitableContacts.length === 0 ? (
                    <p className="text-[11.5px] text-[#9E9E9E] py-1">通讯录里的联系人都已在群内</p>
                  ) : (
                    <div className="space-y-1 max-h-[150px] overflow-y-auto">
                      {invitableContacts.map((c) => {
                        const checked = inviteSelected.includes(c.id)
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() =>
                              setInviteSelected((prev) =>
                                prev.includes(c.id)
                                  ? prev.filter((id) => id !== c.id)
                                  : [...prev, c.id],
                              )
                            }
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] hover:bg-[#EFEFF1] text-left cursor-pointer"
                          >
                            <span
                              className="w-[14px] h-[14px] rounded-full border flex items-center justify-center shrink-0"
                              style={
                                checked
                                  ? { backgroundColor: '#07C160', borderColor: '#07C160', color: '#FFFFFF' }
                                  : { borderColor: '#CCCCCC' }
                              }
                            >
                              {checked && <CheckIcon size={9} />}
                            </span>
                            <span className="text-[12.5px] text-[#191919] truncate">{c.displayName}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                  <div className="mt-2.5 flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setInviteOpen(false)
                        setInviteSelected([])
                      }}
                      className="px-2.5 py-1 rounded-[5px] bg-[#EFEFEF] text-[12px] text-[#555555] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving || inviteSelected.length === 0}
                      onClick={() => void handleCommitInvite()}
                      className="px-2.5 py-1 rounded-[5px] bg-[#07C160] text-white text-[12px] font-medium cursor-pointer disabled:opacity-45"
                    >
                      拉入群聊
                    </button>
                  </div>
                </div>
              )}
            </div>

            {chat.kind === 'project' && (
              <>
                <div className="pt-4 border-t border-[#EFEFEF]">
                  <div className="text-[12px] text-[#8C8C8C] mb-1">群聊名称</div>
                  {editingTitle ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSaveTitle()
                          if (e.key === 'Escape') {
                            setTitleDraft(chat.title)
                            setEditingTitle(false)
                          }
                        }}
                        aria-label="编辑群聊名称"
                        className="flex-1 min-w-0 h-[28px] px-2 rounded-[5px] border border-[#07C160] bg-white text-[13px] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveTitle()}
                        className="px-2.5 h-[28px] rounded-[5px] bg-[#07C160] text-white text-[12px] cursor-pointer"
                      >
                        保存
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setEditingTitle(true)}
                      className="w-full flex items-center justify-between gap-2 text-left text-[13px] text-[#191919] hover:text-[#07C160] cursor-pointer"
                    >
                      <span className="truncate font-medium">{chat.title}</span>
                      <EditPencilIcon size={13} className="shrink-0 text-[#9E9E9E]" />
                    </button>
                  )}
                </div>

                <div className="pt-4 border-t border-[#EFEFEF]">
                  <div className="text-[12px] text-[#8C8C8C] mb-1">绑定项目目录</div>
                  <div className="text-[13px] font-mono text-[#191919] break-all">
                    {workspace?.displayPath ?? '—'}
                  </div>
                  <p className="mt-1.5 text-[11.5px] text-[#9E9E9E] leading-[1.5]">
                    项目目录绑定后不可更改；如需切换目录，请新建项目群。
                  </p>
                </div>

                {/* Group Announcement entry (upgraded from Phase 1 placeholder) */}
                <div className="pt-4 border-t border-[#EFEFEF]">
                  <button
                    type="button"
                    onClick={() => onOpenAnnouncement(!announcementPreview)}
                    className="w-full text-left group/ann cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-[#8C8C8C]">
                        <MegaphoneIcon size={13} style={{ color: 'var(--wx-banner-announce-icon)' }} />
                        <span>群公告</span>
                        {hasUnreadAnnouncement && (
                          <span className="w-[6px] h-[6px] rounded-full bg-[#FA5151]" />
                        )}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-[12px] text-[#9E9E9E] group-hover/ann:text-[#07C160]">
                        <span>{announcementPreview ? '查看/编辑' : '设置'}</span>
                        <ChevronRightIcon size={13} />
                      </span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] text-[#444444] leading-[1.5] wx-line-clamp-2">
                      {announcementPreview ?? '暂未设置群公告'}
                    </p>
                  </button>
                  <p className="mt-1.5 text-[11px] text-[#9E9E9E] leading-[1.5]">
                    群公告会自动同步给群内 AI 作为项目背景，但不会自动授权修改文件。
                  </p>
                </div>

                {/* Group Files sub-panel entry (Red Line 10: inside existing 280px drawer) */}
                <div className="pt-4 border-t border-[#EFEFEF]">
                  <button
                    type="button"
                    onClick={() => setSubView('files')}
                    className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group/files"
                  >
                    <span className="text-[13px] font-medium text-[#191919] group-hover/files:text-[#07C160]">
                      群文件
                    </span>
                    <span className="inline-flex items-center gap-1 text-[12px] text-[#8C8C8C]">
                      <span>{groupFileCount}</span>
                      <ChevronRightIcon size={13} />
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
