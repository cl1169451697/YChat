import { useMemo, useState } from 'react'
import {
  ErrorCode,
  type ApiView,
  type ChatSummary,
  type ContactGroup,
  type ContactInput,
  type ContactView,
  type EndpointHealth,
  type EndpointView,
  type EndpointViewV3,
  type Id,
  type Platform,
} from '@shared/contracts'
import {
  formatContactListEngineLabel,
  formatEndpointSelectOption,
  formatErrorCode,
  isApiEndpoint,
  isCliEndpoint,
  isEndpointUsable,
} from '@renderer/lib/format'
import type { MockWriteConfirmRequest } from '@renderer/lib/mock-yxin-client'
import type { YxinClient } from '@renderer/lib/yxin-client'
import { ContactAvatar } from './Avatar'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FilePlusIcon,
  FolderIcon,
  SearchIcon,
  WeChatWatermark,
} from './Icons'

/* ============================================================================
 * 1. Create / Clone AI Contact Modal
 * ========================================================================== */
export function CreateContactModal({
  client,
  preferRemoteProtocol = false,
  endpoints,
  health = [],
  groups,
  presetAvatars,
  defaultEndpointId,
  defaultGroupId,
  cloneHint,
  onOpenAddApi,
  onClose,
  onSubmit,
}: {
  client: YxinClient
  preferRemoteProtocol?: boolean
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  health?: readonly EndpointHealth[]
  groups: readonly ContactGroup[]
  presetAvatars: readonly Id[]
  defaultEndpointId?: Id
  defaultGroupId?: Id | null
  cloneHint?: boolean
  onOpenAddApi?: () => void
  onClose: () => void
  onSubmit: (value: ContactInput & { initialMemory?: string }) => Promise<string | null>
}) {
  const healthById = useMemo(() => new Map(health.map((h) => [h.endpointId, h])), [health])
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
  const [endpointId, setEndpointId] = useState<Id>(
    defaultEndpointId ?? cliEndpoints[0]?.id ?? endpoints[0]?.id ?? '',
  )
  const [displayName, setDisplayName] = useState('')
  const [groupId, setGroupId] = useState<Id | null>(defaultGroupId ?? null)
  const [avatarAssetId, setAvatarAssetId] = useState<Id | null>(presetAvatars[0] ?? null)
  const [instructions, setInstructions] = useState('')
  const [initialMemory, setInitialMemory] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handlePickLocalAvatar = async () => {
    const res = await client.avatar.pick()
    if (res.ok) {
      setAvatarAssetId(res.data.avatarAssetId)
    } else if (res.error.code !== ErrorCode.INVALID) {
      setError(formatErrorCode(res.error.code, res.error.message))
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!displayName.trim()) {
      setError('请为这位 AI 联系人起一个名字')
      return
    }
    if (!endpointId) {
      setError('请选择底层服务')
      return
    }
    setSubmitting(true)
    setError(null)
    const payload: ContactInput & { initialMemory?: string } = {
      endpointId,
      groupId,
      displayName: displayName.trim(),
      avatarAssetId,
      sortKey: Date.now() % 10_000_000,
      instructions: instructions.trim(),
      ...(initialMemory.trim() ? { initialMemory: initialMemory.trim() } : {}),
    }
    const err = await onSubmit(payload)
    setSubmitting(false)
    if (err) {
      setError(err)
      return
    }
    onClose()
  }

  return (
    <div
      role="dialog"
      aria-label={cloneHint ? '新建同类角色' : '添加新 AI 联系人'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[430px] max-w-full rounded-[12px] p-5"
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-semibold text-[#111111]">
            {cloneHint ? '基于现有模型新建同类角色' : '添加新 AI 联系人'}
          </h2>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={onClose}
            className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {cloneHint && (
          <p className="mb-3 rounded-[8px] bg-[#F5FBF7] border border-[#D4F0DF] px-3 py-2 text-[12px] text-[#2F6F4E]">
            将与现有角色共用同一本机服务与额度，但拥有独立名字、头像、人设与记忆文件。
          </p>
        )}

        <div className="space-y-3.5">
          {/* Avatar selection */}
          <div>
            <div className="text-[12px] text-[#6E6E70] mb-1.5">选择头像</div>
            <div className="flex items-center gap-2 flex-wrap">
              {presetAvatars.slice(0, 6).map((presetId) => (
                <button
                  key={presetId}
                  type="button"
                  onClick={() => setAvatarAssetId(presetId)}
                  className="rounded-[6px] p-0.5 cursor-pointer"
                  style={{
                    outline: avatarAssetId === presetId ? '2px solid #07C160' : '1px solid #EAEAEA',
                  }}
                >
                  <ContactAvatar contactId={presetId} avatarAssetId={presetId} size={34} radius={5}
                    displayName="预设头像" preferRemoteProtocol={preferRemoteProtocol} />
                </button>
              ))}
              {avatarAssetId && !presetAvatars.includes(avatarAssetId) && (
                <ContactAvatar contactId={avatarAssetId} avatarAssetId={avatarAssetId} size={34}
                  displayName="已选头像" preferRemoteProtocol={preferRemoteProtocol} />
              )}
              <button
                type="button"
                onClick={() => void handlePickLocalAvatar()}
                className="h-[38px] px-2.5 rounded-[6px] border border-dashed border-[#D0D0D2] text-[11.5px] text-[#666666] hover:bg-[#F2F2F3] cursor-pointer"
              >
                本地选图
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-contact-name" className="block text-[12px] text-[#6E6E70] mb-1">
                联系人名字 *
              </label>
              <input
                id="new-contact-name"
                type="text"
                autoFocus
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value)
                  setError(null)
                }}
                placeholder="如：老王、测试助手"
                className="w-full h-[34px] px-2.5 rounded-[6px] border border-[#E5E5E5] bg-white text-[13px] focus:outline-none focus:border-[#07C160]"
              />
            </div>

            <div>
              <label htmlFor="new-contact-endpoint" className="block text-[12px] text-[#6E6E70] mb-1">
                底层服务 *
              </label>
              <select
                id="new-contact-endpoint"
                value={endpointId}
                onChange={(e) => {
                  if (e.target.value === '__add_api__') {
                    onClose()
                    onOpenAddApi?.()
                    return
                  }
                  setEndpointId(e.target.value)
                }}
                className="w-full h-[34px] px-2.5 rounded-[6px] border border-[#E5E5E5] bg-white text-[13px] focus:outline-none focus:border-[#07C160]"
              >
                {cliEndpoints.length > 0 && (
                  <optgroup label="本机工具（随本机账号）">
                    {cliEndpoints.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {formatEndpointSelectOption(ep, healthById.get(ep.id))}
                      </option>
                    ))}
                  </optgroup>
                )}
                {cloudApiEndpoints.length > 0 && (
                  <optgroup label="API 服务（按量计费）">
                    {cloudApiEndpoints.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {formatEndpointSelectOption(ep)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {localModelEndpoints.length > 0 && (
                  <optgroup label="本地模型">
                    {localModelEndpoints.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {formatEndpointSelectOption(ep)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {onOpenAddApi && (
                  <option value="__add_api__">+ 配置新的 API 服务…</option>
                )}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="new-contact-group" className="block text-[12px] text-[#6E6E70] mb-1">
              所属分组
            </label>
            <select
              id="new-contact-group"
              value={groupId ?? '__ungrouped__'}
              onChange={(e) =>
                setGroupId(e.target.value === '__ungrouped__' ? null : e.target.value)
              }
              className="w-full h-[34px] px-2.5 rounded-[6px] border border-[#E5E5E5] bg-white text-[13px] focus:outline-none focus:border-[#07C160]"
            >
              <option value="__ungrouped__">未分组</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="new-contact-instructions" className="block text-[12px] text-[#6E6E70] mb-1">
              角色人设（一句话说明分工）
            </label>
            <textarea
              id="new-contact-instructions"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              rows={2}
              placeholder="例如：你是一位严谨的代码审查员，专注找出边界问题与逻辑漏洞。"
              className="w-full p-2.5 rounded-[6px] border border-[#E5E5E5] bg-white text-[13px] focus:outline-none focus:border-[#07C160]"
            />
          </div>

          <div>
            <label htmlFor="new-contact-memory" className="block text-[12px] text-[#6E6E70] mb-1">
              初始独立记忆（可选，留空即可）
            </label>
            <textarea
              id="new-contact-memory"
              value={initialMemory}
              onChange={(e) => setInitialMemory(e.target.value)}
              rows={2}
              placeholder="该角色私有的长期偏好或约定…"
              className="w-full p-2.5 rounded-[6px] border border-[#E5E5E5] bg-white text-[12.5px] focus:outline-none focus:border-[#07C160]"
            />
          </div>
        </div>

        {error && <p className="mt-3 text-[12px] text-[#D93025]">{error}</p>}

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
          >
            {submitting ? '创建中…' : '完成添加'}
          </button>
        </div>
      </form>
    </div>
  )
}

/* ============================================================================
 * 2. Create Project Group Modal (1:1 WeChat two-column member picker + dir bind)
 * ========================================================================== */
export function CreateProjectGroupModal({
  client,
  groups,
  contacts,
  endpoints,
  preferRemoteProtocol,
  onClose,
  onSubmit,
}: {
  client: YxinClient
  groups: readonly ContactGroup[]
  contacts: readonly ContactView[]
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  preferRemoteProtocol: boolean
  onClose: () => void
  onSubmit: (input: { title: string; memberIds: Id[]; pickId: Id }) => Promise<string | null>
}) {
  const [title, setTitle] = useState('')
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<Id[]>([])
  const [pickedDir, setPickedDir] = useState<{ pickId: Id; displayPath: string } | null>(null)
  const [pickingDir, setPickingDir] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const endpointById = useMemo(() => new Map(endpoints.map((e) => [e.id, e])), [endpoints])
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts])

  const trimmed = query.trim().toLowerCase()
  const sections = useMemo(() => {
    const out: { key: string; label: string; items: ContactView[] }[] = []
    for (const g of groups) {
      const items = contacts.filter(
        (c) =>
          c.groupId === g.id &&
          (!trimmed || c.displayName.toLowerCase().includes(trimmed) || g.name.toLowerCase().includes(trimmed)),
      )
      if (items.length > 0) out.push({ key: g.id, label: g.name, items })
    }
    const ungrouped = contacts.filter(
      (c) =>
        c.groupId === null &&
        (!trimmed || c.displayName.toLowerCase().includes(trimmed)),
    )
    if (ungrouped.length > 0) out.push({ key: '__ungrouped__', label: '未分组', items: ungrouped })
    return out
  }, [contacts, groups, trimmed])

  const toggleMember = (id: Id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
    setError(null)
  }

  const handlePickDir = async () => {
    setPickingDir(true)
    setError(null)
    const res = await client.directory.pick({})
    setPickingDir(false)
    if (res.ok) {
      setPickedDir({ pickId: res.data.pickId, displayPath: res.data.displayPath })
    } else if (res.error.code !== ErrorCode.INVALID) {
      setError(formatErrorCode(res.error.code, res.error.message))
    }
  }

  const handleSubmit = async () => {
    if (!title.trim()) {
      setError('请输入项目群聊名称')
      return
    }
    if (!pickedDir) {
      setError('请先绑定一个本地项目目录')
      return
    }
    if (selectedIds.length === 0) {
      setError('请至少选择 1 位 AI 成员进群')
      return
    }
    setSubmitting(true)
    setError(null)
    const err = await onSubmit({
      title: title.trim(),
      memberIds: selectedIds,
      pickId: pickedDir.pickId,
    })
    setSubmitting(false)
    if (err) {
      setError(err)
      return
    }
    onClose()
  }

  return (
    <div
      role="dialog"
      aria-label="发起项目群聊"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[580px] max-w-full rounded-[12px] overflow-hidden flex flex-col"
        style={{ maxHeight: '86vh' }}
      >
        <div className="px-5 py-3.5 border-b border-[#EFEFEF] flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-[#111111]">发起项目群聊</h2>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={onClose}
            className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Two-column WeChat member picker */}
        <div className="grid grid-cols-2 h-[330px] border-b border-[#EFEFEF]">
          {/* Left: search + grouped contacts */}
          <div className="border-r border-[#EFEFEF] flex flex-col min-h-0">
            <div className="p-3 pb-2">
              <div className="flex items-center gap-1.5 h-[28px] px-2 rounded-[6px] bg-[#F5F5F6] border border-[#EAEAEA]">
                <SearchIcon size={13} className="text-[#9E9E9E]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索联系人"
                  className="flex-1 min-w-0 bg-transparent text-[12px] focus:outline-none"
                />
              </div>
            </div>

            <div className="wx-scroll flex-1 px-2 pb-2">
              {sections.map((section) => (
                <div key={section.key} className="mb-2">
                  <div className="px-2 py-1 text-[11px] font-medium text-[#8C8C8C]">
                    {section.label}
                  </div>
                  {section.items.map((c) => {
                    const checked = selectedIds.includes(c.id)
                    const ep = endpointById.get(c.endpointId)
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleMember(c.id)}
                        className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[6px] hover:bg-[#F2F2F3] text-left cursor-pointer"
                      >
                        <span
                          className="w-[16px] h-[16px] rounded-full border flex items-center justify-center shrink-0"
                          style={
                            checked
                              ? { backgroundColor: '#07C160', borderColor: '#07C160', color: '#FFFFFF' }
                              : { borderColor: '#CCCCCC' }
                          }
                        >
                          {checked && <CheckIcon size={10} />}
                        </span>
                        <ContactAvatar
                          contactId={c.id}
                          displayName={c.displayName}
                          avatarAssetId={c.avatarAssetId}
                          size={28}
                          radius={5}
                          preferRemoteProtocol={preferRemoteProtocol}
                        />
                        <span className="flex-1 min-w-0 truncate text-[13px] text-[#191919]">
                          {c.displayName}
                        </span>
                        <span className="text-[11px] text-[#9E9E9E] shrink-0">
                          {ep ? formatContactListEngineLabel(ep) : ''}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))}
              {sections.length === 0 && (
                <div className="py-8 text-center text-[12px] text-[#9E9E9E]">暂无可选联系人</div>
              )}
            </div>
          </div>

          {/* Right: group settings + selected list */}
          <div className="flex flex-col min-h-0 p-3.5 bg-[#FAFAFB]">
            <div className="space-y-2.5 mb-3">
              <div>
                <label htmlFor="group-title-input" className="block text-[12px] text-[#6E6E70] mb-1">
                  群聊名称 *
                </label>
                <input
                  id="group-title-input"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value)
                    setError(null)
                  }}
                  placeholder="例如：支付模块重构群"
                  className="w-full h-[32px] px-2.5 rounded-[6px] bg-white border border-[#E5E5E5] text-[13px] focus:outline-none focus:border-[#07C160]"
                />
              </div>

              <div>
                <div className="text-[12px] text-[#6E6E70] mb-1">绑定本地项目目录 *</div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={pickingDir}
                    onClick={() => void handlePickDir()}
                    className="inline-flex items-center gap-1.5 px-2.5 h-[30px] rounded-[6px] bg-white border border-[#D8D8DA] hover:bg-[#F2F2F3] text-[12px] text-[#191919] cursor-pointer shrink-0"
                  >
                    <FolderIcon size={14} />
                    {pickingDir ? '选择中…' : pickedDir ? '重新选择' : '选择项目目录'}
                  </button>
                  <span className="text-[12px] text-[#555555] truncate font-mono">
                    {pickedDir ? pickedDir.displayPath : '未选择'}
                  </span>
                </div>
              </div>
            </div>

            <div className="text-[12px] text-[#7A7A7D] mb-1.5">
              已选成员（{selectedIds.length}）
            </div>
            <div className="wx-scroll flex-1 space-y-1">
              {selectedIds.map((id) => {
                const c = contactById.get(id)
                if (!c) return null
                return (
                  <div
                    key={id}
                    className="flex items-center justify-between px-2 py-1 rounded-[6px] bg-white border border-[#EFEFEF]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <ContactAvatar
                        contactId={c.id}
                        displayName={c.displayName}
                        avatarAssetId={c.avatarAssetId}
                        size={24}
                        radius={4}
                        preferRemoteProtocol={preferRemoteProtocol}
                      />
                      <span className="text-[12.5px] text-[#191919] truncate">{c.displayName}</span>
                    </div>
                    <button
                      type="button"
                      aria-label={`移除 ${c.displayName}`}
                      onClick={() => toggleMember(id)}
                      className="p-0.5 text-[#9E9E9E] hover:text-[#333333] cursor-pointer"
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>
                )
              })}
              {selectedIds.length === 0 && (
                <div className="py-6 text-center text-[12px] text-[#A5A4A8]">
                  请从左侧勾选要加入群聊的 AI 成员
                </div>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="px-5 pt-2.5 text-[12px] text-[#D93025]">{error}</div>
        )}

        <div className="px-5 py-3 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleSubmit()}
            className="px-4 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
          >
            {submitting ? '创建中…' : '创建项目群'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 3. Delete Group Impact Confirmation Modal
 * ========================================================================== */
export function DeleteGroupModal({
  group,
  memberCount,
  onClose,
  onConfirm,
}: {
  group: ContactGroup
  memberCount: number
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)

  return (
    <div
      role="dialog"
      aria-label="确认删除分组"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[380px] max-w-full rounded-[12px] p-5"
      >
        <h2 className="text-[15px] font-semibold text-[#111111]">
          {memberCount > 0 ? `删除分组“${group.name}”` : `删除空分组“${group.name}”`}
        </h2>
        <p className="mt-2.5 text-[13px] text-[#555555] leading-[1.6]">
          {memberCount > 0 ? (
            <>
              该分组内 <strong className="text-[#111111]">{memberCount} 位联系人</strong>
              不会被删除，将自动移入「未分组」，聊天记录与记忆不会丢失。
            </>
          ) : (
            '删除后不可恢复，确定要删除这个空分组吗？'
          )}
        </p>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              await onConfirm()
              setBusy(false)
            }}
            className="px-4 py-1.5 rounded-[6px] bg-[#FA5151] hover:bg-[#E04343] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
          >
            {busy ? '删除中…' : '确认删除'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 4. Add Contact To Existing Project Group Modal
 * ========================================================================== */
export function AddToGroupModal({
  contact,
  projectChats,
  onClose,
  onSelectChat,
  onCreateNewGroup,
}: {
  contact: ContactView
  projectChats: readonly ChatSummary[]
  onClose: () => void
  onSelectChat: (chatId: Id) => Promise<void>
  onCreateNewGroup: () => void
}) {
  const [busyId, setBusyId] = useState<Id | null>(null)

  return (
    <div
      role="dialog"
      aria-label="拉进项目群"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[360px] max-w-full rounded-[12px] p-5"
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-semibold text-[#111111]">
            邀请「{contact.displayName}」进群
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="wx-scroll max-h-[240px] space-y-1.5">
          {projectChats.map((item) => {
            const alreadyIn = item.avatarMemberIds.includes(contact.id)
            return (
              <button
                key={item.chat.id}
                type="button"
                disabled={alreadyIn || busyId !== null}
                onClick={async () => {
                  setBusyId(item.chat.id)
                  await onSelectChat(item.chat.id)
                  setBusyId(null)
                }}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] border border-[#EFEFEF] text-left hover:bg-[#F5F5F6] disabled:opacity-55 disabled:cursor-default cursor-pointer"
              >
                <span className="text-[13px] font-medium text-[#191919] truncate">
                  {item.chat.title}
                </span>
                <span className="text-[11.5px] text-[#8C8C8C] shrink-0 ml-2">
                  {alreadyIn ? '已在群内' : busyId === item.chat.id ? '加入中…' : '邀请'}
                </span>
              </button>
            )
          })}
          {projectChats.length === 0 && (
            <p className="py-5 text-center text-[12.5px] text-[#9E9E9E]">还没有项目群聊</p>
          )}
        </div>

        <div className="mt-4 pt-3 border-t border-[#EFEFEF] flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              onClose()
              onCreateNewGroup()
            }}
            className="text-[12.5px] text-[#07C160] hover:underline font-medium cursor-pointer"
          >
            + 新建项目群聊
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-[6px] bg-[#EFEFEF] text-[12.5px] text-[#333333] cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 5. Generic Confirm Modal (Archive contact, Remove member, etc.)
 * ========================================================================== */
export function ConfirmActionModal({
  title,
  description,
  confirmLabel,
  danger = false,
  onClose,
  onConfirm,
}: {
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)

  return (
    <div
      role="dialog"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[380px] max-w-full rounded-[12px] p-5"
      >
        <h2 className="text-[15px] font-semibold text-[#111111]">{title}</h2>
        <p className="mt-2.5 text-[13px] text-[#555555] leading-[1.6]">{description}</p>
        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              await onConfirm()
              setBusy(false)
            }}
            className="px-4 py-1.5 rounded-[6px] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: danger ? '#FA5151' : '#07C160' }}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 6. WeChat Native-style Restricted Create-File Confirmation Dialog
 *    (Used strictly for Mock/Browser Preview host confirmation simulation;
 *     live Electron mode delegates directly to main process native dialog.)
 * ========================================================================== */
export function WriteConfirmDialog({
  request,
  onDecision,
}: {
  request: MockWriteConfirmRequest
  onDecision: (allow: boolean) => void
}) {
  const [previewExpanded, setPreviewExpanded] = useState(true)

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="允许创建 1 个新文件"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
    >
      <div
        className="wx-popover max-w-full rounded-[12px] p-5"
        style={{ width: 'var(--wx-confirm-width)' }}
      >
        <div className="flex items-center gap-2.5">
          <span className="w-[34px] h-[34px] rounded-[8px] bg-[#EDF9F2] text-[#07C160] flex items-center justify-center shrink-0">
            <FilePlusIcon size={18} />
          </span>
          <div>
            <h2 className="text-[15px] font-semibold text-[#111111]">允许创建 1 个新文件？</h2>
            <p className="text-[11.5px] text-[#888888]">来自项目群「{request.chatTitle}」</p>
          </div>
        </div>

        {/* Structured verification card */}
        <div
          className="mt-4 space-y-2 text-[12.5px]"
          style={{
            backgroundColor: 'var(--wx-confirm-card-bg)',
            padding: 'var(--wx-confirm-card-padding)',
            borderRadius: 'var(--wx-confirm-card-radius)',
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <span className="text-[#7A7A7D] shrink-0">执行成员</span>
            <span className="text-[#191919] font-medium text-right">
              {request.targetContactName}（{request.providerLabel}）
            </span>
          </div>
          <div className="flex items-start justify-between gap-3">
            <span className="text-[#7A7A7D] shrink-0">项目目录</span>
            <span className="text-[#191919] font-mono text-right break-all">
              {request.displayPath}
            </span>
          </div>
          <div className="flex items-start justify-between gap-3">
            <span className="text-[#7A7A7D] shrink-0">
              {request.files && request.files.length > 1 ? '目标文件' : '新建文件'}
            </span>
            <span className="text-[#111111] font-mono font-semibold text-right break-all">
              {request.files && request.files.length > 1
                ? request.files.map((f) => `${f.op === 'create' ? '新建' : '修改'} ${f.path}`).join('、')
                : request.createPath}
            </span>
          </div>
          <div className="flex items-start justify-between gap-3">
            <span className="text-[#7A7A7D] shrink-0">权限范围</span>
            <span className="text-[#06994C] font-medium text-right">
              {request.files && request.files.length > 1
                ? `仅本次变更这 ${request.files.length} 个文本文件`
                : '仅本次新建这 1 个文本文件'}
            </span>
          </div>
        </div>

        {/* Collapsible content / request preview */}
        {request.previewText && (
          <div className="mt-3 rounded-[8px] border border-[#EFEFEF] bg-[#FAFAFB] overflow-hidden">
            <button
              type="button"
              onClick={() => setPreviewExpanded((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-[12px] text-[#6E6E70] hover:bg-[#F2F2F3] cursor-pointer"
            >
              <span>本次创建说明与内容预览</span>
              {previewExpanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
            </button>
            {previewExpanded && (
              <div className="px-3 pb-2.5 max-h-[110px] overflow-y-auto text-[12px] text-[#333333] leading-[1.55] whitespace-pre-wrap break-words font-mono border-t border-[#EFEFEF] pt-2">
                {request.previewText}
              </div>
            )}
          </div>
        )}

        <p className="mt-3 text-[12px] text-[#7A7A7D] leading-[1.55]">
          不会修改或删除已有文件，不执行终端命令。用量和费用以服务方显示为准。
        </p>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => onDecision(false)}
            className="px-4 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
          >
            拒绝
          </button>
          <button
            type="button"
            onClick={() => onDecision(true)}
            className="px-4 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13px] font-medium cursor-pointer"
          >
            仅本次允许
          </button>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 7. Empty Workspace & Phase 2 Placeholders
 * ========================================================================== */
export function EmptyWorkspaceView({
  platform = 'darwin',
  endpoints,
  health,
  onOpenServiceSettings,
  onOpenCreateGroup,
}: {
  platform?: Platform
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  health: readonly EndpointHealth[]
  onOpenServiceSettings: () => void
  onOpenCreateGroup: () => void
}) {
  const healthById = new Map(health.map((h) => [h.endpointId, h]))
  const anyReady = endpoints.some((ep) => isEndpointUsable(ep, healthById.get(ep.id)))

  return (
    <main
      aria-label="主工作区"
      className="flex-1 min-w-0 flex flex-col"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      <header
        className="window-drag shrink-0"
        style={{
          height: 'var(--wx-header-height)',
          paddingRight: platform === 'win32' ? 120 : 0,
        }}
      />
      <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
        <WeChatWatermark size={84} />
        <p className="mt-4 text-[13px] text-[#9E9E9E]">
          点击左上角「+」发起项目群聊，或在通讯录中添加第一位 AI 联系人
        </p>

        {!anyReady && endpoints.length > 0 ? (
          <div className="mt-6 w-[360px] max-w-full rounded-[10px] border border-[#EAEAEA] bg-white p-4 text-left">
            <div className="text-[13.5px] font-semibold text-[#191919]">
              先检查一下本机 AI 服务
            </div>
            <p className="mt-1.5 text-[12.5px] text-[#6E6E70] leading-[1.6]">
              先安装并登录 Codex、Antigravity 或 Claude Code 中的任一服务，再检测连接。Y信不会保存您的账号密码。
            </p>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenServiceSettings}
                className="px-3.5 py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12.5px] font-medium cursor-pointer"
              >
                查看并检测服务
              </button>
              <button
                type="button"
                onClick={onOpenCreateGroup}
                className="px-3.5 py-1.5 rounded-[6px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[12.5px] text-[#333333] cursor-pointer"
              >
                先逛逛建群
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  )
}

export function Phase2PlaceholderView({
  platform = 'darwin',
  kind,
  listWidth,
}: {
  platform?: Platform
  kind: 'favorites' | 'discover'
  listWidth: number
}) {
  const title = kind === 'favorites' ? '收藏' : '发现'
  const description =
    kind === 'favorites'
      ? '收藏功能即将开放，方便你保存常用的提示词与代码规范。'
      : '发现页即将开放，方便你管理技能与协作模板。'

  return (
    <>
      <section
        aria-label={title}
        className="flex flex-col shrink-0 border-r select-none"
        style={{
          width: listWidth,
          maxWidth: 'var(--wx-list-limit)',
          backgroundColor: 'var(--wx-list-bg)',
          borderColor: 'var(--wx-list-border)',
        }}
      >
        <header
          className="window-drag shrink-0 flex items-center px-[14px] text-[14px] font-semibold text-[#191919]"
          style={{ height: 'var(--wx-header-height)' }}
        >
          {title}
        </header>
        <div className="flex-1 flex items-center justify-center px-5 text-center text-[12px] text-[#9E9E9E]">
          即将开放
        </div>
      </section>

      <main
        aria-label={`${title}占位页`}
        className="flex-1 min-w-0 flex flex-col"
        style={{ backgroundColor: 'var(--wx-chat-bg)' }}
      >
        <header
          className="window-drag shrink-0 border-b border-[#EFEFEF]"
          style={{
            height: 'var(--wx-header-height)',
            paddingRight: platform === 'win32' ? 120 : 0,
          }}
        />
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <WeChatWatermark size={76} />
          <h2 className="mt-4 text-[15px] font-semibold text-[#444444]">{title}</h2>
          <p className="mt-2 max-w-[340px] text-[13px] text-[#8C8C8C] leading-[1.6]">
            {description}
          </p>
        </div>
      </main>
    </>
  )
}
