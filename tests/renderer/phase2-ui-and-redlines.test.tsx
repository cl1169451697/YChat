// @vitest-environment jsdom
import { act, StrictMode, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ErrorCode,
  MEMORY_PHRASES,
  attachmentUrl,
  parseAttachmentUrl,
  type EventV2,
} from '@shared/contracts'
import { AttachmentVisual } from '@renderer/components/AttachmentVisual'
import { ChatListPanel } from '@renderer/components/ChatListPanel'
import { ChatWorkspace } from '@renderer/components/ChatWorkspace'
import { ContactDetailCard } from '@renderer/components/ContactDetailCard'
import { GroupSettingsDrawer } from '@renderer/components/GroupSettingsDrawer'
import { CreateContactModal } from '@renderer/components/Modals'
import { NavRail } from '@renderer/components/NavRail'
import {
  AnnouncementModal,
  DiffViewerModal,
  RollbackConfirmModal,
  RollbackDriftModal,
  VerifyStopModal,
} from '@renderer/components/Phase2Modals'
import {
  formatDriftReason,
  formatErrorCode,
  getEndpointHealthPresentation,
} from '@renderer/lib/format'
import { MOCK_PRESET_AVATARS, MockYxinClient } from '@renderer/lib/mock-yxin-client'
import { applyRunEventToTimeline } from '@renderer/lib/timeline-sync'

const CHAT_DEMO_ID = '00000000-0000-4000-8000-000000000001'
const CHAT_BLOCKED_ID = '00000000-0000-4000-8000-000000000201'
const CHAT_DOCS_ID = '00000000-0000-4000-8000-000000000301'
const WS_WEB_ID = '00000000-0000-4000-8000-000000000202'
const CONTACT_LAO_ZHANG = '00000000-0000-4000-8000-000000000031'
const CONTACT_XIAO_LIN = '00000000-0000-4000-8000-000000000032'
const EP_CLAUDE_ID = '00000000-0000-4000-8000-000000000013'

const PHASE2_FORBIDDEN_JARGON = [
  'Worktree',
  'Git Branch',
  'ContextPack',
  'JSON-RPC',
  'app-server',
  'SQLite',
  'Outbox',
  'stdio',
  'BASE_CHANGED',
  'memory.conflict-',
  'stop_unverified',
  'reconciling',
  'sha256',
  'expectedRev',
]

function assertZeroJargon(html: string, context: string) {
  for (const term of PHASE2_FORBIDDEN_JARGON) {
    expect(html.toLowerCase(), `${context} must not leak "${term}"`).not.toContain(
      term.toLowerCase(),
    )
  }
}

