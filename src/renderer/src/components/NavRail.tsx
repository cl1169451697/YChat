import { useEffect, useRef, useState } from 'react'
import type { ChatSummaryV2 as ChatSummary, EndpointHealth, EndpointView, Id } from '@shared/contracts'
import {
  getEndpointHealthPresentation,
  getProviderDisplayName,
  isEndpointReady,
} from '@renderer/lib/format'
import { UserAvatar } from './Avatar'
import {
  AlertTriangleIcon,
  ChatIcon,
  CompassIcon,
  ContactsIcon,
  CubeIcon,
  DeviceStatusIcon,
  MenuIcon,
} from './Icons'

export type NavTab = 'chats' | 'contacts' | 'favorites' | 'discover'

type NavRailProps = {
  activeTab: NavTab
  onSelectTab: (tab: NavTab) => void
  totalUnread: number
  endpoints: readonly EndpointView[]
  health: readonly EndpointHealth[]
  chats: readonly ChatSummary[]
  checkingEndpointIds: ReadonlySet<Id>
  onCheckEndpoint: (endpoint: EndpointView) => Promise<void>
  onJumpToChat: (chatId: Id, options?: { openVerifyStop?: boolean }) => void
  servicePopoverOpen: boolean
  onToggleServicePopover: (open: boolean) => void
}

const RESERVED_ENGINES = [
  { name: 'Gemini CLI', note: '暂未开放' },
  { name: '标准 API', note: '暂未开放' },
] as const

