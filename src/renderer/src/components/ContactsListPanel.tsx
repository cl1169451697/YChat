import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ContactGroup,
  ContactView,
  ContactViewV3,
  EndpointView,
  EndpointViewV3,
  Id,
} from '@shared/contracts'
import {
  formatContactListEngineLabel,
  getEndpointLabel,
  normalizeGroupNameKey,
  validateGroupName,
} from '@renderer/lib/format'
import { ContactAvatar } from './Avatar'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  MoreHorizontalIcon,
  PlusCircleIcon,
  PlusIcon,
  SearchIcon,
} from './Icons'

type ContactsListPanelProps = {
  width: number
  groups: readonly ContactGroup[]
  contacts: readonly (ContactViewV3 | ContactView)[]
  endpoints: readonly (EndpointViewV3 | EndpointView)[]
  selectedContactId: Id | null
  searchQuery: string
  onSearchChange: (q: string) => void
  searchInputRef: React.RefObject<HTMLInputElement | null>
  preferRemoteProtocol: boolean
  onSelectContact: (contactId: Id) => void
  onCreateGroup: (name: string, sortKey: number) => Promise<string | null>
  onRenameGroup: (group: ContactGroup, nextName: string) => Promise<string | null>
  onReorderGroups: (group: ContactGroup, direction: 'up' | 'down') => Promise<void>
  onDropGroupBefore: (draggedGroupId: Id, targetGroupId: Id) => Promise<void>
  onMoveContactToGroup: (contact: ContactView, targetGroupId: Id | null) => Promise<void>
  onRequestDeleteGroup: (group: ContactGroup, memberCount: number) => void
  onOpenCreateContact: (preset?: { groupId?: Id | null; endpointId?: Id; cloneHint?: boolean }) => void
  onOpenAddApi?: () => void
}

