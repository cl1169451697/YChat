import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ErrorCode } from '@shared/contracts'
import App from '@renderer/App'
import { ChatWorkspace } from '@renderer/components/ChatWorkspace'
import { ContactDetailCard } from '@renderer/components/ContactDetailCard'
import { ContactsListPanel } from '@renderer/components/ContactsListPanel'
import {
  CreateProjectGroupModal,
  DeleteGroupModal,
  EmptyWorkspaceView,
  Phase2PlaceholderView,
  WriteConfirmDialog,
} from '@renderer/components/Modals'
import { NavRail } from '@renderer/components/NavRail'
import { formatErrorCode, getEndpointHealthPresentation } from '@renderer/lib/format'
import { MOCK_PRESET_AVATARS, MockYxinClient } from '@renderer/lib/mock-yxin-client'

function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectFiles(full))
    else if (/\.(ts|tsx|css|html)$/.test(name)) out.push(full)
  }
  return out
}

const FORBIDDEN_JARGON = [
  'Worktree',
  'Git Branch',
  'ContextPack',
  'JSON-RPC',
  'app-server',
  'SQLite',
  'Outbox',
  'stdio',
]

describe('renderer security & Red Line compliance', () => {
  it('contains zero dangerouslySetInnerHTML or direct Node/Electron API access under src/renderer', () => {
    const rendererRoot = resolve(process.cwd(), 'src/renderer')
    const files = collectFiles(rendererRoot)
    expect(files.length).toBeGreaterThan(8)

    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      expect(content, `${file} must not use dangerouslySetInnerHTML`).not.toContain(
        'dangerouslySetInnerHTML',
      )
      expect(content, `${file} must not import electron directly`).not.toMatch(
        /from\s+['"]electron['"]/,
      )
      expect(content, `${file} must not import node:* builtins`).not.toMatch(
        /from\s+['"]node:/,
      )
    }
  })

  it('maps all 18 ErrorCodes and EndpointHealth states to plain Chinese with zero developer jargon', () => {
    for (const code of Object.values(ErrorCode)) {
      const text = formatErrorCode(code)
      expect(text.length).toBeGreaterThan(4)
      for (const word of FORBIDDEN_JARGON) {
        expect(text.toLowerCase()).not.toContain(word.toLowerCase())
      }
    }

    const ep = {
      id: '00000000-0000-4000-8000-000000000011',
      provider: 'codex' as const,
      model: 'default',
      configRev: 1,
    }
    const unknownPres = getEndpointHealthPresentation(ep, {
      endpointId: ep.id,
      configRev: 1,
      checkedAt: null,
      version: null,
      cli: 'unknown',
      auth: 'unknown',
      protocol: 'unknown',
      capabilities: [],
    })
    // Red Line 6: unknown MUST NEVER report ready
    expect(unknownPres.ready).toBe(false)
    expect(unknownPres.badge).toBe('未检测')
    const connected = getEndpointHealthPresentation(ep, {
      endpointId: ep.id, configRev: 1, checkedAt: Date.now(), version: null,
      cli: 'present', auth: 'verified', protocol: 'ok', capabilities: ['read'],
    })
    expect(connected.ready).toBe(true)
    expect(connected.description).not.toMatch(/会员额度|免费/)
    expect(connected.description).toContain('以服务方显示为准')
  })
})

describe('SSR render smoke checks for all core views (F1–F4)', () => {
  it('renders chat workspace with quote, green write note, and @ mention picker with duplicate-name subtitles', async () => {
    const client = new MockYxinClient()
    const snapRes = await client.snapshot({ chatId: '00000000-0000-4000-8000-000000000001' })
    expect(snapRes.ok).toBe(true)
    if (!snapRes.ok || !snapRes.data.timeline) return

    const resolveMember = (id: string) => {
      const c = snapRes.data.contacts.find((x) => x.id === id)
      return c
        ? { displayName: c.displayName, avatarAssetId: c.avatarAssetId }
        : { displayName: '已移除联系人', avatarAssetId: null }
    }

    const html = renderToStaticMarkup(
      <ChatWorkspace
        timeline={snapRes.data.timeline}
        contacts={snapRes.data.contacts}
        groups={snapRes.data.groups}
        endpoints={snapRes.data.endpoints}
        health={snapRes.data.health}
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
        initialMentionMenuOpen
      />,
    )

    expect(html).toContain('限额样例协作群 (7)')
    expect(html).toContain('…/demo')
    expect(html).toContain('只读就绪')
    expect(html).toContain('已在项目目录新建文件')
    expect(html).toContain('已锁定该版文件')
    expect(html).toContain('研发组 · Codex')
    expect(html).toContain('评审组 · Antigravity')
  })

  it('renders stop_unverified amber warning card and blocked lock banner', async () => {
    const client = new MockYxinClient()
    const snapRes = await client.snapshot({ chatId: '00000000-0000-4000-8000-000000000201' })
    expect(snapRes.ok).toBe(true)
    if (!snapRes.ok || !snapRes.data.timeline) return

    const html = renderToStaticMarkup(
      <ChatWorkspace
        timeline={snapRes.data.timeline}
        contacts={snapRes.data.contacts}
        groups={snapRes.data.groups}
        endpoints={snapRes.data.endpoints}
        health={snapRes.data.health}
        resolveMember={(id) => {
          const c = snapRes.data.contacts.find((x) => x.id === id)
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

    expect(html).toContain('已暂停写入')
    expect(html).toContain('去核实')
    expect(html).toContain('停止待核实 · 可能已执行')
    expect(html).toContain('核实并恢复写入')
    expect(html).toContain('核实中')
  })

  it('renders contacts list, contact detail card, unlogged service popover, modals, and root App cleanly', async () => {
    const client = new MockYxinClient({ scenario: 'unlogged' })
    const snapRes = await client.snapshot({})
    expect(snapRes.ok).toBe(true)
    if (!snapRes.ok) return

    const railHtml = renderToStaticMarkup(
      <NavRail
        activeTab="chats"
        onSelectTab={() => {}}
        totalUnread={3}
        endpoints={snapRes.data.endpoints}
        health={snapRes.data.health}
        chats={snapRes.data.chats}
        checkingEndpointIds={new Set()}
        onCheckEndpoint={async () => {}}
        onJumpToChat={() => {}}
        servicePopoverOpen
        onToggleServicePopover={() => {}}
      />,
    )
    expect(railHtml).toContain('未检测')
    expect(railHtml).toContain('需登录')
    expect(railHtml).toContain('检测连接')

    const listHtml = renderToStaticMarkup(
      <ContactsListPanel
        width={240}
        groups={snapRes.data.groups}
        contacts={snapRes.data.contacts}
        endpoints={snapRes.data.endpoints}
        selectedContactId={snapRes.data.contacts[0]?.id ?? null}
        searchQuery=""
        onSearchChange={() => {}}
        searchInputRef={{ current: null }}
        preferRemoteProtocol={false}
        onSelectContact={() => {}}
        onCreateGroup={async () => null}
        onRenameGroup={async () => null}
        onReorderGroups={async () => {}}
        onDropGroupBefore={async () => {}}
        onMoveContactToGroup={async () => {}}
        onRequestDeleteGroup={() => {}}
        onOpenCreateContact={() => {}}
      />,
    )
    expect(listHtml).toContain('研发组')
    expect(listHtml).toContain('产品策划')
    expect(listHtml).toContain('未分组')

    const cardHtml = renderToStaticMarkup(
      <ContactDetailCard
        client={client}
        contact={snapRes.data.contacts[0]!}
        groups={snapRes.data.groups}
        endpoints={snapRes.data.endpoints}
        health={snapRes.data.health}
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
    expect(cardHtml).toContain('独立记忆（memory.md）')
    expect(cardHtml).toContain('发消息')
    expect(cardHtml).toContain('新建同类角色（同模型分身）')

    const deleteModalHtml = renderToStaticMarkup(
      <DeleteGroupModal
        group={snapRes.data.groups[0]!}
        memberCount={3}
        onClose={() => {}}
        onConfirm={async () => {}}
      />,
    )
    expect(deleteModalHtml).toContain('3 位联系人')
    expect(deleteModalHtml).toContain('未分组')

    const writeModalHtml = renderToStaticMarkup(
      <WriteConfirmDialog
        request={{
          chatTitle: '限额样例协作群',
          displayPath: '…/demo',
          createPath: 'src/limit.ts',
          targetContactName: '老张',
          providerLabel: 'Codex 本机服务',
          previewText: '请新建 src/limit.ts',
        }}
        onDecision={() => {}}
      />,
    )
    expect(writeModalHtml).toContain('允许创建 1 个新文件？')
    expect(writeModalHtml).toContain('src/limit.ts')
    expect(writeModalHtml).toContain('仅本次允许')
    expect(writeModalHtml).toContain('拒绝')

    const createGroupHtml = renderToStaticMarkup(
      <CreateProjectGroupModal
        client={client}
        groups={snapRes.data.groups}
        contacts={snapRes.data.contacts}
        endpoints={snapRes.data.endpoints}
        preferRemoteProtocol={false}
        onClose={() => {}}
        onSubmit={async () => null}
      />,
    )
    expect(createGroupHtml).toContain('发起项目群聊')
    expect(createGroupHtml).toContain('选择项目目录')

    const placeholderHtml = renderToStaticMarkup(
      <Phase2PlaceholderView kind="favorites" listWidth={240} />,
    )
    const discoverHtml = renderToStaticMarkup(<Phase2PlaceholderView kind="discover" listWidth={240} />)
    for (const html of [placeholderHtml, discoverHtml]) {
      expect(html).toContain('即将开放')
      expect(html).not.toContain('Phase 2')
    }

    const emptyHtml = renderToStaticMarkup(
      <EmptyWorkspaceView
        endpoints={snapRes.data.endpoints}
        health={snapRes.data.health}
        onOpenServiceSettings={() => {}}
        onOpenCreateGroup={() => {}}
      />,
    )
    expect(emptyHtml).toContain('先检查一下本机 AI 服务')

    const appHtml = renderToStaticMarkup(<App client={client} />)
    expect(appHtml).toContain('主导航栏')
  })
})
