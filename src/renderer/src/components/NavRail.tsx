import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ApiView,
  ChatSummaryV2 as ChatSummary,
  EndpointHealth,
  EndpointView,
  EndpointViewV3,
  Id,
  Platform,
} from '@shared/contracts'
import {
  getApiHealthPresentation,
  getBillingMeta,
  getEndpointHealthPresentation,
  getProviderDisplayName,
  isApiEndpoint,
  isCliEndpoint,
  shouldShowServiceWarningDot,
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
import { AboutYChatModal } from './Phase3Modals'

export type NavTab = 'chats' | 'contacts' | 'favorites' | 'discover'

type NavRailProps = {
  platform?: Platform
  appVersion?: string
  activeTab: NavTab
  onSelectTab: (tab: NavTab) => void
  totalUnread: number
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  health: readonly EndpointHealth[]
  chats: readonly ChatSummary[]
  checkingEndpointIds: ReadonlySet<Id>
  onCheckEndpoint: (endpoint: EndpointView) => Promise<void>
  onCheckAllCli?: () => Promise<void>
  onOpenAddApi?: () => void
  onEditApi?: (endpoint: ApiView) => void
  onTestApi?: (endpoint: ApiView) => Promise<void>
  onDeleteApi?: (endpoint: ApiView) => Promise<void>
  onOpenAbout?: () => void
  onJumpToChat: (chatId: Id, options?: { openVerifyStop?: boolean }) => void
  servicePopoverOpen: boolean
  onToggleServicePopover: (open: boolean) => void
}

function getTonePalette(tone: 'ok' | 'unknown' | 'warn' | 'error' | 'muted') {
  if (tone === 'ok') return { dot: '#07C160', bg: '#EDF9F2', text: '#06994C' }
  if (tone === 'warn') return { dot: '#E69B00', bg: '#FFF7E6', text: '#B26A00' }
  if (tone === 'error') return { dot: '#FA5151', bg: '#FFF1F0', text: '#D93025' }
  return { dot: '#A5A4A8', bg: '#F2F2F3', text: '#7A7A7D' }
}

export function NavRail({
  platform = 'darwin',
  appVersion = '0.2.0',
  activeTab,
  onSelectTab,
  totalUnread,
  endpoints,
  health,
  chats,
  checkingEndpointIds,
  onCheckEndpoint,
  onCheckAllCli,
  onOpenAddApi,
  onEditApi,
  onTestApi,
  onDeleteApi,
  onOpenAbout,
  onJumpToChat,
  servicePopoverOpen,
  onToggleServicePopover,
}: NavRailProps) {
  const [runtimePopoverOpen, setRuntimePopoverOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [localAboutOpen, setLocalAboutOpen] = useState(false)
  const [installTipProvider, setInstallTipProvider] = useState<string | null>(null)
  const [expandedCliIds, setExpandedCliIds] = useState<ReadonlySet<Id>>(() => new Set())
  const popoverRef = useRef<HTMLDivElement>(null)

  const healthById = useMemo(
    () => new Map(health.map((h) => [h.endpointId, h])),
    [health],
  )
  const cliEndpoints = useMemo(() => endpoints.filter(isCliEndpoint), [endpoints])
  const cloudApiEndpoints = useMemo(
    () =>
      endpoints.filter(
        (ep): ep is ApiView => isApiEndpoint(ep) && ep.billingKind === 'api_payg',
      ),
    [endpoints],
  )
  const localModelEndpoints = useMemo(
    () =>
      endpoints.filter(
        (ep): ep is ApiView => isApiEndpoint(ep) && ep.billingKind === 'local_model',
      ),
    [endpoints],
  )

  const hasWarningDot = useMemo(
    () => shouldShowServiceWarningDot(endpoints, health),
    [endpoints, health],
  )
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
        setLocalAboutOpen(false)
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

  const toggleCliExpand = (id: Id) => {
    setExpandedCliIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleCheckAllLocalCli = () => {
    if (onCheckAllCli) {
      void onCheckAllCli()
      return
    }
    for (const ep of cliEndpoints) {
      void onCheckEndpoint(ep)
    }
  }

  const renderApiCard = (ep: ApiView) => {
    const pres = getApiHealthPresentation(ep)
    const palette = getTonePalette(pres.tone)
    const billing = getBillingMeta(ep.billingKind)
    const busy = checkingEndpointIds.has(ep.id)

    return (
      <div
        key={ep.id}
        className="rounded-[8px] border border-[#EFEFEF] bg-[#FAFAFB] px-3 py-2"
      >
        {/* Row 1: label + billing pill + status pill */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[13px] font-medium text-[#191919] truncate">
              {ep.label}
            </span>
            <span
              className="shrink-0 px-1.5 py-[1px] rounded-[4px] text-[10.5px] font-medium"
              style={{ backgroundColor: billing.bg, color: billing.text }}
            >
              {billing.shortBadge}
            </span>
          </div>
          <span
            className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium"
            style={{ backgroundColor: palette.bg, color: palette.text }}
          >
            <span
              className="w-[6px] h-[6px] rounded-full"
              style={{ backgroundColor: palette.dot }}
            />
            {busy ? '测试中…' : pres.badge}
          </span>
        </div>

        {/* Row 2: model + masked tail (or 免密钥) + lightweight actions */}
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px]">
          <span className="font-mono text-[#7A7A7D] truncate">
            {ep.model} · {ep.access === 'loopback-none' ? '免密钥' : (ep.secretPreview ?? '未设密钥')}
          </span>
          <div className="shrink-0 flex items-center gap-2 text-[#6E6E70]">
            {onTestApi && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onTestApi(ep)}
                className="hover:text-[#07C160] cursor-pointer disabled:opacity-50"
              >
                测试
              </button>
            )}
            {onEditApi && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onToggleServicePopover(false)
                  onEditApi(ep)
                }}
                className="hover:text-[#191919] cursor-pointer disabled:opacity-50"
              >
                编辑
              </button>
            )}
            {onDeleteApi && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onDeleteApi(ep)}
                className="hover:text-[#D93025] cursor-pointer disabled:opacity-50"
              >
                删除
              </button>
            )}
          </div>
        </div>

        {ep.health.state === 'untested' && (
          <p className="mt-1 text-[11px] text-[#6E6E70]">请先点「测试」，不会发送聊天消息。</p>
        )}
        {ep.health.state === 'unsupported' && (
          <p className="mt-1 text-[11px] text-[#6E6E70]">不支持连接测试，发送时会单独确认。</p>
        )}
        {pres.issueText && (
          <p className="mt-1 text-[11px] text-[#D93025] leading-[1.45]">{pres.issueText}</p>
        )}
      </div>
    )
  }

  return (
    <aside
      ref={popoverRef}
      aria-label="主导航栏"
      data-platform={platform}
      className="relative flex flex-col items-center shrink-0 select-none border-r"
      style={{
        width: 'var(--wx-rail-width)',
        backgroundColor: 'var(--wx-rail-bg)',
        borderColor: 'var(--wx-rail-border)',
      }}
    >
      {/* macOS: 48px traffic-light safe drag strip; Windows/Linux: compact 14px top spacer matching WeChat 4.0 Win */}
      <div
        className="window-drag w-full shrink-0"
        style={{ height: platform === 'darwin' ? 48 : 14 }}
      />

      {/* User avatar -> 服务与模型 */}
      <button
        type="button"
        title="服务与模型"
        aria-label="服务与模型"
        aria-expanded={servicePopoverOpen}
        onClick={() => {
          setRuntimePopoverOpen(false)
          setMoreMenuOpen(false)
          onToggleServicePopover(!servicePopoverOpen)
        }}
        className="relative mt-1 mb-5 rounded-[6px] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#07C160]"
      >
        <UserAvatar size={36} radius={6} />
        {hasWarningDot && (
          <span
            aria-label="存在未就绪服务"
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

      {/* Popover 1: Phase 3 Compact 3-Group 「服务与模型」 (320px) */}
      {servicePopoverOpen && (
        <div
          role="dialog"
          aria-label="服务与模型"
          className="wx-popover wx-scroll absolute left-[64px] top-[52px] z-50 rounded-[10px] p-4 max-h-[calc(100vh-76px)]"
          style={{ width: 'var(--wx-service-width)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-[14px] font-semibold text-[#111111] leading-5">服务与模型</h2>
              <p className="text-[11.5px] text-[#888888] mt-0.5">检测不会发送聊天消息</p>
            </div>
            {platform !== 'win32' && <button
              type="button"
              onClick={handleCheckAllLocalCli}
              disabled={checkingEndpointIds.size > 0}
              className="shrink-0 text-[12px] text-[#07C160] hover:text-[#06AD56] font-medium cursor-pointer disabled:opacity-50"
            >
              检测全部本机工具
            </button>}
          </div>

          {platform === 'win32' ? (
            <p className="text-[12px] text-[#6E6E70]">Windows 可使用 API 服务或本地 Ollama。</p>
          ) : <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11.5px] font-medium text-[#7A7A7D]">
                本机工具（随本机账号）
              </span>
              <span
                className="px-1.5 py-[1px] rounded-[4px] text-[10.5px]"
                style={{
                  backgroundColor: 'var(--wx-billing-cli-bg)',
                  color: 'var(--wx-billing-cli-text)',
                }}
              >
                本机
              </span>
            </div>

            <div className="space-y-1.5">
              {cliEndpoints.map((ep) => {
                const h = healthById.get(ep.id)
                const pres = getEndpointHealthPresentation(ep, h)
                const palette = getTonePalette(pres.tone)
                const checking = checkingEndpointIds.has(ep.id)
                const providerName = getProviderDisplayName(ep.provider)
                // Ready rows default to compact 1-line; non-ready rows expand cleanly so users immediately see action
                const isExpanded = !pres.ready || expandedCliIds.has(ep.id)

                return (
                  <div
                    key={ep.id}
                    className="group/cli rounded-[8px] border border-[#EFEFEF] bg-[#FAFAFB] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 min-h-[24px]">
                      <button
                        type="button"
                        onClick={() => toggleCliExpand(ep.id)}
                        className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                      >
                        <span className="text-[13px] font-medium text-[#191919] truncate">
                          {providerName}
                        </span>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {pres.ready && !isExpanded && (
                          <button
                            type="button"
                            disabled={checking}
                            onClick={() => void onCheckEndpoint(ep)}
                            className="opacity-0 group-hover/cli:opacity-100 focus:opacity-100 text-[11px] text-[#7A7A7D] hover:text-[#191919] cursor-pointer transition-opacity"
                          >
                            {checking ? '检测中…' : '重测'}
                          </button>
                        )}
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium"
                          style={{ backgroundColor: palette.bg, color: palette.text }}
                        >
                          <span
                            className="w-[6px] h-[6px] rounded-full"
                            style={{ backgroundColor: palette.dot }}
                          />
                          {pres.badge}
                        </span>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-1.5">
                        <p className="text-[11.5px] text-[#6E6E70] leading-[1.45]">
                          {pres.description}
                        </p>
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={checking}
                            onClick={() => void onCheckEndpoint(ep)}
                            className="px-2.5 py-1 rounded-[6px] text-[11.5px] font-medium cursor-pointer transition-colors disabled:opacity-50"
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
                                  installTipProvider === providerName ? null : providerName,
                                )
                              }
                              className="px-2 py-1 rounded-[6px] text-[11.5px] text-[#666666] hover:bg-[#EFEFEF] cursor-pointer"
                            >
                              {pres.secondaryLabel}
                            </button>
                          )}
                        </div>
                        {installTipProvider === providerName && (
                          <p className="mt-2 text-[11px] text-[#7A7A7D] bg-white rounded-[6px] p-2 border border-[#EFEFEF]">
                            请按 {providerName} 官方指引安装命令行工具并登录，再点击「重新检测」。
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>}

          {/* Group 2: API 服务（按量计费） */}
          <div className="mt-3.5 pt-3 border-t border-[#EFEFEF]">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11.5px] font-medium text-[#7A7A7D]">
                API 服务（按量计费）
              </span>
              {onOpenAddApi && (
                <button
                  type="button"
                  onClick={() => {
                    onToggleServicePopover(false)
                    onOpenAddApi()
                  }}
                  className="text-[12px] font-medium text-[#07C160] hover:text-[#06AD56] cursor-pointer"
                >
                  + 添加 API
                </button>
              )}
            </div>

            {cloudApiEndpoints.length > 0 ? (
              <div className="space-y-1.5">
                {cloudApiEndpoints.map(renderApiCard)}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onToggleServicePopover(false)
                  onOpenAddApi?.()
                }}
                className="w-full h-[56px] px-3 rounded-[8px] border border-dashed border-[#DCDCDD] bg-white hover:bg-[#FAFAFB] flex items-center justify-between text-[12px] text-[#7A7A7D] cursor-pointer"
              >
                <span>还没有添加 API 服务</span>
                <span className="text-[#07C160] font-medium">去添加 &gt;</span>
              </button>
            )}
          </div>

          {/* Group 3: 本地模型 */}
          {localModelEndpoints.length > 0 && (
            <div className="mt-3.5 pt-3 border-t border-[#EFEFEF]">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11.5px] font-medium text-[#7A7A7D]">本地模型</span>
                <span
                  className="px-1.5 py-[1px] rounded-[4px] text-[10.5px]"
                  style={{
                    backgroundColor: 'var(--wx-billing-local-bg)',
                    color: 'var(--wx-billing-local-text)',
                  }}
                >
                  免密钥
                </span>
              </div>
              <div className="space-y-1.5">
                {localModelEndpoints.map(renderApiCard)}
              </div>
            </div>
          )}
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
          className="wx-popover absolute left-[64px] bottom-[18px] z-50 w-[184px] rounded-[8px] py-1.5 text-[13px] text-[#191919]"
        >
          {platform !== 'win32' && <button
            type="button"
            role="menuitem"
            disabled={checkingEndpointIds.size > 0}
            onClick={() => {
              setMoreMenuOpen(false)
              onToggleServicePopover(true)
              handleCheckAllLocalCli()
            }}
            className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
          >
            重新检测本机服务
          </button>}
          {onOpenAddApi && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false)
                onOpenAddApi()
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
            >
              添加 API 模型服务
            </button>
          )}
          <div className="my-1 border-t border-[#EFEFEF]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreMenuOpen(false)
              if (onOpenAbout) onOpenAbout()
              else setLocalAboutOpen(true)
            }}
            className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
          >
            关于 Y信
          </button>
        </div>
      )}

      {localAboutOpen && (
        <AboutYChatModal version={appVersion} onClose={() => setLocalAboutOpen(false)} />
      )}
    </aside>
  )
}