async function mount(node: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  onTestFinished(async () => {
    await act(async () => root.unmount())
    el.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  await act(async () => root.render(node))
  return el
}

function button(el: HTMLElement, label: string) {
  const target = [...el.querySelectorAll('button')].find(b =>
    b.getAttribute('aria-label') === label || b.textContent.trim() === label)
  if (!target) throw Error('Missing button ' + label)
  return target
}

async function workspaceView(client: MockYxinClient, demo: 'group-files' | null = null) {
  const result = await client.snapshot({ chatId: CHAT_DEMO_ID })
  if (!result.ok || !result.data.timeline) throw Error('No demo timeline')
  const initial = result.data
  const openContact = vi.fn()
  const refresh = vi.fn()
  function Parent() {
    const [snapshot, setSnapshot] = useState(initial)
    return <ChatWorkspace client={client} timeline={snapshot.timeline!}
      chatSummary={snapshot.chats.find(c => c.chat.id === CHAT_DEMO_ID)}
      contacts={snapshot.contacts} groups={snapshot.groups} endpoints={snapshot.endpoints} health={snapshot.health}
      resolveMember={id => snapshot.contacts.find(c => c.id === id) ?? { displayName: '群成员', avatarAssetId: null }}
      preferRemoteProtocol={false} bannerNotice={null} onDismissBanner={() => {}}
      sending={false} awaitingWriteConfirm={false} onSend={async () => true}
      onCancelRun={async () => {}} onRevealDirectory={async () => {}}
      onUpdateProjectGroup={async () => null} onRequestRemoveMember={() => {}}
      onOpenContactCard={openContact} onOpenServiceSettings={() => {}} onShowToast={() => {}}
      initialDemo={demo} onRefreshTimeline={async () => {
        refresh()
        const next = await client.snapshot({ chatId: CHAT_DEMO_ID })
        if (next.ok) setSnapshot(next.data)
      }} />
  }
  return { el: await mount(<Parent />), refresh, openContact }
}

describe('Phase 2 12 Red Lines & C1–C7 visual/contract verification', () => {
  it('enforces Red Line 9 & 11: execution trace defaults to collapsed 1-line pill, white DiffSummary card renders cleanly, zero dark terminal', async () => {
    const client = new MockYxinClient()
    const snap = await client.snapshot({ chatId: CHAT_DEMO_ID })
    expect(snap.ok).toBe(true)
    if (!snap.ok || !snap.data.timeline) return

    const summary = snap.data.chats.find((c) => c.chat.id === CHAT_DEMO_ID)
    const resolveMember = (id: string) => {
      const c = snap.data.contacts.find((x) => x.id === id)
      return c
        ? { displayName: c.displayName, avatarAssetId: c.avatarAssetId }
        : { displayName: '已移除联系人', avatarAssetId: null }
    }

    const html = renderToStaticMarkup(
      <ChatWorkspace
        client={client}
        timeline={snap.data.timeline}
        chatSummary={summary}
        contacts={snap.data.contacts}
        groups={snap.data.groups}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        resolveMember={resolveMember}
        preferRemoteProtocol={false}
        bannerNotice={null}
        onDismissBanner={() => {}}
        sending={false}
        awaitingWriteConfirm={false}
        onSend={async () => true}
        onCancelRun={async () => {}}
        onRevealDirectory={async () => {}}
        onUpdateProjectGroup={async () => null}
        onRequestRemoveMember={() => {}}
        onOpenContactCard={() => {}}
        onOpenServiceSettings={() => {}}
        onShowToast={() => {}}
      />,
    )

    // 42px dual-slot banner with announcement + unread red dot
    expect(html).toContain('…/demo')
    expect(html).toContain('只读就绪')
    expect(html).toContain('群公告：')
    expect(html).toContain('有未读群公告')

    // Red Line 9: execution trace defaults to strictly collapsed 1-line pill (step panel NOT expanded)
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('展开过程 ▾')
    expect(html).not.toContain('执行过程步骤')

    // Image bubble + WeChat white file card
    expect(html).toContain('ui-flow-draft.png')
    expect(html).toContain('limit-spec.md')
    expect(html).toContain('存为群文件')

    // WeChat white DiffSummary card (Red Line 11)
    expect(html).toContain('已更新 2 个文件')
    expect(html).toContain('+18')
    expect(html).toContain('-4')
    expect(html).toContain('查看改动')
    expect(html).toContain('撤回本次改动')

    // Local-rule MemorySuggestion light strip (Red Line 12)
    expect(html).toContain('默认简短回答')
    expect(html).toContain('记住')
    expect(html).toContain('改一下')
    expect(html).toContain('忽略')

    // Composer toolbar has image & file buttons, zero Phase 3 dead buttons
    expect(html).toContain('选择图片')
    expect(html).toContain('选择文件')

    assertZeroJargon(html, 'ChatWorkspace main view')
  })

  it('hides right announcement slot when unset and shows [群公告] red prefix in chat list when unread', async () => {
    const client = new MockYxinClient()
    const snapBlocked = await client.snapshot({ chatId: CHAT_BLOCKED_ID })
    expect(snapBlocked.ok).toBe(true)
    if (!snapBlocked.ok || !snapBlocked.data.timeline) return

    const workspaceHtml = renderToStaticMarkup(
      <ChatWorkspace
        client={client}
        timeline={snapBlocked.data.timeline}
        chatSummary={snapBlocked.data.chats.find((c) => c.chat.id === CHAT_BLOCKED_ID)}
        contacts={snapBlocked.data.contacts}
        groups={snapBlocked.data.groups}
        endpoints={snapBlocked.data.endpoints}
        health={snapBlocked.data.health}
        resolveMember={(id) => {
          const c = snapBlocked.data.contacts.find((x) => x.id === id)
          return c
            ? { displayName: c.displayName, avatarAssetId: c.avatarAssetId }
            : { displayName: '已移除联系人', avatarAssetId: null }
        }}
        preferRemoteProtocol={false}
        bannerNotice={null}
        onDismissBanner={() => {}}
        sending={false}
        awaitingWriteConfirm={false}
        onSend={async () => true}
        onCancelRun={async () => {}}
        onRevealDirectory={async () => {}}
        onUpdateProjectGroup={async () => null}
        onRequestRemoveMember={() => {}}
        onOpenContactCard={() => {}}
        onOpenServiceSettings={() => {}}
        onShowToast={() => {}}
      />,
    )

    // No announcement set -> right slot must not render placeholder
    expect(workspaceHtml).not.toContain('查看群公告')
    expect(workspaceHtml).not.toContain('暂无群公告')

    // ChatListPanel renders [群公告] red prefix for unread announcement and [停止待核实] with higher priority
    const listHtml = renderToStaticMarkup(
      <ChatListPanel
        width={240}
        chats={snapBlocked.data.chats}
        selectedChatId={CHAT_BLOCKED_ID}
        searchQuery=""
        onSearchChange={() => {}}
        searchInputRef={{ current: null }}
        onSelectChat={() => {}}
        resolveMember={() => ({ displayName: '成员', avatarAssetId: null })}
        preferRemoteProtocol={false}
        onOpenCreateGroup={() => {}}
        onOpenCreateContact={() => {}}
        onOpenCloneContact={() => {}}
      />,
    )
    expect(listHtml).toContain('[群公告]')
    expect(listHtml).toContain('[停止待核实]')
  })

  it('loads existing announcement content once when an inline callback updates its own parent', async () => {
    const client = new MockYxinClient()
    const read = vi.spyOn(client.announcement, 'read')
    const refresh = vi.fn()
    function Parent() {
      const [count, setCount] = useState(0)
      return <div data-count={count}><AnnouncementModal client={client} chatId={CHAT_DEMO_ID}
        unreadRev={1} onClose={() => {}} onShowToast={() => {}} onUpdated={async seenRev => {
          refresh(seenRev)
          if (count < 4) setCount(count + 1)
        }} /></div>
    }
    const el = await mount(<StrictMode><Parent /></StrictMode>)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith({ chatId: CHAT_DEMO_ID })
    expect(refresh).toHaveBeenCalledExactlyOnceWith(1)
    expect(el.querySelector('[data-count="1"]')).toBeTruthy()
    expect(el.textContent).toContain('代码一律使用 TypeScript 严格模式')
    await act(async () => button(el, '编辑').click())
    await act(async () => button(el, '发布并同步').click())
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenLastCalledWith(2)
    expect(read).toHaveBeenCalledTimes(2)
    expect(button(el, '编辑').disabled).toBe(false)
  })

  it('marks the visible announcement once, then reopens the already-read content without a second receipt', async () => {
    const client = new MockYxinClient()
    const read = vi.spyOn(client.announcement, 'read')
    const { el, refresh } = await workspaceView(client)
    await act(async () => button(el, '查看群公告').click())
    expect(read.mock.calls).toEqual([[{ chatId: CHAT_DEMO_ID }], [{ chatId: CHAT_DEMO_ID, seenRev: 1 }]])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(el.querySelector('[aria-label="有未读群公告"]')).toBeNull()
    await act(async () => button(el, '关闭群公告').click())
    read.mockClear()
    await act(async () => button(el, '查看群公告').click())
    expect(read.mock.calls).toEqual([[{ chatId: CHAT_DEMO_ID }]])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(button(el, '编辑').disabled).toBe(false)
    read.mockClear()
    await act(async () => button(el, '编辑').click())
    await act(async () => button(el, '发布并同步').click())
    expect(read.mock.calls).toEqual([[{ chatId: CHAT_DEMO_ID }], [{ chatId: CHAT_DEMO_ID, seenRev: 2 }]])
    expect(el.querySelector('[aria-label="有未读群公告"]')).toBeNull()
  })

  it.each(['message', 'group'] as const)('quotes a %s image from its lightbox into the composer', async source => {
    const client = new MockYxinClient()
    const preview = vi.spyOn(client.asset, 'preview')
    const { el } = await workspaceView(client, source === 'group' ? 'group-files' : null)
    const image = source === 'message' ? button(el, '查看图片 ui-flow-draft.png')
      : [...el.querySelectorAll('button')].find(b => b.textContent.includes('ui-flow-draft.png'))!
    await act(async () => image.click())
    preview.mockClear()
    await act(async () => button(el, '引用给成员').click())
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ kind: source, variant: 'thumb', chatId: CHAT_DEMO_ID }))
    expect(button(el, '移除附件 ui-flow-draft.png')).toBeTruthy()
    expect(el.textContent).not.toContain('引用给成员')
  })

  it('retains a clickable memory receipt after the accepted suggestion disappears from the snapshot', async () => {
    const client = new MockYxinClient()
    const { el, openContact, refresh } = await workspaceView(client)
    vi.useFakeTimers()
    await act(async () => button(el, '记住').click())
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(el.querySelector('[aria-label="记忆建议"]')).toBeNull()
    expect(el.textContent).toContain('已写入')
    await act(async () => button(el, '查看 >').click())
    expect(openContact).toHaveBeenCalledExactlyOnceWith(CONTACT_LAO_ZHANG)
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(el.textContent).not.toContain('已写入')
  })

  it('supports C2 announcement read watermark, update, 4 KiB guard, and REV_CONFLICT', async () => {
    const client = new MockYxinClient()
    const before = await client.snapshot({})
    expect(before.ok).toBe(true)
    if (!before.ok) return
    expect(before.data.chats.find((c) => c.chat.id === CHAT_DEMO_ID)?.hasUnreadAnnouncement).toBe(true)

    const read1 = await client.announcement.read({ chatId: CHAT_DEMO_ID })
    expect(read1.ok).toBe(true)
    if (!read1.ok) return
    expect(read1.data.rev).toBe(1)

    // Advance read watermark with seenRev
    const seen = await client.announcement.read({ chatId: CHAT_DEMO_ID, seenRev: read1.data.rev })
    expect(seen.ok).toBe(true)
    const afterRead = await client.snapshot({})
    if (afterRead.ok) {
      expect(afterRead.data.chats.find((c) => c.chat.id === CHAT_DEMO_ID)?.hasUnreadAnnouncement).toBe(false)
    }

    // Concurrent edit causes REV_CONFLICT
    client.bumpAnnouncementRevForTest(CHAT_DEMO_ID, '并发更新后的公告')
    const conflict = await client.announcement.update({
      chatId: CHAT_DEMO_ID,
      expectedChatRev: read1.data.chatRev,
      expectedRev: read1.data.rev,
      content: '旧草稿',
    })
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) expect(conflict.error.code).toBe(ErrorCode.REV_CONFLICT)

    // Refresh & update succeeds; clearing increments rev and hides preview
    const read2 = await client.announcement.read({ chatId: CHAT_DEMO_ID })
    expect(read2.ok).toBe(true)
    if (!read2.ok) return

    const overLimit = await client.announcement.update({
      chatId: CHAT_DEMO_ID,
      expectedChatRev: read2.data.chatRev,
      expectedRev: read2.data.rev,
      content: 'x'.repeat(4097),
    })
    expect(overLimit.ok).toBe(false)
    if (!overLimit.ok) expect(overLimit.error.code).toBe(ErrorCode.INVALID)

    const cleared = await client.announcement.update({
      chatId: CHAT_DEMO_ID,
      expectedChatRev: read2.data.chatRev,
      expectedRev: read2.data.rev,
      content: '',
    })
    expect(cleared.ok).toBe(true)
    if (cleared.ok) {
      expect(cleared.data.rev).toBe(read2.data.rev + 1)
      expect(cleared.data.content).toBe('')
    }

    const modalHtml = renderToStaticMarkup(
      <AnnouncementModal
        client={client}
        chatId={CHAT_DEMO_ID}
        onClose={() => {}}
        onUpdated={async () => {}}
        onShowToast={() => {}}
      />,
    )
    expect(modalHtml).toContain('群公告会自动同步给群内 AI 作为项目背景，但不会自动授权修改文件')
    assertZeroJargon(modalHtml, 'AnnouncementModal')
  })

  it('supports C1/C3 controlled attachment URLs, picking, previewing, zero-mention group file archive, and drawer sub-panel (Red Line 10)', async () => {
    const previewUuid = '00000000-0000-4000-8000-000000000999'
    const thumbUrl = attachmentUrl(previewUuid, 'thumb')
    expect(thumbUrl).toBe(`yxin-asset://attachment-thumb/${previewUuid}`)
    expect(parseAttachmentUrl(thumbUrl)).toEqual({ variant: 'thumb', previewId: previewUuid })

    const remoteImgHtml = renderToStaticMarkup(
      <AttachmentVisual
        previewId={previewUuid}
        variant="thumb"
        alt="样例图"
        preferRemoteProtocol
      />,
    )
    expect(remoteImgHtml).toContain(thumbUrl)

    const client = new MockYxinClient({ streamDelayMs: 5 })
    const pickedImg = await client.asset.pick({ chatId: CHAT_DEMO_ID, kind: 'image' })
    expect(pickedImg.ok).toBe(true)
    if (!pickedImg.ok) return

    const previewImg = await client.asset.preview({
      chatId: CHAT_DEMO_ID,
      kind: 'picked',
      pickId: pickedImg.data.pickId,
      variant: 'thumb',
    })
    expect(previewImg.ok).toBe(true)

    // Send attachments-only in project group without @mention -> auto-archives to group files with zero runs
    const snapBefore = await client.snapshot({ chatId: CHAT_DEMO_ID })
    expect(snapBefore.ok).toBe(true)
    if (!snapBefore.ok || !snapBefore.data.timeline) return

    const sent = await client.message.send({
      chatId: CHAT_DEMO_ID,
      clientMsgId: '00000000-0000-4000-8000-000000009101',
      parts: [],
      attachments: [{ kind: 'picked', pickId: pickedImg.data.pickId }],
      expectedRev: snapBefore.data.timeline.chat.rev,
    })
    expect(sent.ok).toBe(true)
    if (sent.ok) {
      expect(sent.data.targets).toHaveLength(0)
    }

    const filesRes = await client.groupFile.list({ chatId: CHAT_DEMO_ID, filter: 'all' })
    expect(filesRes.ok).toBe(true)
    if (!filesRes.ok) return
    expect(filesRes.data.total).toBe(3)

    // Remove a group file record
    const targetFile = filesRes.data.items[0]!
    const removed = await client.groupFile.apply({
      chatId: CHAT_DEMO_ID,
      op: 'remove',
      groupFileId: targetFile.id,
      expectedRev: targetFile.rev,
    })
    expect(removed.ok).toBe(true)
    if (removed.ok) expect(removed.data.removed).toBe(true)

    // Red Line 10: Group Files renders strictly inside 280px GroupSettingsDrawer
    const drawerHtml = renderToStaticMarkup(
      <GroupSettingsDrawer
        open
        initialSubView="files"
        client={client}
        chat={snapBefore.data.timeline.chat}
        workspace={snapBefore.data.timeline.workspace}
        announcementPreview="项目规范"
        hasUnreadAnnouncement={false}
        groupFileCount={2}
        activeMembers={snapBefore.data.contacts.slice(0, 2)}
        allContacts={snapBefore.data.contacts}
        preferRemoteProtocol={false}
        onClose={() => {}}
        onUpdateProjectGroup={async () => null}
        onRequestRemoveMember={() => {}}
        onOpenContactCard={() => {}}
        onOpenAnnouncement={() => {}}
        onPreviewGroupFile={() => {}}
        onQuoteGroupFile={() => {}}
        onUploadFileToChat={async () => {}}
        onGroupFilesChanged={async () => {}}
        onShowToast={() => {}}
      />,
    )
    expect(drawerHtml).toContain('群文件')
    expect(drawerHtml).toContain('这里收纳本群聊中分享的图片与资料，不直接对应项目代码目录')
    assertZeroJargon(drawerHtml, 'GroupSettingsDrawer files sub-panel')
  })

  it('supports C4 execution event projection & lazy run.getTrace pagination', async () => {
    const client = new MockYxinClient()
    const snap = await client.snapshot({ chatId: CHAT_DEMO_ID })
    expect(snap.ok).toBe(true)
    if (!snap.ok || !snap.data.timeline) return

    const msgWithTrace = snap.data.timeline.messages.find((m) => m.executionSummary !== null)!
    const dispatch = snap.data.timeline.dispatches.find((d) => d.replyId === msgWithTrace.id)!
    const run = snap.data.timeline.runs.find((r) => r.dispatchId === dispatch.id)!

    const trace = await client.run.getTrace({
      chatId: CHAT_DEMO_ID,
      runId: run.id,
      generation: run.generation,
      afterStep: 0,
      expectedRev: msgWithTrace.executionSummary!.rev,
    })
    expect(trace.ok).toBe(true)
    if (trace.ok) {
      expect(trace.data.steps.length).toBe(3)
      expect(trace.data.next).toBeNull()
    }

    // In-place merge of chat.changed(reason='execution')
    const execEvent: EventV2 = {
      v: 1,
      chatId: CHAT_DEMO_ID,
      eventSeq: snap.data.timeline.throughEventSeq + 1,
      at: Date.now(),
      runId: null,
      generation: null,
      sourceSeq: null,
      kind: 'chat.changed',
      payload: {
        reason: 'execution',
        rev: snap.data.timeline.chat.rev,
        replyId: msgWithTrace.id,
        executionSummary: {
          totalSteps: 4,
          state: 'succeeded',
          rev: msgWithTrace.executionSummary!.rev + 1,
          activeLabel: null,
          doneSummary: '已查看 3 个文件，完成 1 项检查',
          hasFailure: false,
        },
      },
    }
    const outcome = applyRunEventToTimeline(
      snap.data.timeline,
      snap.data.timeline.throughEventSeq,
      execEvent,
    )
    expect(outcome.status).toBe('applied')
    if (outcome.status === 'applied') {
      const updated = outcome.timeline.messages.find((m) => m.id === msgWithTrace.id)
      expect(updated?.executionSummary?.totalSteps).toBe(4)
      expect(updated?.executionSummary?.doneSummary).toBe('已查看 3 个文件，完成 1 项检查')
    }
  })

  it('supports C5 Diff lazy detail, clean rollback, and drift-protected rollback with light read-only modals (Red Line 11)', async () => {
    const client = new MockYxinClient()
    const snap = await client.snapshot({ chatId: CHAT_DEMO_ID })
    expect(snap.ok).toBe(true)
    if (!snap.ok || !snap.data.timeline) return
    const diff = snap.data.timeline.messages.find((m) => m.diffSummary !== null)!.diffSummary!

    // Lazy detail per file index
    const detail0 = await client.diff.getDetail({
      chatId: CHAT_DEMO_ID,
      runId: diff.runId,
      generation: diff.generation,
      diffId: diff.id,
      expectedRev: diff.rev,
      expectedBindingRev: diff.bindingRev,
      index: 0,
      offset: 0,
    })
    expect(detail0.ok).toBe(true)
    if (detail0.ok) {
      expect(detail0.data.hunks.length).toBeGreaterThan(0)
      expect(detail0.data.isBinary).toBe(false)
    }

    // Light read-only DiffViewerModal (no textarea/editor, no Git commit/push)
    const diffModalHtml = renderToStaticMarkup(
      <DiffViewerModal
        client={client}
        chatId={CHAT_DEMO_ID}
        diff={diff}
        onClose={() => {}}
        onRequestRollback={() => {}}
        onShowToast={() => {}}
      />,
    )
    expect(diffModalHtml).toContain('改动详情')
    expect(diffModalHtml).toContain('仅展示本次回复改动（只读）')
    expect(diffModalHtml).not.toContain('<textarea')
    expect(diffModalHtml).not.toContain('contenteditable')
    assertZeroJargon(diffModalHtml, 'DiffViewerModal')

    // Preflight + verified rollback succeeds cleanly
    const checkOk = await client.diff.checkRollback({
      chatId: CHAT_DEMO_ID,
      runId: diff.runId,
      generation: diff.generation,
      diffId: diff.id,
      expectedRev: diff.rev,
      expectedBindingRev: diff.bindingRev,
    })
    expect(checkOk.ok).toBe(true)
    if (!checkOk.ok || !checkOk.data.canRollback) return

    const confirmHtml = renderToStaticMarkup(
      <RollbackConfirmModal
        authorName="老张"
        diff={diff}
        affectedFiles={checkOk.data.affectedFiles}
        busy={false}
        onClose={() => {}}
        onConfirm={async () => {}}
      />,
    )
    expect(confirmHtml).toContain('确认撤回本次改动？')
    expect(confirmHtml).toContain('src/limit.ts')
    assertZeroJargon(confirmHtml, 'RollbackConfirmModal')

    const rolled = await client.diff.rollback({
      chatId: CHAT_DEMO_ID,
      runId: diff.runId,
      generation: diff.generation,
      diffId: diff.id,
      expectedRev: diff.rev,
      expectedBindingRev: diff.bindingRev,
      checkId: checkOk.data.checkId,
    })
    expect(rolled.ok).toBe(true)
    if (rolled.ok) expect(rolled.data.state).toBe('rolled_back')

    // Drifted diff in Chat 3 refuses rollback safely
    const snapDocs = await client.snapshot({ chatId: CHAT_DOCS_ID })
    expect(snapDocs.ok).toBe(true)
    if (!snapDocs.ok || !snapDocs.data.timeline) return
    const docsDiff = snapDocs.data.timeline.messages.find((m) => m.diffSummary !== null)!.diffSummary!

    const checkDrifted = await client.diff.checkRollback({
      chatId: CHAT_DOCS_ID,
      runId: docsDiff.runId,
      generation: docsDiff.generation,
      diffId: docsDiff.id,
      expectedRev: docsDiff.rev,
      expectedBindingRev: docsDiff.bindingRev,
    })
    expect(checkDrifted.ok).toBe(true)
    if (checkDrifted.ok) {
      expect(checkDrifted.data.canRollback).toBe(false)
      if (!checkDrifted.data.canRollback) {
        expect(checkDrifted.data.driftedFiles[0]?.reason).toBe('changed')
        expect(formatDriftReason('changed')).toBe('已被外部修改')
        const driftHtml = renderToStaticMarkup(
          <RollbackDriftModal
            diff={docsDiff}
            driftedFiles={checkDrifted.data.driftedFiles}
            workspaceId={snapDocs.data.timeline.workspace?.id ?? null}
            displayPath={snapDocs.data.timeline.workspace?.displayPath ?? null}
            onRevealDirectory={async () => {}}
            onClose={() => {}}
          />,
        )
        expect(driftHtml).toContain('无法自动撤回：文件在之后被修改过')
        expect(driftHtml).toContain('docs/onboarding.md')
        expect(driftHtml).not.toContain('强制覆盖')
        assertZeroJargon(driftHtml, 'RollbackDriftModal')
      }
    }
  })

  it('supports C6 memory suggestion accept/dismiss & contact card dual-version external conflict resolution (Red Line 12)', async () => {
    const client = new MockYxinClient()
    const snap = await client.snapshot({ chatId: CHAT_DEMO_ID })
    expect(snap.ok).toBe(true)
    if (!snap.ok || !snap.data.timeline) return

    const suggestion = snap.data.timeline.messages.find((m) => m.suggestion !== null)!.suggestion!

    // Accepting with alternate fixed phrase appends to memory.md
    const accepted = await client.contacts.decideSuggestion({
      contactId: suggestion.contactId,
      suggestionId: suggestion.id,
      expectedRev: suggestion.rev,
      expectedPersonaRev: suggestion.personaRev,
      action: 'remember',
      editedContent: MEMORY_PHRASES.brief[1],
    })
    expect(accepted.ok).toBe(true)
    if (accepted.ok) expect(accepted.data.status).toBe('accepted')

    const memAfter = await client.contacts.readMemory({ contactId: CONTACT_LAO_ZHANG })
    expect(memAfter.ok).toBe(true)
    if (memAfter.ok) {
      expect(memAfter.data.memory).toContain(MEMORY_PHRASES.brief[1])
    }

    // Seeded external-edit conflict on 小林
    const conflictRead = await client.contacts.readMemory({ contactId: CONTACT_XIAO_LIN })
    expect(conflictRead.ok).toBe(true)
    if (!conflictRead.ok || !conflictRead.data.conflict) return
    expect(conflictRead.data.conflict.externalContent).toContain('金额字段必须以整数分存储')

    // Resolve via manual merge clears conflict and increments rev
    const resolved = await client.contacts.resolveMemoryConflict({
      contactId: CONTACT_XIAO_LIN,
      conflictId: conflictRead.data.conflict.conflictId,
      expectedRev: conflictRead.data.rev,
      choice: 'merge',
      memory: '# 合并后的审查清单\n- 金额字段必须以整数分存储',
    })
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.data.remaining).toBe(false)
      expect(resolved.data.rev).toBe(conflictRead.data.rev + 1)
    }

    const afterResolve = await client.contacts.readMemory({ contactId: CONTACT_XIAO_LIN })
    expect(afterResolve.ok).toBe(true)
    if (afterResolve.ok) expect(afterResolve.data.conflict).toBeNull()

    // ContactDetailCard renders cleanly without jargon
    const cardHtml = renderToStaticMarkup(
      <ContactDetailCard
        client={client}
        contact={snap.data.contacts.find((c) => c.id === CONTACT_XIAO_LIN)!}
        groups={snap.data.groups}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        presetAvatars={MOCK_PRESET_AVATARS}
        preferRemoteProtocol={false}
        onUpdateContact={async () => null}
        onStartDm={async () => {}}
        onAddToGroup={() => {}}
        onCloneContact={() => {}}
        onArchiveContact={() => {}}
        onShowToast={() => {}}
      />,
    )
    expect(cardHtml).toContain('Claude Code（未安装）')
    assertZeroJargon(cardHtml, 'ContactDetailCard')
  })

  it('supports C7 stop_unverified inspect/recheck/alive-refusal and safe unlock flow', async () => {
    const client = new MockYxinClient()

    // 1. Inspect returns target but canConfirm=false
    const inspect = await client.workspace.inspectBlock({
      chatId: CHAT_BLOCKED_ID,
      workspaceId: WS_WEB_ID,
      expectedBindingRev: 1,
      mode: 'inspect',
    })
    expect(inspect.ok).toBe(true)
    if (!inspect.ok || !inspect.data.target) return
    expect(inspect.data.blocked).toBe(true)
    expect(inspect.data.canConfirm).toBe(false)

    // 2. When backend detects process still alive, recheck refuses canConfirm
    client.setBlockProcessStateForTest(WS_WEB_ID, 'alive')
    const aliveCheck = await client.workspace.inspectBlock({
      chatId: CHAT_BLOCKED_ID,
      workspaceId: WS_WEB_ID,
      expectedBindingRev: 1,
      mode: 'recheck',
      ...inspect.data.target,
    })
    expect(aliveCheck.ok).toBe(true)
    if (aliveCheck.ok) {
      expect(aliveCheck.data.processState).toBe('alive')
      expect(aliveCheck.data.canConfirm).toBe(false)
    }

    // 3. Once process exited, recheck grants reviewId and verifyStop unlocks workspace to idle
    client.setBlockProcessStateForTest(WS_WEB_ID, 'exited')
    const readyCheck = await client.workspace.inspectBlock({
      chatId: CHAT_BLOCKED_ID,
      workspaceId: WS_WEB_ID,
      expectedBindingRev: 1,
      mode: 'recheck',
      ...inspect.data.target,
    })
    expect(readyCheck.ok).toBe(true)
    if (!readyCheck.ok || !readyCheck.data.canConfirm) return

    const unlocked = await client.run.verifyStop({
      chatId: CHAT_BLOCKED_ID,
      ...readyCheck.data.target,
      workspaceId: WS_WEB_ID,
      expectedBindingRev: 1,
      reviewId: readyCheck.data.reviewId,
    })
    expect(unlocked.ok).toBe(true)
    if (unlocked.ok) {
      expect(unlocked.data.state).toBe('cancelled')
      expect(unlocked.data.lockState).toBe('idle')
    }

    const snapAfter = await client.snapshot({ chatId: CHAT_BLOCKED_ID })
    expect(snapAfter.ok).toBe(true)
    if (snapAfter.ok && snapAfter.data.timeline) {
      expect(snapAfter.data.timeline.workspace?.lockState).toBe('idle')
      expect(snapAfter.data.timeline.runs[0]?.manuallyReviewed).toBe(true)
    }

    // VerifyStopModal renders zero engineering jargon
    const verifyHtml = renderToStaticMarkup(
      <VerifyStopModal
        client={client}
        chatId={CHAT_BLOCKED_ID}
        workspaceId={WS_WEB_ID}
        displayPath="…/web-app"
        bindingRev={1}
        onClose={() => {}}
        onRevealDirectory={async () => {}}
        onUnlocked={async () => {}}
        onShowToast={() => {}}
      />,
    )
    expect(verifyHtml).toContain('核实目录状态并恢复写入')
    expect(verifyHtml).toContain('我已确认上次任务已结束，恢复该目录写入')
    assertZeroJargon(verifyHtml, 'VerifyStopModal')
  })

  it('supports Claude Code honestly across service popover, contact creation, and NOT_INSTALLED state without blocking Codex/Antigravity', async () => {
    const client = new MockYxinClient()
    const snap = await client.snapshot({})
    expect(snap.ok).toBe(true)
    if (!snap.ok) return

    const claudeEp = snap.data.endpoints.find((e) => e.provider === 'claude-code')
    expect(claudeEp).toBeDefined()
    const claudeHealth = snap.data.health.find((h) => h.endpointId === EP_CLAUDE_ID)
    expect(claudeHealth?.probeIssue).toBe('NOT_INSTALLED')

    const pres = getEndpointHealthPresentation(claudeEp!, claudeHealth)
    expect(pres.badge).toBe('未安装')
    expect(pres.tone).toBe('muted')
    expect(pres.ready).toBe(false)
    expect(pres.notInstalled).toBe(true)

    const railHtml = renderToStaticMarkup(
      <NavRail
        activeTab="chats"
        onSelectTab={() => {}}
        totalUnread={0}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        chats={snap.data.chats}
        checkingEndpointIds={new Set()}
        onCheckEndpoint={async () => {}}
        onJumpToChat={() => {}}
        servicePopoverOpen
        onToggleServicePopover={() => {}}
      />,
    )
    expect(railHtml).toContain('Codex')
    expect(railHtml).toContain('Antigravity')
    expect(railHtml).toContain('Claude Code')
    expect(railHtml).toContain('未安装')
    expect(railHtml).toContain('安装指引')
    expect(railHtml).not.toContain('Phase 3')
    expect(railHtml).not.toContain('存在未就绪本机服务') // Codex & Antigravity are ready
    assertZeroJargon(railHtml, 'NavRail with Claude Code')

    const createHtml = renderToStaticMarkup(
      <CreateContactModal
        client={client}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        groups={snap.data.groups}
        presetAvatars={MOCK_PRESET_AVATARS}
        onClose={() => {}}
        onSubmit={async () => null}
      />,
    )
    expect(createHtml).toContain('Claude Code（未安装）')
    assertZeroJargon(createHtml, 'CreateContactModal with Claude Code')

    // All Phase 2 error codes map to plain Chinese with zero developer jargon
    for (const code of Object.values(ErrorCode)) {
      assertZeroJargon(formatErrorCode(code), `formatErrorCode(${code})`)
    }
  })
})
