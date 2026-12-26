import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ErrorCode,
  type ApiView,
  type ContactGroup,
  type ContactInput,
  type ContactView,
  type ContactViewV3,
  type EndpointHealth,
  type EndpointView,
  type EndpointViewV3,
  type Id,
  type MemoryConflict,
  type Platform,
  type Rev,
} from '@shared/contracts'
import {
  formatEndpointSelectOption,
  formatErrorCode,
  formatTimelineTime,
  getApiHealthPresentation,
  getBillingKind,
  getBillingMeta,
  getEndpointHealthPresentation,
  getProviderDisplayName,
  isApiEndpoint,
  isCliEndpoint,
} from '@renderer/lib/format'
import type { YxinClient } from '@renderer/lib/yxin-client'
import { ContactAvatar } from './Avatar'
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EditPencilIcon,
  MoreHorizontalIcon,
} from './Icons'

type ContactDetailCardProps = {
  platform?: Platform
  client: YxinClient
  contact: ContactViewV3 | ContactView
  groups: readonly ContactGroup[]
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  health: readonly EndpointHealth[]
  presetAvatars: readonly Id[]
  preferRemoteProtocol: boolean
  onUpdateContact: (contact: ContactView, next: ContactInput) => Promise<string | null>
  onStartDm: (contact: ContactView) => Promise<void>
  onAddToGroup: (contact: ContactView) => void
  onCloneContact: (contact: ContactView) => void
  onArchiveContact: (contact: ContactView) => void
  onShowToast: (text: string) => void
}