export function ContactsListPanel({
  width,
  groups,
  contacts,
  endpoints,
  selectedContactId,
  searchQuery,
  onSearchChange,
  searchInputRef,
  preferRemoteProtocol,
  onSelectContact,
  onCreateGroup,
  onRenameGroup,
  onReorderGroups,
  onDropGroupBefore,
  onMoveContactToGroup,
  onRequestDeleteGroup,
  onOpenCreateContact,
  onOpenAddApi,
}: ContactsListPanelProps) {
  const [plusOpen, setPlusOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [creatingGroup, setCreatingGroup] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [newGroupError, setNewGroupError] = useState<string | null>(null)
  const [menuGroupId, setMenuGroupId] = useState<Id | null>(null)
  const [renamingGroupId, setRenamingGroupId] = useState<Id | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [draggedContactId, setDraggedContactId] = useState<Id | null>(null)
  const [draggedGroupId, setDraggedGroupId] = useState<Id | null>(null)
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null)

  const plusRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (plusRef.current && !plusRef.current.contains(e.target as Node)) {
        setPlusOpen(false)
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuGroupId(null)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusOpen(false)
        setMenuGroupId(null)
        setCreatingGroup(false)
        setRenamingGroupId(null)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const endpointById = useMemo(
    () => new Map(endpoints.map((ep) => [ep.id, ep])),
    [endpoints],
  )
  const groupById = useMemo(
    () => new Map(groups.map((g) => [g.id, g])),
    [groups],
  )
  const existingKeys = useMemo(
    () => new Set(groups.map((g) => g.nameKey)),
    [groups],
  )

  const trimmed = searchQuery.trim().toLowerCase()
  const filteredContacts = useMemo(() => {
    if (!trimmed) return contacts
    return contacts.filter((c) => {
      if (c.displayName.toLowerCase().includes(trimmed)) return true
      const ep = endpointById.get(c.endpointId)
      if (ep && getEndpointLabel(ep).toLowerCase().includes(trimmed)) return true
      const grp = c.groupId ? groupById.get(c.groupId) : undefined
      if (grp && grp.name.toLowerCase().includes(trimmed)) return true
      if (!c.groupId && '未分组'.includes(trimmed)) return true
      return false
    })
  }, [contacts, endpointById, groupById, trimmed])

  const contactsByGroup = useMemo(() => {
    const map = new Map<string, ContactView[]>()
    for (const c of filteredContacts) {
      const key = c.groupId ?? '__ungrouped__'
      const list = map.get(key)
      if (list) list.push(c)
      else map.set(key, [c])
    }
    return map
  }, [filteredContacts])

  const totalCountByGroup = useMemo(() => {
    const map = new Map<string, number>()
    for (const c of contacts) {
      const key = c.groupId ?? '__ungrouped__'
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return map
  }, [contacts])

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleCreateGroupSubmit = async () => {
    const validationErr = validateGroupName(newGroupName, existingKeys)
    if (validationErr) {
      setNewGroupError(validationErr)
      return
    }
    const maxSort = groups.reduce((acc, g) => Math.max(acc, g.sortKey), 0)
    const err = await onCreateGroup(newGroupName.trim(), maxSort + 1024)
    if (err) {
      setNewGroupError(err)
      return
    }
    setNewGroupName('')
    setNewGroupError(null)
    setCreatingGroup(false)
  }

  const handleRenameSubmit = async (group: ContactGroup) => {
    const otherKeys = new Set(
      groups.filter((g) => g.id !== group.id).map((g) => g.nameKey),
    )
    const validationErr = validateGroupName(renameValue, otherKeys)
    if (validationErr) {
      setRenameError(validationErr)
      return
    }
    if (normalizeGroupNameKey(renameValue) === group.nameKey && renameValue.trim() === group.name) {
      setRenamingGroupId(null)
      setRenameError(null)
      return
    }
    const err = await onRenameGroup(group, renameValue.trim())
    if (err) {
      setRenameError(err)
      return
    }
    setRenamingGroupId(null)
    setRenameError(null)
  }

  const renderContactRow = (contact: ContactViewV3 | ContactView) => {
    const isSelected = contact.id === selectedContactId
    const ep = endpointById.get(contact.endpointId)
    const removed = 'endpointRemoved' in contact && contact.endpointRemoved
    const engineName = removed
      ? '需重选服务'
      : ep
        ? formatContactListEngineLabel(ep)
        : ''

    return (
      <button
        key={contact.id}
        type="button"
        draggable
        onDragStart={() => {
          setDraggedContactId(contact.id)
          setDraggedGroupId(null)
        }}
        onDragEnd={() => {
          setDraggedContactId(null)
          setDropTargetKey(null)
        }}
        onClick={() => onSelectContact(contact.id)}
        className="w-full flex items-center gap-[10px] px-[12px] text-left transition-colors cursor-pointer"
        style={{
          height: 'var(--wx-contact-height)',
          backgroundColor: isSelected ? 'var(--wx-list-selected)' : 'transparent',
        }}
        onMouseEnter={(e) => {
          if (!isSelected) e.currentTarget.style.backgroundColor = 'var(--wx-list-hover)'
        }}
        onMouseLeave={(e) => {
          if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent'
        }}
      >
        <ContactAvatar
          contactId={contact.id}
          displayName={contact.displayName}
          avatarAssetId={contact.avatarAssetId}
          size={34}
          radius={6}
          preferRemoteProtocol={preferRemoteProtocol}
        />
        <span
          className="flex-1 min-w-0 truncate text-[13px] font-medium"
          style={{
            color: isSelected ? 'var(--wx-list-selected-text)' : 'var(--wx-text-primary)',
          }}
        >
          {contact.displayName}
        </span>
        {engineName && (
          <span
            className="shrink-0 text-[11px] truncate max-w-[96px]"
            style={{
              color: isSelected
                ? 'var(--wx-list-selected-meta)'
                : removed
                  ? '#B26A00'
                  : 'var(--wx-engine-label)',
            }}
          >
            {engineName}
          </span>
        )}
      </button>
    )
  }

  const ungroupedContacts = contactsByGroup.get('__ungrouped__') ?? []
  const ungroupedCollapsed = collapsed.has('__ungrouped__')

  return (
    <section
      aria-label="通讯录列表"
      className="flex flex-col shrink-0 border-r select-none"
      style={{
        width,
        maxWidth: 'var(--wx-list-limit)',
        backgroundColor: 'var(--wx-list-bg)',
        borderColor: 'var(--wx-list-border)',
      }}
    >
      {/* Top 52px search + '+' header */}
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
            placeholder="搜索联系人或分组"
            aria-label="搜索联系人或分组"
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
            title="新建联系人或分组"
            aria-label="新建联系人或分组"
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
              aria-label="通讯录新建菜单"
              className="wx-popover absolute right-0 top-[32px] z-40 w-[164px] rounded-[8px] py-1.5 text-[13px] text-[#191919]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusOpen(false)
                  setCreatingGroup(true)
                  setNewGroupError(null)
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-[#F2F2F3] cursor-pointer"
              >
                新建联系人分组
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
                  onOpenCreateContact({ cloneHint: true })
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

      <div className="wx-scroll flex-1">
        {/* Top pinned "+ 新建分组" action row (44px) */}
        <div className="border-b border-[#E7E7E7]">
          {creatingGroup ? (
            <div className="px-[12px] py-2 bg-[#FAFAFB]">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  value={newGroupName}
                  onChange={(e) => {
                    setNewGroupName(e.target.value)
                    setNewGroupError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateGroupSubmit()
                    if (e.key === 'Escape') {
                      setCreatingGroup(false)
                      setNewGroupError(null)
                    }
                  }}
                  placeholder="输入分组名（如：研发组）"
                  aria-label="新分组名称"
                  className="flex-1 min-w-0 h-[28px] px-2 rounded-[6px] bg-white border border-[#D8D8DA] text-[12.5px] focus:outline-none focus:border-[#07C160]"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateGroupSubmit()}
                  className="px-2.5 h-[28px] rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12px] font-medium cursor-pointer shrink-0"
                >
                  确定
                </button>
              </div>
              {newGroupError && (
                <p className="mt-1 text-[11px] text-[#D93025]">{newGroupError}</p>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setCreatingGroup(true)
                setNewGroupError(null)
              }}
              className="w-full flex items-center gap-[10px] px-[12px] text-left hover:bg-[#EAEAEB] transition-colors cursor-pointer"
              style={{ height: 'var(--wx-new-group-height)' }}
            >
              <span
                className="flex items-center justify-center rounded-[6px] bg-[#E5E5E7] text-[#555555]"
                style={{ width: 30, height: 30 }}
              >
                <PlusIcon size={15} />
              </span>
              <span className="text-[13px] font-medium text-[#191919]">新建分组</span>
            </button>
          )}
        </div>

        {/* Custom ContactGroup sections */}
        {groups.map((group, groupIndex) => {
          const members = contactsByGroup.get(group.id) ?? []
          const totalCount = totalCountByGroup.get(group.id) ?? 0
          const isCollapsed = collapsed.has(group.id) && !trimmed
          const isDropTarget = dropTargetKey === group.id
          const isRenaming = renamingGroupId === group.id

          return (
            <div
              key={group.id}
              onDragOver={(e) => {
                if (draggedContactId || (draggedGroupId && draggedGroupId !== group.id)) {
                  e.preventDefault()
                  setDropTargetKey(group.id)
                }
              }}
              onDragLeave={() => {
                if (dropTargetKey === group.id) setDropTargetKey(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setDropTargetKey(null)
                if (draggedContactId) {
                  const target = contacts.find((c) => c.id === draggedContactId)
                  if (target && target.groupId !== group.id) {
                    void onMoveContactToGroup(target, group.id)
                  }
                  setDraggedContactId(null)
                } else if (draggedGroupId && draggedGroupId !== group.id) {
                  void onDropGroupBefore(draggedGroupId, group.id)
                  setDraggedGroupId(null)
                }
              }}
              style={{
                borderTop: isDropTarget && draggedGroupId ? '2px solid #07C160' : undefined,
                outline: isDropTarget && draggedContactId ? '1.5px dashed #07C160' : undefined,
                outlineOffset: -2,
              }}
            >
              {/* Group header (32px) */}
              <div
                draggable={!isRenaming}
                onDragStart={() => {
                  setDraggedGroupId(group.id)
                  setDraggedContactId(null)
                }}
                onDragEnd={() => {
                  setDraggedGroupId(null)
                  setDropTargetKey(null)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenuGroupId(group.id)
                }}
                className="group/row relative flex items-center justify-between px-[12px]"
                style={{
                  height: 'var(--wx-group-height)',
                  backgroundColor: 'var(--wx-group-bg)',
                  color: 'var(--wx-group-text)',
                }}
              >
                {isRenaming ? (
                  <div className="flex-1 flex items-center gap-1 py-0.5">
                    <input
                      type="text"
                      autoFocus
                      value={renameValue}
                      onChange={(e) => {
                        setRenameValue(e.target.value)
                        setRenameError(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleRenameSubmit(group)
                        if (e.key === 'Escape') {
                          setRenamingGroupId(null)
                          setRenameError(null)
                        }
                      }}
                      aria-label="重命名分组"
                      className="flex-1 min-w-0 h-[22px] px-1.5 rounded-[4px] bg-white border border-[#07C160] text-[12px] text-[#191919] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleRenameSubmit(group)}
                      className="text-[11px] font-medium text-[#07C160] px-1 cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => toggleCollapse(group.id)}
                    className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-[12px] cursor-pointer"
                  >
                    {isCollapsed ? (
                      <ChevronRightIcon size={12} className="shrink-0 text-[#8C8C8F]" />
                    ) : (
                      <ChevronDownIcon size={12} className="shrink-0 text-[#8C8C8F]" />
                    )}
                    <span className="truncate font-medium">{group.name}</span>
                    <span className="text-[11px] text-[#9A9A9E] shrink-0">({totalCount})</span>
                  </button>
                )}

                {!isRenaming && (
                  <button
                    type="button"
                    aria-label={`${group.name} 分组操作`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setMenuGroupId(menuGroupId === group.id ? null : group.id)
                    }}
                    className="opacity-0 group-hover/row:opacity-100 focus:opacity-100 p-1 rounded-[4px] hover:bg-black/[0.06] text-[#7A7A7D] cursor-pointer transition-opacity"
                  >
                    <MoreHorizontalIcon size={14} />
                  </button>
                )}

                {menuGroupId === group.id && (
                  <div
                    ref={menuRef}
                    role="menu"
                    className="wx-popover absolute right-[8px] top-[30px] z-40 w-[144px] rounded-[8px] py-1 text-[12.5px] text-[#191919]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuGroupId(null)
                        setRenamingGroupId(group.id)
                        setRenameValue(group.name)
                        setRenameError(null)
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
                    >
                      重命名分组
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuGroupId(null)
                        onOpenCreateContact({ groupId: group.id })
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
                    >
                      在此分组新建角色
                    </button>
                    {groupIndex > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuGroupId(null)
                          void onReorderGroups(group, 'up')
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
                      >
                        上移分组
                      </button>
                    )}
                    {groupIndex < groups.length - 1 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuGroupId(null)
                          void onReorderGroups(group, 'down')
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-[#F2F2F3] cursor-pointer"
                      >
                        下移分组
                      </button>
                    )}
                    <div className="my-1 border-t border-[#EFEFEF]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuGroupId(null)
                        onRequestDeleteGroup(group, totalCount)
                      }}
                      className="w-full text-left px-3 py-1.5 text-[#D93025] hover:bg-[#FFF1F0] cursor-pointer"
                    >
                      删除分组
                    </button>
                  </div>
                )}
              </div>

              {isRenaming && renameError && (
                <div className="px-[12px] py-1 text-[11px] text-[#D93025] bg-[#FFF1F0]">
                  {renameError}
                </div>
              )}

              {!isCollapsed && (
                <div>
                  {members.length > 0 ? (
                    members.map(renderContactRow)
                  ) : !trimmed ? (
                    <div className="px-[12px] py-2.5 text-[11.5px] text-[#9E9E9E]">
                      暂无联系人，可拖入或点击右侧菜单新建
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )
        })}

        {/* Virtual "未分组" section (always at bottom, accepts drops) */}
        <div
          onDragOver={(e) => {
            if (draggedContactId) {
              e.preventDefault()
              setDropTargetKey('__ungrouped__')
            }
          }}
          onDragLeave={() => {
            if (dropTargetKey === '__ungrouped__') setDropTargetKey(null)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDropTargetKey(null)
            if (draggedContactId) {
              const target = contacts.find((c) => c.id === draggedContactId)
              if (target && target.groupId !== null) {
                void onMoveContactToGroup(target, null)
              }
              setDraggedContactId(null)
            }
          }}
          style={{
            outline: dropTargetKey === '__ungrouped__' ? '1.5px dashed #07C160' : undefined,
            outlineOffset: -2,
          }}
        >
          <div
            className="flex items-center px-[12px]"
            style={{
              height: 'var(--wx-group-height)',
              backgroundColor: 'var(--wx-group-bg)',
              color: 'var(--wx-group-text)',
            }}
          >
            <button
              type="button"
              onClick={() => toggleCollapse('__ungrouped__')}
              className="flex-1 flex items-center gap-1.5 text-left text-[12px] cursor-pointer"
            >
              {ungroupedCollapsed && !trimmed ? (
                <ChevronRightIcon size={12} className="shrink-0 text-[#8C8C8F]" />
              ) : (
                <ChevronDownIcon size={12} className="shrink-0 text-[#8C8C8F]" />
              )}
              <span className="font-medium">未分组</span>
              <span className="text-[11px] text-[#9A9A9E]">
                ({totalCountByGroup.get('__ungrouped__') ?? 0})
              </span>
            </button>
          </div>
          {(!ungroupedCollapsed || trimmed) && (
            <div>
              {ungroupedContacts.length > 0 ? (
                ungroupedContacts.map(renderContactRow)
              ) : !trimmed ? (
                <div className="px-[12px] py-2.5 text-[11.5px] text-[#9E9E9E]">
                  未归入分组的联系人将显示在这里
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