export function NavRail({
  activeTab,
  onSelectTab,
  totalUnread,
  endpoints,
  health,
  chats,
  checkingEndpointIds,
  onCheckEndpoint,
  onJumpToChat,
  servicePopoverOpen,
  onToggleServicePopover,
}: NavRailProps) {
  const [runtimePopoverOpen, setRuntimePopoverOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [installTipProvider, setInstallTipProvider] = useState<string | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const healthById = new Map(health.map((h) => [h.endpointId, h]))
  const anyReadyEndpoint = endpoints.some((ep) => isEndpointReady(healthById.get(ep.id)))
  const hasUnreadyEndpoint =
    !anyReadyEndpoint ||
    endpoints.some((ep) => {
      const h = healthById.get(ep.id)
      // Optional NOT_INSTALLED Claude Code does not trigger warning badge when other services are ready
      if (ep.provider === 'claude-code' && (h?.probeIssue === 'NOT_INSTALLED' || h?.cli === 'missing')) {
        return false
      }
      return !isEndpointReady(h)
    })
  const blockedChats = chats.filter((c) => c.hasStopUnverified)
  const activeRunChats = chats.filter((c) => c.activeRunCount > 0 && !c.hasStopUnverified)

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (!popoverRef.current) return
      if (!popoverRef.current.contains(e.target as Node)) {
        onToggleServicePopover(false)
        setRuntimePopoverOpen(false)
        setMoreMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onToggleServicePopover(false)
        setRuntimePopoverOpen(false)
        setMoreMenuOpen(false)
        setAboutOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onToggleServicePopover])

  const unreadLabel = totalUnread > 99 ? '99+' : String(totalUnread)

  return (
    <aside
      ref={popoverRef}
      aria-label="主导航栏"
      className="relative flex flex-col items-center shrink-0 select-none border-r"
      style={{
        width: 'var(--wx-rail-width)',
        backgroundColor: 'var(--wx-rail-bg)',
        borderColor: 'var(--wx-rail-border)',
      }}
    >
      {/* Top 44px macOS traffic light safe drag area */}
      <div className="window-drag w-full shrink-0" style={{ height: 48 }} />

      {/* User avatar -> 本机 AI 服务与设置 */}
      <button
        type="button"
        title="本机 AI 服务与设置"
        aria-label="本机 AI 服务与设置"
        aria-expanded={servicePopoverOpen}
        onClick={() => {
          setRuntimePopoverOpen(false)
          setMoreMenuOpen(false)
          onToggleServicePopover(!servicePopoverOpen)
        }}
        className="relative mt-1 mb-5 rounded-[6px] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#07C160]"
      >
        <UserAvatar size={36} radius={6} />
        {hasUnreadyEndpoint && (
          <span
            aria-label="存在未就绪本机服务"
            className="absolute -right-[2px] -bottom-[2px] block rounded-full border-[1.5px] border-[#E7E6E4]"
            style={{ width: 9, height: 9, backgroundColor: '#E69B00' }}
          />
        )}
      </button>

      {/* Main 4 WeChat navigation tabs */}
      <nav aria-label="核心视图" className="flex flex-col items-center gap-[14px]">
        <button
          type="button"
          title="聊天"
          aria-label="聊天"
          aria-current={activeTab === 'chats' ? 'page' : undefined}
          onClick={() => onSelectTab('chats')}
          className="relative flex items-center justify-center rounded-[8px] transition-colors cursor-pointer hover:bg-black/[0.05]"
          style={{
            width: 38,
            height: 38,
            color: activeTab === 'chats' ? 'var(--wx-rail-icon-active)' : 'var(--wx-rail-icon)',
          }}
        >
          <ChatIcon size={22} filled={activeTab === 'chats'} />
          {totalUnread > 0 && (
            <span
              className="absolute -top-[1px] -right-[2px] min-w-[16px] h-[16px] px-[4px] rounded-full flex items-center justify-center text-[10px] font-semibold leading-none text-white"
              style={{ backgroundColor: 'var(--wx-badge-red)' }}
            >
              {unreadLabel}
            </span>
          )}
        </button>

        <button
          type="button"
          title="通讯录"
          aria-label="通讯录"
          aria-current={activeTab === 'contacts' ? 'page' : undefined}
          onClick={() => onSelectTab('contacts')}
          className="relative flex items-center justify-center rounded-[8px] transition-colors cursor-pointer hover:bg-black/[0.05]"
          style={{
            width: 38,
            height: 38,
            color: activeTab === 'contacts' ? 'var(--wx-rail-icon-active)' : 'var(--wx-rail-icon)',
          }}
        >
          <ContactsIcon size={22} filled={activeTab === 'contacts'} />
        </button>

        <button
          type="button"
          title="收藏"
          aria-label="收藏"
          aria-current={activeTab === 'favorites' ? 'page' : undefined}
          onClick={() => onSelectTab('favorites')}
          className="relative flex items-center justify-center rounded-[8px] transition-colors cursor-pointer hover:bg-black/[0.05]"
          style={{
            width: 38,
            height: 38,
            color: activeTab === 'favorites' ? 'var(--wx-rail-icon-active)' : 'var(--wx-rail-icon)',
          }}
        >
          <CubeIcon size={21} filled={activeTab === 'favorites'} />
        </button>

        <button
          type="button"
          title="发现"
          aria-label="发现"
          aria-current={activeTab === 'discover' ? 'page' : undefined}
          onClick={() => onSelectTab('discover')}
          className="relative flex items-center justify-center rounded-[8px] transition-colors cursor-pointer hover:bg-black/[0.05]"
          style={{
            width: 38,
            height: 38,
            color: activeTab === 'discover' ? 'var(--wx-rail-icon-active)' : 'var(--wx-rail-icon)',
          }}
        >
          <CompassIcon size={21} filled={activeTab === 'discover'} />
        </button>
      </nav>

      {/* Bottom runtime status & more menu */}
      <div className="mt-auto mb-[18px] flex flex-col items-center gap-[12px]">
        <button
          type="button"
          title="本机运行状态"
          aria-label="本机运行状态"
          onClick={() => {
            onToggleServicePopover(false)
            setMoreMenuOpen(false)
            setRuntimePopoverOpen((v) => !v)
          }}
          className="relative flex items-center justify-center rounded-[8px] transition-colors cursor-pointer hover:bg-black/[0.05]"
          style={{ width: 36, height: 36, color: 'var(--wx-rail-icon)' }}
        >
          <DeviceStatusIcon size={20} />
          {blockedChats.length > 0 ? (
            <span
              className="absolute top-[5px] right-[5px] block w-[7px] h-[7px] rounded-full"
              style={{ backgroundColor: 'var(--wx-badge-red)' }}
            />
          ) : activeRunChats.length > 0 ? (
            <span
              className="absolute top-[5px] right-[5px] block w-[7px] h-[7px] rounded-full wx-dot-1"
              style={{ backgroundColor: 'var(--wx-status-ok)' }}
            />
          ) : null}
        </button>

        <button
          type="button"
          title="更多"
          aria-label="更多菜单"
          onClick={() => {
            onToggleServicePopover(false)
            setRuntimePopoverOpen(false)
            setMoreMenuOpen((v) => !v)
          }}
          className="flex items-center justify-center rounded-[8px] transition-colors cursor-pointer hover:bg-black/[0.05]"
          style={{ width: 36, height: 36, color: 'var(--wx-rail-icon)' }}
        >
          <MenuIcon size={20} />
        </button>
      </div>

      {/* Popover 1: 本机 AI 服务与设置 */}
      {servicePopoverOpen && (
        <div
          role="dialog"
          aria-label="本机 AI 服务与设置"
          className="wx-popover wx-scroll absolute left-[64px] top-[52px] z-50 rounded-[10px] p-4 max-h-[calc(100vh-68px)]"
          style={{ width: 'var(--wx-service-width)' }}
        >
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-[14px] font-semibold text-[#111111] leading-5">本机 AI 服务</h2>
              <p className="text-[11.5px] text-[#888888] mt-0.5">检测不会发送聊天消息</p>
            </div>
            <button
              type="button"
              onClick={() => {
                for (const ep of endpoints) {
                  void onCheckEndpoint(ep)
                }
              }}
              disabled={checkingEndpointIds.size > 0}
              className="shrink-0 text-[12px] text-[#07C160] hover:text-[#06AD56] font-medium cursor-pointer disabled:opacity-50"
            >
              全部检测
            </button>
          </div>

          <div className="space-y-2.5">
            {endpoints.map((ep) => {
              const h = healthById.get(ep.id)
              const pres = getEndpointHealthPresentation(ep, h)
              const checking = checkingEndpointIds.has(ep.id)
              const dotColor =
                pres.tone === 'ok'
                  ? '#07C160'
                  : pres.tone === 'warn'
                    ? '#E69B00'
                    : pres.tone === 'error'
                      ? '#FA5151'
                      : '#A5A4A8'
              const badgeBg =
                pres.tone === 'ok'
                  ? '#EDF9F2'
                  : pres.tone === 'warn'
                    ? '#FFF7E6'
                    : pres.tone === 'error'
                      ? '#FFF1F0'
                      : '#F2F2F3'
              const badgeText =
                pres.tone === 'ok'
                  ? '#06994C'
                  : pres.tone === 'warn'
                    ? '#B26A00'
                    : pres.tone === 'error'
                      ? '#D93025'
                      : '#7A7A7D'

              return (
                <div
                  key={ep.id}
                  className="rounded-[8px] border border-[#EFEFEF] bg-[#FAFAFB] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[#191919]">
                      {getProviderDisplayName(ep.provider)}
                    </span>
                    <span
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium"
                      style={{ backgroundColor: badgeBg, color: badgeText }}
                    >
                      <span
                        className="w-[6px] h-[6px] rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                      {pres.badge}
                    </span>
                  </div>
                  <p className="text-[12px] text-[#6E6E70] leading-[1.5] mt-1.5">
                    {pres.description}
                  </p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={checking}
                      onClick={() => void onCheckEndpoint(ep)}
                      className="px-2.5 py-1 rounded-[6px] text-[12px] font-medium cursor-pointer transition-colors disabled:opacity-50"
                      style={
                        pres.ready || pres.notInstalled
                          ? { backgroundColor: '#EFEFEF', color: '#333333' }
                          : { backgroundColor: '#07C160', color: '#FFFFFF' }
                      }
                    >
                      {checking ? '检测中…' : pres.actionLabel}
                    </button>
                    {pres.secondaryLabel && (
                      <button
                        type="button"
                        onClick={() =>
                          setInstallTipProvider(
                            installTipProvider === getProviderDisplayName(ep.provider) ? null : getProviderDisplayName(ep.provider),
                          )
                        }
                        className="px-2.5 py-1 rounded-[6px] text-[12px] text-[#666666] hover:bg-[#EFEFEF] cursor-pointer"
                      >
                        {pres.secondaryLabel}
                      </button>
                    )}
                  </div>
                  {installTipProvider === getProviderDisplayName(ep.provider) && (
                    <p className="mt-2 text-[11.5px] text-[#7A7A7D] bg-white rounded-[6px] p-2 border border-[#EFEFEF]">
                      请按 {getProviderDisplayName(ep.provider)} 官方指引安装命令行工具并登录，再点击「重新检测」。
                    </p>
                  )}
                </div>
              )
            })}
          </div>

          <div className="mt-3 pt-3 border-t border-[#EFEFEF]">
            <div className="text-[11px] font-medium text-[#9E9E9E] mb-1.5">更多服务（即将支持）</div>
            <div className="space-y-1">
              {RESERVED_ENGINES.map((item) => (
                <div
                  key={item.name}
                  className="flex items-center justify-between text-[12px] text-[#A5A4A8] py-0.5"
                >
                  <span>{item.name}</span>
                  <span className="text-[11px]">{item.note}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Popover 2: 本机运行状态 / 异常运行 */}
      {runtimePopoverOpen && (
        <div
          role="dialog"
          aria-label="当前运行状态"
          className="wx-popover absolute left-[64px] bottom-[62px] z-50 w-[272px] rounded-[10px] p-3.5"
        >
          <div className="text-[13px] font-semibold text-[#191919] mb-2">本机运行状态</div>
          {blockedChats.length > 0 ? (
            <div className="space-y-2">
              {blockedChats.map((c) => (
                <button
                  key={c.chat.id}
                  type="button"
                  onClick={() => {
                    onJumpToChat(c.chat.id, { openVerifyStop: true })
                    setRuntimePopoverOpen(false)
                  }}
                  className="w-full text-left rounded-[8px] p-2.5 border cursor-pointer transition-colors hover:brightness-[0.98]"
                  style={{
                    backgroundColor: 'var(--wx-status-warn-bg)',
                    borderColor: 'var(--wx-status-warn-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1.5 text-[12.5px] font-medium" style={{ color: 'var(--wx-status-warn-text)' }}>
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <AlertTriangleIcon size={14} className="shrink-0" />
                      <span className="truncate">{c.chat.title}</span>
                    </span>
                    <span className="text-[11.5px] shrink-0">去核实 &gt;</span>
                  </div>
                  <p className="text-[11.5px] text-[#7A5915] mt-1">
                    有回复处于停止待核实状态，点击核实并恢复写入
                  </p>
                </button>
              ))}
            </div>
          ) : activeRunChats.length > 0 ? (
            <div className="space-y-1.5">
              {activeRunChats.map((c) => (
                <button
                  key={c.chat.id}
                  type="button"
                  onClick={() => {
                    onJumpToChat(c.chat.id)
                    setRuntimePopoverOpen(false)
                  }}
                  className="w-full text-left flex items-center justify-between px-2.5 py-2 rounded-[6px] bg-[#F7F7F8] hover:bg-[#EFEFF1] cursor-pointer"
                >
                  <span className="text-[12.5px] text-[#191919] truncate">{c.chat.title}</span>
                  <span className="text-[11.5px] text-[#07C160] shrink-0 ml-2">回复中…</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-[12px] text-[#888888] py-1">当前没有正在运行或等待核实的任务。</p>
          )}
        </div>
      )}

      {/* Popover 3: ≡ 更多菜单 */}
      {moreMenuOpen && (
        <div
          role="menu"
          aria-label="更多菜单"
          className="wx-popover absolute left-[64px] bottom-[18px] z-50 w-[180px] rounded-[8px] py-1.5 text-[13px] text-[#191919]"
        >
          <button
            type="button"
            role="menuitem"
            disabled={checkingEndpointIds.size > 0}
            onClick={() => {
              setMoreMenuOpen(false)
              onToggleServicePopover(true)
              for (const ep of endpoints) {
                void onCheckEndpoint(ep)
              }
            }}
            className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
          >
            重新检测本机服务
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreMenuOpen(false)
              setAboutOpen(true)
            }}
            className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
          >
            关于 Y信
          </button>
        </div>
      )}

      {/* Lightweight About Dialog */}
      {aboutOpen && (
        <div
          role="dialog"
          aria-label="关于 Y信"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/25"
          onClick={() => setAboutOpen(false)}
        >
          <div
            className="wx-popover w-[320px] rounded-[12px] p-5 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto w-[44px] h-[44px] rounded-[10px] bg-[#07C160] text-white flex items-center justify-center text-[20px] font-semibold">
              Y
            </div>
            <h3 className="mt-3 text-[15px] font-semibold text-[#111111]">Y信（yxin）</h3>
            <p className="mt-1.5 text-[12.5px] text-[#6E6E70] leading-relaxed">
              只要会用微信，就会用多模型协作。
              <br />
              记录保存在本机。对话时会将相关内容和角色记忆发送给所选服务。
            </p>
            <div className="mt-3 text-[11.5px] text-[#9E9E9E] space-y-1 text-left bg-[#F7F7F8] rounded-[8px] p-2.5">
              <div>Enter：发送消息　·　Shift + Enter：换行</div>
              <div>@：群聊内点名成员　·　右键气泡：引用 / 复制</div>
              <div>⌘F：搜索会话或联系人</div>
            </div>
            <button
              type="button"
              onClick={() => setAboutOpen(false)}
              className="mt-4 w-full py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13px] font-medium cursor-pointer"
            >
              知道了
            </button>
          </div>
        </div>
      )}
    </aside>
  )
}