export function ContactDetailCard({
  platform = 'darwin',
  client,
  contact,
  groups,
  endpoints,
  health,
  presetAvatars,
  preferRemoteProtocol,
  onUpdateContact,
  onStartDm,
  onAddToGroup,
  onCloneContact,
  onArchiveContact,
  onShowToast,
}: ContactDetailCardProps) {
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState(contact.displayName)
  const [instructionsDraft, setInstructionsDraft] = useState(contact.instructions)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileNotice, setProfileNotice] = useState<string | null>(null)
  const [pendingEndpointId, setPendingEndpointId] = useState<Id | null>(null)
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)

  // Independent memory.md state (on-demand read/write with Persona.rev optimistic lock + C6 external conflict resolution)
  const [memoryOpen, setMemoryOpen] = useState(true)
  const [memoryLoading, setMemoryLoading] = useState(false)
  const [memoryDraft, setMemoryDraft] = useState('')
  const [memorySaved, setMemorySaved] = useState('')
  const [memoryRev, setMemoryRev] = useState<Rev | null>(null)
  const [memorySaving, setMemorySaving] = useState(false)
  const [memoryConflict, setMemoryConflict] = useState(false)
  const [externalConflict, setExternalConflict] = useState<MemoryConflict | null>(null)
  const [mergeMode, setMergeMode] = useState(false)
  const [mergeDraft, setMergeDraft] = useState('')
  const [resolvingConflict, setResolvingConflict] = useState(false)
  const [memoryError, setMemoryError] = useState<string | null>(null)

  const activeContactIdRef = useRef<Id>(contact.id)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    activeContactIdRef.current = contact.id
    setEditingName(false)
    setNameDraft(contact.displayName)
    setInstructionsDraft(contact.instructions)
    setProfileNotice(null)
    setPendingEndpointId(null)
    setAvatarPickerOpen(false)
    setMoreMenuOpen(false)
  }, [contact.id, contact.displayName, contact.instructions])

  useEffect(() => {
    setMemoryDraft('')
    setMemorySaved('')
    setMemoryRev(null)
    setMemoryConflict(false)
    setExternalConflict(null)
    setMergeMode(false)
    setMergeDraft('')
    setMemoryError(null)
  }, [contact.id])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [])

  const loadMemory = async (targetId: Id, preserveMergeDraft = false) => {
    setMemoryLoading(true)
    setMemoryError(null)
    setMemoryConflict(false)
    try {
      const res = await client.contacts.readMemory({ contactId: targetId })
      // Guard against stale async responses after switching contacts
      if (activeContactIdRef.current !== targetId) return
      if (res.ok) {
        setMemoryDraft(res.data.memory)
        setMemorySaved(res.data.memory)
        setMemoryRev(res.data.rev)
        setExternalConflict(res.data.conflict)
        if (!res.data.conflict) {
          setMergeMode(false)
          setMergeDraft('')
        } else if (!preserveMergeDraft) {
          setMergeMode(false)
          setMergeDraft('')
        }
      } else {
        setMemoryError(formatErrorCode(res.error.code, res.error.message))
      }
    } finally {
      if (activeContactIdRef.current === targetId) {
        setMemoryLoading(false)
      }
    }
  }

  useEffect(() => {
    if (!memoryOpen) return
    void loadMemory(contact.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contact.id, memoryOpen])

  const endpoint = endpoints.find((ep) => ep.id === contact.endpointId)
  const isEndpointRemoved =
    ('endpointRemoved' in contact && contact.endpointRemoved) || !endpoint
  const epHealth = health.find((h) => h.endpointId === contact.endpointId)
  const epCliPres =
    endpoint && !isApiEndpoint(endpoint)
      ? getEndpointHealthPresentation(endpoint, epHealth)
      : null
  const epApiPres = endpoint && isApiEndpoint(endpoint) ? getApiHealthPresentation(endpoint) : null
  const epReady = endpoint
    ? isApiEndpoint(endpoint)
      ? Boolean(epApiPres?.usable)
      : Boolean(epCliPres?.ready)
    : false
  const epBillingMeta = endpoint ? getBillingMeta(getBillingKind(endpoint)) : null

  const cliOptions = useMemo(() => endpoints.filter(isCliEndpoint), [endpoints])
  const cloudApiOptions = useMemo(
    () =>
      endpoints.filter(
        (ep): ep is ApiView => isApiEndpoint(ep) && ep.billingKind === 'api_payg',
      ),
    [endpoints],
  )
  const localModelOptions = useMemo(
    () =>
      endpoints.filter(
        (ep): ep is ApiView => isApiEndpoint(ep) && ep.billingKind === 'local_model',
      ),
    [endpoints],
  )

  const pendingEndpoint = pendingEndpointId
    ? endpoints.find((ep) => ep.id === pendingEndpointId)
    : undefined
  const currentBillingKind = endpoint ? getBillingKind(endpoint) : null
  const pendingBillingKind = pendingEndpoint ? getBillingKind(pendingEndpoint) : null
  const billingCrossNotice =
    pendingBillingKind && pendingBillingKind !== currentBillingKind
      ? pendingBillingKind === 'api_payg'
        ? '切换后该角色将改用 API 按量计费（费用以服务商账单为准），并开启新上下文。'
        : pendingBillingKind === 'local_model'
          ? '切换后该角色将改用本地模型服务，并开启新上下文。'
          : '切换后该角色将改用本机工具账号（用量和费用以服务方显示为准），并开启新上下文。'
      : '切换底层服务后，后续对话将开启新的上下文会话。'

  const conflictLineDiff = useMemo(() => {
    if (!externalConflict) return null
    const yxinLines = memorySaved.split('\n')
    const extLines = externalConflict.externalContent.split('\n')
    const yxinSet = new Set(yxinLines)
    const extSet = new Set(extLines)
    return {
      yxin: yxinLines.map((line) => ({ line, changed: !extSet.has(line) })),
      ext: extLines.map((line) => ({ line, changed: !yxinSet.has(line) })),
    }
  }, [externalConflict, memorySaved])

  const buildInput = (overrides: Partial<ContactInput>): ContactInput => ({
    endpointId: contact.endpointId,
    groupId: contact.groupId,
    displayName: contact.displayName,
    avatarAssetId: contact.avatarAssetId,
    sortKey: contact.sortKey,
    instructions: contact.instructions,
    ...overrides,
  })

  const commitName = async () => {
    const trimmed = nameDraft.trim()
    if (!trimmed) {
      setNameDraft(contact.displayName)
      setEditingName(false)
      return
    }
    if (trimmed === contact.displayName) {
      setEditingName(false)
      return
    }
    const err = await onUpdateContact(contact, buildInput({ displayName: trimmed }))
    if (err) {
      setProfileNotice(err)
      return
    }
    setEditingName(false)
    onShowToast('已更新昵称')
  }

  const commitInstructions = async () => {
    if (instructionsDraft === contact.instructions) return
    setSavingProfile(true)
    setProfileNotice(null)
    const err = await onUpdateContact(contact, buildInput({ instructions: instructionsDraft }))
    setSavingProfile(false)
    if (err) {
      setProfileNotice(err)
      return
    }
    onShowToast('已保存角色人设')
  }

  const commitGroup = async (nextGroupId: Id | null) => {
    if (nextGroupId === contact.groupId) return
    const err = await onUpdateContact(contact, buildInput({ groupId: nextGroupId }))
    if (err) {
      setProfileNotice(err)
      return
    }
    onShowToast('已更新所属分组')
  }

  const commitEndpoint = async (nextEndpointId: Id) => {
    setPendingEndpointId(null)
    if (nextEndpointId === contact.endpointId) return
    const err = await onUpdateContact(contact, buildInput({ endpointId: nextEndpointId }))
    if (err) {
      setProfileNotice(err)
      return
    }
    onShowToast('已切换底层服务，后续对话将开启新的上下文')
  }

  const commitAvatar = async (nextAvatarId: Id | null) => {
    setAvatarPickerOpen(false)
    const err = await onUpdateContact(contact, buildInput({ avatarAssetId: nextAvatarId }))
    if (err) {
      setProfileNotice(err)
      return
    }
    onShowToast('已更新头像')
  }

  const handlePickAvatar = async () => {
    const res = await client.avatar.pick()
    if (res.ok) {
      await commitAvatar(res.data.avatarAssetId)
    } else if (res.error.code !== ErrorCode.INVALID) {
      setProfileNotice(formatErrorCode(res.error.code, res.error.message))
    }
  }

  const handleSaveMemory = async () => {
    if (memoryRev === null || memorySaving) return
    setMemorySaving(true)
    setMemoryError(null)
    setMemoryConflict(false)
    const targetId = contact.id
    try {
      const res = await client.contacts.writeMemory({
        contactId: targetId,
        expectedRev: memoryRev,
        memory: memoryDraft,
      })
      if (activeContactIdRef.current !== targetId) return
      if (res.ok) {
        setMemoryRev(res.data.rev)
        setMemorySaved(memoryDraft)
        onShowToast('已保存独立记忆')
      } else if (res.error.code === ErrorCode.REV_CONFLICT) {
        setMemoryConflict(true)
      } else if (res.error.code === ErrorCode.BASE_CHANGED) {
        await loadMemory(targetId)
      } else {
        setMemoryError(formatErrorCode(res.error.code, res.error.message))
      }
    } finally {
      if (activeContactIdRef.current === targetId) {
        setMemorySaving(false)
      }
    }
  }

  const handleResolveConflict = async (choice: 'keep' | 'external' | 'merge') => {
    if (!externalConflict || memoryRev === null || resolvingConflict) return
    setResolvingConflict(true)
    setMemoryError(null)
    const targetId = contact.id
    try {
      const payload =
        choice === 'merge'
          ? {
              contactId: targetId,
              conflictId: externalConflict.conflictId,
              expectedRev: memoryRev,
              choice: 'merge' as const,
              memory: mergeDraft,
            }
          : {
              contactId: targetId,
              conflictId: externalConflict.conflictId,
              expectedRev: memoryRev,
              choice,
            }
      const res = await client.contacts.resolveMemoryConflict(payload)
      if (activeContactIdRef.current !== targetId) return
      if (!res.ok) {
        if (res.error.code === ErrorCode.MEMORY_CONFLICT_STALE || res.error.code === ErrorCode.REV_CONFLICT) {
          setMemoryError('记忆内容刚刚发生变化，已为您保留合并草稿，请重新比对后再保存。')
          await loadMemory(targetId, true)
          return
        }
        setMemoryError(formatErrorCode(res.error.code, res.error.message))
        return
      }
      setMemoryDraft(res.data.memory)
      setMemorySaved(res.data.memory)
      setMemoryRev(res.data.rev)
      setMergeMode(false)
      setMergeDraft('')
      if (res.data.remaining) {
        onShowToast('已处理当前差异，还有其他外部修改待确认')
        await loadMemory(targetId)
      } else {
        setExternalConflict(null)
        onShowToast('已解决记忆版本冲突并保存')
      }
    } finally {
      if (activeContactIdRef.current === targetId) {
        setResolvingConflict(false)
      }
    }
  }

  const instructionsDirty = instructionsDraft !== contact.instructions
  const memoryDirty = memoryRev !== null && memoryDraft !== memorySaved

  return (
    <main
      aria-label="联系人名片"
      className="flex-1 min-w-0 flex flex-col"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      {/* Clean 52px drag header */}
      <header
        className="window-drag shrink-0 flex items-center justify-end"
        style={{
          height: 'var(--wx-header-height)',
          paddingLeft: 20,
          paddingRight: platform === 'win32' ? 128 : 20,
        }}
      >
        <div ref={menuRef} className="no-drag relative">
          <button
            type="button"
            aria-label="联系人更多操作"
            onClick={() => setMoreMenuOpen((v) => !v)}
            className="flex items-center justify-center rounded-[6px] text-[#555555] hover:bg-black/[0.05] cursor-pointer"
            style={{ width: 32, height: 32 }}
          >
            <MoreHorizontalIcon size={18} />
          </button>

          {moreMenuOpen && (
            <div
              role="menu"
              className="wx-popover absolute right-0 top-[36px] z-30 w-[180px] rounded-[8px] py-1.5 text-[13px] text-[#191919]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false)
                  onCloneContact(contact)
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
              >
                新建同类角色
              </button>
              <div className="my-1 border-t border-[#EFEFEF]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false)
                  onArchiveContact(contact)
                }}
                className="w-full text-left px-3.5 py-2 text-[#D93025] hover:bg-[#FFF1F0] cursor-pointer"
              >
                归档联系人
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Scrollable centered WeChat contact card */}
      <div className="wx-scroll flex-1">
        <div
          className="mx-auto"
          style={{
            maxWidth: 'var(--wx-card-max-width)',
            padding: '8px 40px 32px',
          }}
        >
          {/* Card Header */}
          <div className="flex items-start gap-4 pb-4 border-b border-[#EFEFEF]">
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setAvatarPickerOpen((v) => !v)}
                className="group/av relative block rounded-[8px] overflow-hidden cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#07C160]"
                title="更换头像"
              >
                <ContactAvatar
                  contactId={contact.id}
                  displayName={contact.displayName}
                  avatarAssetId={contact.avatarAssetId}
                  size={60}
                  radius={8}
                  preferRemoteProtocol={preferRemoteProtocol}
                />
                <span className="absolute inset-0 bg-black/40 text-white text-[11px] flex items-center justify-center opacity-0 group-hover/av:opacity-100 transition-opacity">
                  换头像
                </span>
              </button>

              {avatarPickerOpen && (
                <div
                  role="dialog"
                  aria-label="选择头像"
                  className="wx-popover absolute left-0 top-[68px] z-30 w-[240px] rounded-[10px] p-3"
                >
                  <div className="text-[12px] font-medium text-[#191919] mb-2">选择预设头像</div>
                  <div className="grid grid-cols-4 gap-2">
                    {presetAvatars.map((presetId) => (
                      <button
                        key={presetId}
                        type="button"
                        onClick={() => void commitAvatar(presetId)}
                        className="relative rounded-[6px] p-0.5 hover:bg-[#F2F2F3] cursor-pointer flex items-center justify-center"
                        style={{
                          outline:
                            contact.avatarAssetId === presetId
                              ? '2px solid #07C160'
                              : '1px solid transparent',
                        }}
                      >
                        <ContactAvatar contactId={presetId} avatarAssetId={presetId} size={42} radius={6}
                          displayName="预设头像" preferRemoteProtocol={preferRemoteProtocol} />
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void commitAvatar(null)}
                      className="rounded-[6px] border border-dashed border-[#D0D0D2] text-[11px] text-[#7A7A7D] hover:bg-[#F2F2F3] h-[46px] flex items-center justify-center cursor-pointer"
                    >
                      默认字
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePickAvatar()}
                    className="mt-2.5 w-full py-1.5 rounded-[6px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[12px] text-[#191919] font-medium cursor-pointer"
                  >
                    从本地选择图片…
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 pt-0.5">
              {editingName ? (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    autoFocus
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitName()
                      if (e.key === 'Escape') {
                        setNameDraft(contact.displayName)
                        setEditingName(false)
                      }
                    }}
                    aria-label="联系人昵称"
                    className="flex-1 min-w-0 h-[30px] px-2 rounded-[6px] bg-white border border-[#07C160] text-[16px] font-semibold text-[#111111] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void commitName()}
                    className="px-2.5 h-[30px] rounded-[6px] bg-[#07C160] text-white text-[12px] font-medium cursor-pointer"
                  >
                    保存
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <h1 className="text-[18px] font-semibold text-[#111111] leading-[24px] truncate">
                    {contact.displayName}
                  </h1>
                  <button
                    type="button"
                    title="修改昵称"
                    aria-label="修改昵称"
                    onClick={() => setEditingName(true)}
                    className="p-1 rounded-[4px] text-[#9E9E9E] hover:text-[#333333] hover:bg-black/[0.04] cursor-pointer"
                  >
                    <EditPencilIcon size={13} />
                  </button>
                </div>
              )}

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#7A7A7D]">
                <span
                  className="inline-block w-[7px] h-[7px] rounded-full shrink-0"
                  style={{
                    backgroundColor: isEndpointRemoved
                      ? '#E69B00'
                      : epReady
                        ? '#07C160'
                        : epCliPres?.notInstalled
                          ? '#A5A4A8'
                          : '#E69B00',
                  }}
                />
                {isEndpointRemoved ? (
                  <span className="text-[#B26A00] font-medium">
                    原 API 服务已移除，请选择新的底层服务
                  </span>
                ) : endpoint && isApiEndpoint(endpoint) ? (
                  <>
                    <span>
                      服务：{endpoint.label} · {endpoint.model} ·
                    </span>
                    {epBillingMeta && (
                      <span
                        className="px-1.5 py-[1px] rounded-[4px] text-[11px] font-medium"
                        style={{ backgroundColor: epBillingMeta.bg, color: epBillingMeta.text }}
                      >
                        {epBillingMeta.cardBadge}
                      </span>
                    )}
                    <span className="text-[#A5A4A8]">（{epApiPres?.badge ?? '未测试'}）</span>
                  </>
                ) : (
                  <>
                    <span>
                      服务：{endpoint ? getProviderDisplayName(endpoint.provider) : '未指定'} · 本机账号
                    </span>
                    <span className="text-[#A5A4A8]">
                      （{epReady ? '已就绪' : epCliPres?.notInstalled ? '未安装' : '待检测或登录'}）
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {isEndpointRemoved && (
            <div
              role="alert"
              className="mt-4 px-3 py-2.5 rounded-[8px] text-[12px] bg-[#FFF7E6] border border-[#FFD591] text-[#8C5600]"
            >
              原 API 服务已移除，历史聊天记录与独立记忆仍完整保留。请在下方「底层服务」中重新选择服务以恢复对话。
            </div>
          )}

          {profileNotice && (
            <div className="mt-4 px-3 py-2 rounded-[8px] text-[12px] bg-[#FFF1F0] border border-[#FFCCC7] text-[#D93025]">
              {profileNotice}
            </div>
          )}

          {/* Group & Endpoint rows */}
          <div className="py-3.5 space-y-2.5 border-b border-[#EFEFEF]">
            <div className="flex items-center justify-between gap-4">
              <label htmlFor="contact-group-select" className="text-[12.5px] text-[#7A7A7D] shrink-0">
                所属分组
              </label>
              <select
                id="contact-group-select"
                value={contact.groupId ?? '__ungrouped__'}
                onChange={(e) => {
                  const val = e.target.value
                  void commitGroup(val === '__ungrouped__' ? null : val)
                }}
                className="w-[220px] h-[32px] px-2.5 rounded-[6px] bg-white border border-[#E5E5E5] text-[13px] text-[#191919] focus:outline-none focus:border-[#07C160]"
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                <option value="__ungrouped__">未分组</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <label htmlFor="contact-endpoint-select" className="text-[12.5px] text-[#7A7A7D] shrink-0">
                底层服务
              </label>
              <select
                id="contact-endpoint-select"
                value={pendingEndpointId ?? (isEndpointRemoved ? '__removed__' : contact.endpointId)}
                onChange={(e) => {
                  const nextId = e.target.value
                  if (nextId !== '__removed__' && nextId !== contact.endpointId) {
                    setPendingEndpointId(nextId)
                  }
                }}
                className="w-[240px] h-[32px] px-2.5 rounded-[6px] bg-white border border-[#E5E5E5] text-[13px] text-[#191919] focus:outline-none focus:border-[#07C160]"
              >
                {isEndpointRemoved && (
                  <option value="__removed__" disabled>
                    原服务已移除（请重新选择）
                  </option>
                )}
                {cliOptions.length > 0 && (
                  <optgroup label="本机工具（随本机账号）">
                    {cliOptions.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {formatEndpointSelectOption(
                          ep,
                          health.find((h) => h.endpointId === ep.id),
                        )}
                      </option>
                    ))}
                  </optgroup>
                )}
                {cloudApiOptions.length > 0 && (
                  <optgroup label="API 服务（按量计费）">
                    {cloudApiOptions.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {formatEndpointSelectOption(ep)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {localModelOptions.length > 0 && (
                  <optgroup label="本地模型">
                    {localModelOptions.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {formatEndpointSelectOption(ep)}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            {pendingEndpointId && (
              <div className="rounded-[8px] px-3 py-2.5 bg-[#FFF7E6] border border-[#FFD591] text-[12px] text-[#8C5600] flex items-center justify-between gap-3">
                <span>{billingCrossNotice}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPendingEndpointId(null)}
                    className="px-2 py-1 rounded-[5px] bg-white border border-[#E5E5E5] text-[#555555] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void commitEndpoint(pendingEndpointId)}
                    className="px-2 py-1 rounded-[5px] bg-[#07C160] text-white font-medium cursor-pointer"
                  >
                    确认切换
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Persona instructions */}
          <div className="py-3.5 border-b border-[#EFEFEF]">
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="contact-instructions" className="text-[12.5px] font-medium text-[#444444]">
                角色人设
              </label>
              {instructionsDirty && (
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => void commitInstructions()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                >
                  <CheckIcon size={12} />
                  {savingProfile ? '保存中…' : '保存更改'}
                </button>
              )}
            </div>
            <textarea
              id="contact-instructions"
              value={instructionsDraft}
              onChange={(e) => setInstructionsDraft(e.target.value)}
              onBlur={() => {
                if (instructionsDirty) void commitInstructions()
              }}
              placeholder="例如：你是一位严谨的代码审查员，只指出边界条件与安全隐患，回复简明扼要"
              className="w-full rounded-[8px] bg-white border border-[#E5E5E5] p-2.5 text-[13px] text-[#191919] leading-[1.55] resize-y focus:outline-none focus:border-[#07C160]"
              style={{ minHeight: 72 }}
            />
          </div>

          {/* Independent private memory.md editor */}
          <div className="py-3.5 border-b border-[#EFEFEF]">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setMemoryOpen((v) => !v)}
                className="flex items-center gap-1.5 text-left cursor-pointer"
              >
                {memoryOpen ? (
                  <ChevronDownIcon size={14} className="text-[#888888]" />
                ) : (
                  <ChevronRightIcon size={14} className="text-[#888888]" />
                )}
                <span className="text-[12.5px] font-medium text-[#444444]">
                  独立记忆（memory.md）
                </span>
              </button>
              {memoryOpen && memoryDirty && !externalConflict && (
                <button
                  type="button"
                  disabled={memorySaving}
                  onClick={() => void handleSaveMemory()}
                  className="px-2.5 py-1 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                >
                  {memorySaving ? '保存中…' : '保存记忆'}
                </button>
              )}
            </div>
            <p className="mt-1 text-[11.5px] text-[#8C8C8C]">
              仅该角色私有，与同模型其他角色隔离，不会写入项目目录。
            </p>

            {memoryOpen && (
              <div className="mt-3">
                {memoryConflict && (
                  <div
                    role="alert"
                    className="mb-2.5 rounded-[8px] px-3 py-2 bg-[#FFF7E6] border border-[#FFD591] text-[12px] text-[#B26A00] flex items-center justify-between gap-2"
                  >
                    <span>该角色记忆已更新，请先刷新重载以免覆盖最新内容。</span>
                    <button
                      type="button"
                      onClick={() => void loadMemory(contact.id)}
                      className="px-2.5 py-1 rounded-[5px] bg-white border border-[#FFD591] text-[#8C5600] font-medium shrink-0 cursor-pointer hover:bg-[#FFFDF7]"
                    >
                      刷新重载
                    </button>
                  </div>
                )}

                {memoryError && (
                  <div className="mb-2.5 rounded-[8px] px-3 py-2 bg-[#FFF1F0] border border-[#FFCCC7] text-[12px] text-[#D93025]">
                    {memoryError}
                  </div>
                )}

                {memoryLoading ? (
                  <div className="h-[108px] rounded-[8px] border border-[#EFEFEF] bg-[#F7F7F8] flex items-center justify-center text-[12px] text-[#9E9E9E]">
                    正在读取独立记忆…
                  </div>
                ) : externalConflict ? (
                  <div className="space-y-3">
                    {/* Gentle amber conflict header (zero internal jargon) */}
                    <div
                      role="alert"
                      className="rounded-[8px] px-3 py-2.5 bg-[#FFF7E6] border border-[#FFD591]"
                    >
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#B26A00]">
                        <AlertTriangleIcon size={14} className="shrink-0" />
                        <span>检测到这份记忆在外部被修改过</span>
                      </div>
                      <p className="mt-1 text-[12px] text-[#7A5915] leading-[1.55]">
                        为避免覆盖您的笔记，Y信已同时保留两份内容。请查看下方对比，选择要保留的版本（外部内容可能包含其他来源文本，请核对后再采纳）。
                      </p>
                    </div>

                    {/* Dual-version comparison cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="rounded-[8px] border border-[#E5E5E5] bg-white overflow-hidden flex flex-col">
                        <div className="px-3 py-2 border-b border-[#EFEFEF] bg-[#FAFAFB] flex items-center justify-between gap-2 text-[12px]">
                          <span className="font-medium text-[#191919]">Y信当前记录</span>
                          {externalConflict.yxinUpdatedAt && (
                            <span className="text-[11px] text-[#9E9E9E]">
                              {formatTimelineTime(externalConflict.yxinUpdatedAt)}
                            </span>
                          )}
                        </div>
                        <div className="wx-scroll max-h-[160px] p-2.5 font-mono text-[12px] leading-[1.55] space-y-0.5 select-text">
                          {(conflictLineDiff?.yxin ?? []).map((row, i) => (
                            <div
                              key={i}
                              className="px-1 rounded-[3px] whitespace-pre-wrap break-words"
                              style={{
                                backgroundColor: row.changed ? '#EDFAF2' : 'transparent',
                              }}
                            >
                              {row.line || ' '}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-[8px] border border-[#E5E5E5] bg-white overflow-hidden flex flex-col">
                        <div className="px-3 py-2 border-b border-[#EFEFEF] bg-[#FAFAFB] flex items-center justify-between gap-2 text-[12px]">
                          <span className="font-medium text-[#191919]">外部编辑内容</span>
                          {externalConflict.externalUpdatedAt && (
                            <span className="text-[11px] text-[#9E9E9E]">
                              {formatTimelineTime(externalConflict.externalUpdatedAt)}
                            </span>
                          )}
                        </div>
                        <div className="wx-scroll max-h-[160px] p-2.5 font-mono text-[12px] leading-[1.55] space-y-0.5 select-text">
                          {(conflictLineDiff?.ext ?? []).map((row, i) => (
                            <div
                              key={i}
                              className="px-1 rounded-[3px] whitespace-pre-wrap break-words"
                              style={{
                                backgroundColor: row.changed ? '#FFF7E6' : 'transparent',
                              }}
                            >
                              {row.line || ' '}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Three explicit resolution actions */}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={resolvingConflict}
                        onClick={() => void handleResolveConflict('keep')}
                        className="px-3 py-1.5 rounded-[6px] bg-white border border-[#DCDCDD] hover:bg-[#F5F5F6] text-[12px] text-[#191919] cursor-pointer disabled:opacity-50"
                      >
                        保留 Y信 版本
                      </button>
                      <button
                        type="button"
                        disabled={resolvingConflict}
                        onClick={() => void handleResolveConflict('external')}
                        className="px-3 py-1.5 rounded-[6px] bg-white border border-[#DCDCDD] hover:bg-[#F5F5F6] text-[12px] text-[#191919] cursor-pointer disabled:opacity-50"
                      >
                        采用外部编辑
                      </button>
                      <button
                        type="button"
                        disabled={resolvingConflict}
                        onClick={() => {
                          if (!mergeMode) {
                            setMergeDraft(
                              `${memorySaved.trim()}\n\n--- 以下为外部修改内容 ---\n${externalConflict.externalContent.trim()}`,
                            )
                            setMergeMode(true)
                          }
                        }}
                        className="px-3 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                      >
                        合并保存
                      </button>
                    </div>

                    {mergeMode && (
                      <div className="rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFB] p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#6E6E70]">
                          <span>整理下方最终生效内容后保存：</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setMergeDraft(memorySaved)}
                              className="text-[#07C160] hover:underline cursor-pointer"
                            >
                              填入 Y信 版本
                            </button>
                            <button
                              type="button"
                              onClick={() => setMergeDraft(externalConflict.externalContent)}
                              className="text-[#07C160] hover:underline cursor-pointer"
                            >
                              填入外部版本
                            </button>
                          </div>
                        </div>
                        <textarea
                          aria-label="合并后的记忆内容"
                          value={mergeDraft}
                          onChange={(e) => setMergeDraft(e.target.value)}
                          className="w-full min-h-[110px] rounded-[6px] bg-white border border-[#E5E5E5] p-2.5 text-[12.5px] font-mono leading-[1.55] text-[#191919] focus:outline-none focus:border-[#07C160]"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setMergeMode(false)}
                            className="px-3 py-1 rounded-[5px] bg-[#EFEFEF] text-[12px] text-[#555555] cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={resolvingConflict}
                            onClick={() => void handleResolveConflict('merge')}
                            className="px-3 py-1 rounded-[5px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                          >
                            {resolvingConflict ? '保存中…' : '保存合并结果'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <textarea
                    aria-label="独立记忆编辑区"
                    value={memoryDraft}
                    onChange={(e) => {
                      setMemoryDraft(e.target.value)
                      setMemoryConflict(false)
                    }}
                    placeholder="可记录该角色的长期习惯、项目偏好或审查清单（纯文本 Markdown）"
                    className="w-full min-h-[88px] rounded-[8px] bg-white border border-[#E5E5E5] p-2.5 text-[12.5px] text-[#191919] leading-[1.55] font-mono resize-y focus:outline-none focus:border-[#07C160]"
                  />
                )}
              </div>
            )}
          </div>

          {/* Primary WeChat-style bottom actions */}
          <div className="pt-5 flex flex-col items-center gap-2.5">
            <div className="flex items-center justify-center gap-[16px]">
              <button
                type="button"
                onClick={() => void onStartDm(contact)}
                className="rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13.5px] font-medium transition-colors cursor-pointer"
                style={{ width: 'var(--wx-card-action-width)', height: 'var(--wx-card-action-height)' }}
              >
                发消息
              </button>
              <button
                type="button"
                onClick={() => onAddToGroup(contact)}
                className="rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[#191919] text-[13.5px] font-medium transition-colors cursor-pointer"
                style={{ width: 'var(--wx-card-action-width)', height: 'var(--wx-card-action-height)' }}
              >
                拉进项目群
              </button>
            </div>

            <div className="flex items-center gap-4 pt-1 text-[12px] text-[#888888]">
              <button
                type="button"
                onClick={() => onCloneContact(contact)}
                className="hover:text-[#07C160] cursor-pointer"
              >
                新建同类角色（同模型分身）
              </button>
              <span className="text-[#DCDCDD]">|</span>
              <button
                type="button"
                onClick={() => onArchiveContact(contact)}
                className="hover:text-[#D93025] cursor-pointer"
              >
                归档联系人
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}
