import { useEffect, useRef, useState } from 'react'
import type { ChatSummaryV2 as ChatSummary, Id } from '@shared/contracts'
import { formatChatTime } from '@renderer/lib/format'
import { ContactAvatar, GroupAvatarGrid, type AvatarMemberLookup } from './Avatar'
import { CloseIcon, PlusCircleIcon, SearchIcon } from './Icons'

type ChatListPanelProps = {
  width: number
  chats: readonly ChatSummary[]
  selectedChatId: Id | null
  searchQuery: string
  onSearchChange: (q: string) => void
  searchInputRef: React.RefObject<HTMLInputElement | null>
  onSelectChat: (chatId: Id) => void
  resolveMember: AvatarMemberLookup
  preferRemoteProtocol: boolean
  onOpenCreateGroup: () => void
  onOpenCreateContact: () => void
  onOpenCloneContact: () => void
  onOpenAddApi?: () => void
}

export function ChatListPanel({
  width,
  chats,
  selectedChatId,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onSelectChat,
  resolveMember,
  preferRemoteProtocol,
  onOpenCreateGroup,
  onOpenCreateContact,
  onOpenCloneContact,
  onOpenAddApi,
}: ChatListPanelProps) {
  const [plusOpen, setPlusOpen] = useState(false)
  const plusRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (plusRef.current && !plusRef.current.contains(e.target as Node)) {
        setPlusOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlusOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const trimmed = searchQuery.trim().toLowerCase()
  const filteredChats = trimmed
    ? chats.filter((item) => {
        if (item.chat.title.toLowerCase().includes(trimmed)) return true
        if (item.preview.toLowerCase().includes(trimmed)) return true
        return item.avatarMemberIds.some((id) =>
          resolveMember(id).displayName.toLowerCase().includes(trimmed),
        )
      })
    : chats

  return (
    <section
      aria-label="会话列表"
      className="flex flex-col shrink-0 border-r select-none"
      style={{
        width,
        maxWidth: 'var(--wx-list-limit)',
        backgroundColor: 'var(--wx-list-bg)',
        borderColor: 'var(--wx-list-border)',
      }}
    >
      {/* Sticky 52px search + '+' header */}
      <header
        className="window-drag shrink-0 flex items-center px-[12px] gap-[8px]"
        style={{ height: 'var(--wx-header-height)' }}
      >
        <div
          className="no-drag flex-1 flex items-center gap-1.5 px-2 border"
          style={{
            height: 'var(--wx-search-height)',
            borderRadius: 'var(--wx-search-radius)',
            backgroundColor: 'var(--wx-search-bg)',
            borderColor: 'var(--wx-search-border)',
          }}
        >
          <SearchIcon size={13} className="shrink-0 text-[#9E9E9E]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索"
            aria-label="搜索会话"
            className="w-full min-w-0 bg-transparent text-[12px] text-[#191919] placeholder:text-[#9E9E9E] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => onSearchChange('')}
              className="text-[#A5A4A8] hover:text-[#666666] cursor-pointer"
            >
              <CloseIcon size={11} />
            </button>
          )}
        </div>

        <div ref={plusRef} className="no-drag relative shrink-0">
          <button
            type="button"
            title="发起群聊或添加联系人"
            aria-label="发起群聊或添加联系人"
            aria-expanded={plusOpen}
            onClick={() => setPlusOpen((v) => !v)}
            className="flex items-center justify-center rounded-[6px] text-[#555555] hover:bg-black/[0.05] transition-colors cursor-pointer"
            style={{ width: 26, height: 26 }}
          >
            <PlusCircleIcon size={18} />
          </button>

          {plusOpen && (
            <div
              role="menu"
              aria-label="新建菜单"
              className="wx-popover absolute right-0 top-[32px] z-40 w-[164px] rounded-[8px] py-1.5 text-[13px] text-[#191919]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusOpen(false)
                  onOpenCreateGroup()
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
              >
                发起项目群聊
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusOpen(false)
                  onOpenCreateContact()
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
              >
                添加新 AI 联系人
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusOpen(false)
                  onOpenCloneContact()
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
              >
                新建同类角色
              </button>
              {onOpenAddApi && (
                <>
                  <div className="my-1 border-t border-[#EFEFEF]" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPlusOpen(false)
                      onOpenAddApi()
                    }}
                    className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
                  >
                    添加 API 模型服务
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Scrollable chat list */}
      <div className="wx-scroll flex-1">
        {filteredChats.length === 0 ? (
          <div className="px-4 py-10 text-center text-[12px] text-[#9E9E9E] leading-relaxed">
            {trimmed ? (
              '未找到匹配的聊天'
            ) : (
              <>
                <div>暂无聊天</div>
                <button
                  type="button"
                  onClick={onOpenCreateGroup}
                  className="mt-2.5 text-[#07C160] hover:underline cursor-pointer"
                >
                  发起第一个项目群聊
                </button>
              </>
            )}
          </div>
        ) : (
          filteredChats.map((item) => {
            const isSelected = item.chat.id === selectedChatId
            const showUnread = item.unread > 0 && !isSelected
            const unreadText = item.unread > 99 ? '99+' : String(item.unread)

            // Lightweight runtime status prefix per ui-spec.md §2.2.2 & Phase 2 §2.3
            let statusPrefix: { text: string; tone: 'danger' | 'active' } | null = null
            if (item.hasStopUnverified) {
              statusPrefix = { text: '[停止待核实]', tone: 'danger' }
            } else if (item.hasUnreadAnnouncement) {
              statusPrefix = { text: '[群公告]', tone: 'danger' }
            } else if (item.activeRunCount > 0) {
              statusPrefix = { text: '[回复中…]', tone: 'active' }
            } else if (item.preview.includes('回复失败')) {
              statusPrefix = { text: '[执行失败]', tone: 'danger' }
            }

            const dmContactId = item.chat.kind === 'dm' ? item.chat.dmContactId : null
            const dmMember = dmContactId ? resolveMember(dmContactId) : null

            return (
              <button
                key={item.chat.id}
                type="button"
                onClick={() => onSelectChat(item.chat.id)}
                className="w-full flex items-center gap-[10px] px-[12px] text-left transition-colors cursor-pointer"
                style={{
                  height: 'var(--wx-list-row-height)',
                  backgroundColor: isSelected ? 'var(--wx-list-selected)' : 'transparent',
                }}
                onMouseEnter={(e) => {
                  if (!isSelected) e.currentTarget.style.backgroundColor = 'var(--wx-list-hover)'
                }}
                onMouseLeave={(e) => {
                  if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent'
                }}
              >
                {/* Avatar + Unread badge */}
                <div className="relative shrink-0">
                  {item.chat.kind === 'project' ? (
                    <GroupAvatarGrid
                      memberIds={item.avatarMemberIds}
                      resolveMember={resolveMember}
                      preferRemoteProtocol={preferRemoteProtocol}
                    />
                  ) : (
                    <ContactAvatar
                      contactId={dmContactId ?? item.chat.id}
                      displayName={dmMember?.displayName ?? item.chat.title}
                      avatarAssetId={dmMember?.avatarAssetId ?? null}
                      size={36}
                      radius={6}
                      preferRemoteProtocol={preferRemoteProtocol}
                    />
                  )}
                  {showUnread && (
                    <span
                      className="absolute -top-[4px] -right-[4px] min-w-[16px] h-[16px] px-[4px] rounded-full flex items-center justify-center text-[10px] font-semibold leading-none text-white"
                      style={{ backgroundColor: 'var(--wx-badge-red)' }}
                    >
                      {unreadText}
                    </span>
                  )}
                </div>

                {/* Title, time, status prefix & preview */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className="truncate text-[13px] font-medium leading-[18px]"
                      style={{
                        color: isSelected
                          ? 'var(--wx-list-selected-text)'
                          : 'var(--wx-text-primary)',
                      }}
                    >
                      {item.chat.title}
                    </span>
                    <span
                      className="shrink-0 text-[11px] leading-[15px]"
                      style={{
                        color: isSelected
                          ? 'var(--wx-list-selected-meta)'
                          : 'var(--wx-text-muted)',
                      }}
                    >
                      {formatChatTime(item.lastAt)}
                    </span>
                  </div>

                  <div
                    className="mt-[3px] truncate text-[12px] leading-[17px]"
                    style={{
                      color: isSelected
                        ? 'var(--wx-list-selected-sub)'
                        : 'var(--wx-text-secondary)',
                    }}
                  >
                    {statusPrefix && (
                      <span
                        className="mr-1 font-medium"
                        style={{
                          color: isSelected
                            ? '#FFFFFF'
                            : statusPrefix.tone === 'danger'
                              ? 'var(--wx-badge-red)'
                              : 'var(--wx-status-ok)',
                        }}
                      >
                        {statusPrefix.text}
                      </span>
                    )}
                    <span>{item.preview || (item.chat.kind === 'project' ? '已建立项目群聊' : '开始对话')}</span>
                  </div>
                </div>
              </button>
            )
          })
        )}
      </div>
    </section>
  )
}
