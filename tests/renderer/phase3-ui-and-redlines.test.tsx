// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  HISTORY_PAGE_SIZE,
  SKIP_METADATA_MESSAGE,
  type ApiView,
} from '@shared/contracts'
import App from '@renderer/App'
import { API_PRESET_CARDS, ApiEndpointModal } from '@renderer/components/ApiEndpointModal'
import { ChatWorkspace } from '@renderer/components/ChatWorkspace'
import { ContactDetailCard } from '@renderer/components/ContactDetailCard'
import { MessageTimeline } from '@renderer/components/MessageTimeline'
import { CreateContactModal } from '@renderer/components/Modals'
import { NavRail } from '@renderer/components/NavRail'
import { OnboardingView } from '@renderer/components/OnboardingView'
import { AboutYChatModal, DeleteApiModal } from '@renderer/components/Phase3Modals'
import { WinWindowControls } from '@renderer/components/WinWindowControls'
import {
  formatApiTestError,
  shouldShowServiceWarningDot,
} from '@renderer/lib/format'
import {
  MOCK_API_DEEPSEEK_ID,
  MOCK_API_OLLAMA_ID,
  MOCK_CONTACT_DEEPSEEK_ID,
  MOCK_LONG_CHAT_ID,
  MOCK_PRESET_AVATARS,
  MockYxinClient,
} from '@renderer/lib/mock-yxin-client'
import {
  applyLoadedAroundPage,
  prependHistoryPage,
} from '@renderer/lib/timeline-sync'
import { getYxinClient } from '@renderer/lib/yxin-client'

const PHASE3_FORBIDDEN_JARGON = [
  'Worktree',
  'Git Branch',
  'ContextPack',
  'JSON-RPC',
  'app-server',
  'SQLite',
  'Outbox',
  'stdio',
  'safeStorage',
  'Keychain API',
  'expectedRev',
  'sha256',
]

const FORBIDDEN_GEEK_PARAMS = [
  'temperature',
  'top_p',
  'max_tokens',
  'frequency_penalty',
  'presence_penalty',
  'custom headers',
]

function assertZeroJargon(html: string, context: string) {
  for (const term of PHASE3_FORBIDDEN_JARGON) {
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

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 15))
  })
}

function findButton(el: HTMLElement, textOrLabel: string): HTMLButtonElement {
  const target = [...el.querySelectorAll('button')].find(
    (b) =>
      b.getAttribute('aria-label') === textOrLabel ||
      b.textContent?.trim() === textOrLabel ||
      b.textContent?.includes(textOrLabel),
  )
  if (!target) {
    throw new Error(`Missing button "${textOrLabel}" in:\n${el.innerHTML.slice(0, 600)}`)
  }
  return target
}

function setInputValue(input: HTMLInputElement, value: string) {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  proto?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('Phase 3 ApiV3 46-method MockYxinClient & resolution guard', () => {
  it('exposes all 46 ApiV3 public methods on MockYxinClient and never bypasses live window.yxin without ?mock=1', () => {
    const mock = new MockYxinClient()
    const namespaces = [
      'contacts',
      'avatar',
      'groups',
      'directory',
      'conversation',
      'onboarding',
      'endpoint',
      'messages',
      'app',
      'window',
      'message',
      'run',
      'announcement',
      'asset',
      'groupFile',
      'diff',
      'workspace',
    ] as const
    const topLevelFns = ['snapshot', 'subscribe', 'subscribeChats'] as const
    const methods: unknown[] = []
    for (const key of namespaces) {
      methods.push(...Object.values(mock[key]))
    }
    for (const key of topLevelFns) {
      methods.push(mock[key])
    }
    expect(methods.length).toBe(46)
    expect(methods.every((fn) => typeof fn === 'function')).toBe(true)

    // Never bypass window.yxin when ?mock=1 is NOT set
    const fakeLive = { __liveSentinel: true } as unknown as typeof window.yxin
    const origYxin = (window as unknown as { yxin?: unknown }).yxin
    Object.defineProperty(window, 'yxin', { value: fakeLive, configurable: true })
    window.history.replaceState({}, '', '/')
    expect(getYxinClient()).toBe(fakeLive)

    // Explicit ?mock=1&platform=win32 activates win32 mock
    window.history.replaceState({}, '', '/?mock=1&platform=win32')
    const winMock = getYxinClient()
    expect(winMock).not.toBe(fakeLive)
    expect(winMock).toBeInstanceOf(MockYxinClient)

    // Cleanup
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'yxin', { value: origYxin, configurable: true })
  })
})

describe('Phase 3 Red Line 13: Single-screen onboarding & zero-disturbance upgrade', () => {
  it('shows single-screen WeChat white card for fresh user and atomically creates sample contacts (开发、审查)', async () => {
    const client = new MockYxinClient({ scenario: 'onboarding' })
    const el = await mount(<App client={client} />)
    await flush()

    expect(el.textContent).toContain('欢迎使用 Y信')
    expect(el.textContent).toContain('Codex')
    expect(el.textContent).toContain('Antigravity')
    expect(el.textContent).toContain('Claude Code')
    // Boss decision: Gemini CLI deferred, no prominent entry
    expect(el.textContent).not.toContain('Gemini CLI')
    expect(el.textContent).toContain('自动创建两位示例好友（开发、审查）')
    assertZeroJargon(el.innerHTML, 'OnboardingView')

    const startBtn = findButton(el, '开始使用')
    await act(async () => {
      startBtn.click()
    })
    await flush()

    // Now transitioned to main 3-column WeChat workspace with sample contacts
    expect(el.querySelector('[aria-label="主导航栏"]')).not.toBeNull()
    expect(el.textContent).toContain('开发')
    expect(el.textContent).toContain('审查')

    // Re-completing is idempotent and does not duplicate contacts
    const second = await client.onboarding.complete({ mode: 'enter_with_samples' })
    expect(second.ok).toBe(true)
    const snap = await client.snapshot({})
    expect(snap.ok && snap.data.contacts.length).toBe(2)
  })

  it('never blocks entry when 0 local CLI engines are ready and allows one-click skip', async () => {
    const client = new MockYxinClient({ scenario: 'onboarding-empty' })
    const el = await mount(<App client={client} />)
    await flush()

    expect(el.textContent).toContain('欢迎使用 Y信')
    expect(el.textContent).not.toContain('自动创建两位示例好友')
    const enterBtn = findButton(el, '先进入主界面')
    expect(enterBtn.disabled).toBe(false)

    await act(async () => {
      enterBtn.click()
    })
    await flush()

    expect(el.querySelector('[aria-label="主导航栏"]')).not.toBeNull()
    const ob = await client.onboarding.read()
    expect(ob.ok && ob.data.required).toBe(false)
  })

  it('never disturbs existing users on upgrade (default scenario opens directly into 3-column UI)', async () => {
    const client = new MockYxinClient({ scenario: 'default' })
    const el = await mount(<App client={client} />)
    await flush()

    expect(el.querySelector('[aria-label="主导航栏"]')).not.toBeNull()
    expect(el.textContent).not.toContain('欢迎使用 Y信')
  })
})

describe('Phase 3 Red Lines 14 & 15: Add API Friend wizard, zero plaintext echo, zero-cost skip test & billing cues', () => {
  it('renders 7 common presets + custom compatible with zero geek parameter sliders', () => {
    const client = new MockYxinClient()
    const html = renderToStaticMarkup(
      <ApiEndpointModal
        client={client}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    )

    expect(API_PRESET_CARDS.length).toBe(8)
    for (const title of [
      'OpenAI',
      'DeepSeek',
      'Anthropic',
      'Google Gemini',
      'OpenRouter',
      '硅基流动',
      '本地 Ollama',
      '自定义接口',
    ]) {
      expect(html).toContain(title)
    }
    expect(html).toContain('密钥由操作系统保护，加密保存在本机，不会明文存储。')
    expect(html).toContain('只读检测，不扣费')
    for (const geek of FORBIDDEN_GEEK_PARAMS) {
      expect(html.toLowerCase()).not.toContain(geek)
    }
    assertZeroJargon(html, 'ApiEndpointModal')
  })

  it('handles skipped_unsupported zero-cost test gracefully, opens save directly, and NEVER echoes plaintext API Key', async () => {
    const client = new MockYxinClient()
    const savedList: ApiView[] = []
    const secretKey = 'sk-test-super-secret-99887766z1x2'

    const el = await mount(
      <ApiEndpointModal
        client={client}
        onClose={() => {}}
        onSaved={(ep) => {
          savedList.push(ep)
        }}
        onCreateContactForEndpoint={() => {}}
      />,
    )

    // Pick 硅基流动 (triggers skipped_unsupported metadata probe in mock)
    await act(async () => {
      findButton(el, '硅基流动').click()
    })

    const keyInput = el.querySelector('#api-key-input') as HTMLInputElement
    const modelInput = el.querySelector('#api-model-input') as HTMLInputElement
    expect(keyInput.type).toBe('password')

    await act(async () => {
      setInputValue(keyInput, secretKey)
      setInputValue(modelInput, 'deepseek-ai/DeepSeek-V3')
    })

    // Click 测试连接 -> zero-cost skipped_unsupported notice, NO paid test chat button
    await act(async () => {
      findButton(el, '测试连接').click()
    })
    await flush()

    expect(el.textContent).toContain(SKIP_METADATA_MESSAGE)
    expect(el.textContent).not.toContain('发测试消息')
    expect(el.textContent).not.toContain('扣费测试')

    // Save button remains directly enabled
    const saveBtn = findButton(el, '保存服务')
    expect(saveBtn.disabled).toBe(false)

    await act(async () => {
      saveBtn.click()
    })
    await flush()

    expect(savedList.length).toBe(1)
    const saved = savedList[0]!
    expect(saved.secretPreview).toBe('…z1x2')
    expect(saved.apiPreset).toBe('custom')
    expect(saved.apiProtocol).toBe('openai-compatible')
    expect(saved.health.state).toBe('untested') // skipped/untested is NEVER marked ready

    // Post-save seamlessly offers "立即为它创建 AI 联系人"
    expect(el.textContent).toContain('立即为它创建 AI 联系人')

    // Verify zero plaintext leakage across API list, snapshot, and Edit modal
    const listed = await client.endpoint.listApi()
    expect(JSON.stringify(listed)).not.toContain(secretKey)
    const snap = await client.snapshot({})
    expect(JSON.stringify(snap)).not.toContain(secretKey)

    const editHtml = renderToStaticMarkup(
      <ApiEndpointModal
        client={client}
        editingEndpoint={saved}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    )
    expect(editHtml).toContain('当前已保存密钥：…z1x2（留空表示不修改）')
    expect(editHtml).not.toContain(secretKey)
  })

  it('hides API Key input for 本地 Ollama and saves as loopback-none local_model', async () => {
    const client = new MockYxinClient()
    const savedList: ApiView[] = []
    const el = await mount(
      <ApiEndpointModal
        client={client}
        onClose={() => {}}
        onSaved={(ep) => {
          savedList.push(ep)
        }}
      />,
    )

    await act(async () => {
      findButton(el, '本地 Ollama').click()
    })
    expect(el.querySelector('#api-key-input')).toBeNull()
    expect(el.textContent).toContain('无需填写 API Key')

    await act(async () => {
      findButton(el, 'qwen2.5-coder:7b').click()
    })
    await act(async () => {
      findButton(el, '保存服务').click()
    })
    await flush()

    expect(savedList.length).toBe(1)
    expect(savedList[0]?.access).toBe('loopback-none')
    expect(savedList[0]?.billingKind).toBe('local_model')
    expect(savedList[0]?.secretPreview).toBeNull()
  })

  it('distinguishes billing sources across service popover, contact modal, contact card, and hides yellow dot for pure API users', async () => {
    const client = new MockYxinClient()
    const snap = await client.snapshot({})
    expect(snap.ok).toBe(true)
    if (!snap.ok) return

    // 1. Service popover shows 3 compact groups, masked tail, no old placeholder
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
        onOpenAddApi={() => {}}
        onJumpToChat={() => {}}
        servicePopoverOpen
        onToggleServicePopover={() => {}}
      />,
    )
    expect(railHtml).toContain('服务与模型')
    expect(railHtml).toContain('本机工具（随本机账号）')
    expect(railHtml).toContain('API 服务（按量计费）')
    expect(railHtml).toContain('本地模型')
    expect(railHtml).toContain('API · 按量')
    expect(railHtml).toContain('…9f3a')
    expect(railHtml).toContain('免密钥')
    expect(railHtml).not.toContain('更多服务（即将支持）')
    expect(railHtml).not.toContain('Gemini CLI')
    assertZeroJargon(railHtml, 'NavRail Phase 3 service popover')

    // Pure API user: 1 ready API + 3 missing CLIs -> ZERO warning dot
    const missingCliHealth = snap.data.health.map((h) => ({
      ...h,
      cli: 'missing' as const,
      auth: 'unknown' as const,
      protocol: 'unknown' as const,
      probeIssue: 'NOT_INSTALLED' as const,
    }))
    expect(shouldShowServiceWarningDot(snap.data.endpoints, missingCliHealth)).toBe(false)

    // 2. CreateContactModal optgroups
    const createHtml = renderToStaticMarkup(
      <CreateContactModal
        client={client}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        groups={snap.data.groups}
        presetAvatars={MOCK_PRESET_AVATARS}
        onOpenAddApi={() => {}}
        onClose={() => {}}
        onSubmit={async () => null}
      />,
    )
    expect(createHtml).toContain('本机工具（随本机账号）')
    expect(createHtml).toContain('API 服务（按量计费）')
    expect(createHtml).toContain('DeepSeek · deepseek-chat（API 按量）')
    expect(createHtml).toContain('本地 Ollama · qwen2.5-coder:7b（本地）')

    // 3. ContactDetailCard shows API 按量 badge for DeepSeek contact
    const dsContact = snap.data.contacts.find((c) => c.id === MOCK_CONTACT_DEEPSEEK_ID)!
    const cardHtml = renderToStaticMarkup(
      <ContactDetailCard
        client={client}
        contact={dsContact}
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
    expect(cardHtml).toContain('DeepSeek · deepseek-chat')
    expect(cardHtml).toContain('API 按量')
    assertZeroJargon(cardHtml, 'ContactDetailCard API contact')
  })

  it('protects bound contacts before deleting an API endpoint and preserves history & memory after archive', async () => {
    const client = new MockYxinClient()
    const listRes = await client.endpoint.listApi()
    expect(listRes.ok).toBe(true)
    if (!listRes.ok) return
    const deepseek = listRes.data.find((e) => e.id === MOCK_API_DEEPSEEK_ID)!
    const ollama = listRes.data.find((e) => e.id === MOCK_API_OLLAMA_ID)!

    // Bound endpoint -> inspectDelete returns disposition='archive' and affected contacts
    const reviewRes = await client.endpoint.inspectDelete({ endpointId: deepseek.id })
    expect(reviewRes.ok).toBe(true)
    if (!reviewRes.ok) return
    expect(reviewRes.data.disposition).toBe('archive')
    expect(reviewRes.data.affectedCount).toBe(1)
    expect(reviewRes.data.affectedContacts[0]?.displayName).toBe('深度助手')
    expect(reviewRes.data.hasAlternativeReadyEndpoint).toBe(true)

    const modalHtml = renderToStaticMarkup(
      <DeleteApiModal
        endpoint={deepseek}
        review={reviewRes.data}
        onClose={() => {}}
        onGoToContacts={() => {}}
        onConfirmDelete={async () => {}}
      />,
    )
    expect(modalHtml).toContain('深度助手')
    expect(modalHtml).toContain('历史聊天记录与独立记忆仍完整保留')
    expect(modalHtml).toContain('去通讯录更换服务')
    assertZeroJargon(modalHtml, 'DeleteApiModal archive')

    // Confirm archive -> endpoint removed from active list, contact & memory preserved, endpointRemoved=true
    const delRes = await client.endpoint.deleteApi({
      endpointId: deepseek.id,
      expectedRev: reviewRes.data.rev,
      reviewId: reviewRes.data.reviewId,
      disposition: reviewRes.data.disposition,
    })
    expect(delRes.ok).toBe(true)
    if (delRes.ok) expect(delRes.data.op).toBe('archive')

    const snapAfter = await client.snapshot({})
    expect(snapAfter.ok).toBe(true)
    if (!snapAfter.ok) return
    const affectedAfter = snapAfter.data.contacts.find((c) => c.id === MOCK_CONTACT_DEEPSEEK_ID)!
    expect(affectedAfter).toBeDefined()
    expect(affectedAfter.endpointRemoved).toBe(true)

    // Memory is preserved intact
    const mem = await client.contacts.readMemory({ contactId: MOCK_CONTACT_DEEPSEEK_ID })
    expect(mem.ok && mem.data.memory).toContain('先结论后依据')

    // ContactDetailCard displays gentle endpointRemoved prompt
    const removedCardHtml = renderToStaticMarkup(
      <ContactDetailCard
        client={client}
        contact={affectedAfter}
        groups={snapAfter.data.groups}
        endpoints={snapAfter.data.endpoints}
        health={snapAfter.data.health}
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
    expect(removedCardHtml).toContain('原 API 服务已移除，请选择新的底层服务')

    // Unused Ollama endpoint -> disposition='delete'
    const unusedReview = await client.endpoint.inspectDelete({ endpointId: ollama.id })
    expect(unusedReview.ok && unusedReview.data.disposition).toBe('delete')
  })
})

describe('Phase 3 500+ Long Session Pagination, Cross-Page Quote Jump & Floating Capsule', () => {
  it('loads 50 latest messages first, prepends older pages without advancing throughEventSeq, and jumps cross-page to msg #15', async () => {
    const client = new MockYxinClient({ scenario: 'long' })
    const snap = await client.snapshot({ chatId: MOCK_LONG_CHAT_ID, limit: HISTORY_PAGE_SIZE })
    expect(snap.ok).toBe(true)
    if (!snap.ok || !snap.data.timeline) return

    const tl = snap.data.timeline
    expect(tl.messages.length).toBe(50)
    expect(tl.oldestLoadedMsgSeq).toBe(571)
    expect(tl.newestLoadedMsgSeq).toBe(620)
    expect(tl.hasMoreBefore).toBe(true)
    expect(tl.hasMoreAfter).toBe(false)

    // Prepend previous page via listBefore
    const olderRes = await client.messages.listBefore({
      chatId: MOCK_LONG_CHAT_ID,
      beforeMsgSeq: tl.oldestLoadedMsgSeq!,
      limit: 50,
    })
    expect(olderRes.ok).toBe(true)
    if (!olderRes.ok) return
    expect(olderRes.data.messages.length).toBe(50)
    expect(olderRes.data.oldestLoadedMsgSeq).toBe(521)
    expect(olderRes.data.newestLoadedMsgSeq).toBe(570)
    expect(olderRes.data.hasMoreBefore).toBe(true)

    const merged = prependHistoryPage(tl, olderRes.data)
    expect(merged.messages.length).toBe(100)
    expect(merged.oldestLoadedMsgSeq).toBe(521)
    expect(merged.newestLoadedMsgSeq).toBe(620)
    // Watermark must NEVER advance from history page
    expect(merged.throughEventSeq).toBe(tl.throughEventSeq)

    // Cross-page loadAround for msg #15 referenced by msg #620
    const aroundRes = await client.messages.loadAround({
      chatId: MOCK_LONG_CHAT_ID,
      targetMsgSeq: 15,
      radius: 25,
    })
    expect(aroundRes.ok).toBe(true)
    if (!aroundRes.ok) return
    expect(aroundRes.data.messages.some((m) => m.msgSeq === 15)).toBe(true)
    expect(aroundRes.data.hasMoreAfter).toBe(true)
    expect(aroundRes.data.hasMoreBefore).toBe(false)

    const jumped = applyLoadedAroundPage(merged, aroundRes.data)
    expect(jumped.hasMoreAfter).toBe(true)
    expect(jumped.throughEventSeq).toBe(tl.throughEventSeq)
  })

  it('supports interactive upward pagination, cross-page quote click, return-to-bottom capsule, and unseen new messages pill without stealing scroll', async () => {
    const client = new MockYxinClient({ scenario: 'long' })
    const el = await mount(<App client={client} />)
    await flush()

    // Initial 50 messages loaded -> shows "查看更早消息"
    expect(el.textContent).toContain('600+ 长会话归档群')
    expect(el.textContent).toContain('查看更早消息')
    expect(el.textContent).toContain('长会话历史记录 #619')

    // Click "查看更早消息" -> prepends older page (#521..#570)
    await act(async () => {
      findButton(el, '查看更早消息').click()
    })
    await flush()
    expect(el.textContent).toContain('长会话历史记录 #521')

    // Click quote card in #620 pointing to #15 -> triggers loadAround -> shows #15 and "回到底部" capsule!
    const quoteBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('第 15 条关键结论'),
    )
    expect(quoteBtn).toBeDefined()
    await act(async () => {
      quoteBtn!.click()
    })
    await flush()

    expect(el.textContent).toContain('【第 15 条关键结论】')
    const scrollPill = el.querySelector('[data-testid="timeline-scroll-pill"]') as HTMLButtonElement
    expect(scrollPill).not.toBeNull()
    expect(scrollPill.textContent).toContain('回到底部')

    // Click "回到底部" -> returns to latest page (#571..#620)
    await act(async () => {
      scrollPill.click()
    })
    await flush()
    expect(el.textContent).toContain('长会话历史记录 #619')
  })

  it('switches scroll capsule to green unseen counter when new message arrives while scrolled up and preserves scroll position', async () => {
    const client = new MockYxinClient({ scenario: 'long' })
    const snap = await client.snapshot({ chatId: MOCK_LONG_CHAT_ID, limit: 50 })
    if (!snap.ok || !snap.data.timeline) throw new Error('missing timeline')
    const snapData = snap.data
    const initialMessages = snapData.timeline!.messages

    let pushNewMsg: (() => void) | null = null
    function Harness() {
      const [msgs, setMsgs] = useState(initialMessages)
      pushNewMsg = () => {
        const last = msgs[msgs.length - 1]!
        setMsgs([
          ...msgs,
          {
            ...last,
            id: '00000000-0000-4000-8000-000000099901',
            msgSeq: last.msgSeq + 1,
            parts: [{ kind: 'text', text: '远端新消息到达' }],
          },
        ])
      }
      return (
        <MessageTimeline
          chatId={MOCK_LONG_CHAT_ID}
          chatKind="project"
          messages={msgs}
          dispatches={[]}
          runs={[]}
          activeContacts={snapData.contacts}
          groups={snapData.groups}
          endpoints={snapData.endpoints}
          health={snapData.health}
          resolveMember={() => ({ displayName: '老张', avatarAssetId: null })}
          preferRemoteProtocol={false}
          highlightedMessageId={null}
          hasMoreBefore={true}
          hasMoreAfter={false}
          onJumpToMessage={() => {}}
          onQuoteMessage={() => {}}
          onCopyMessage={() => {}}
          onCancelRun={async () => {}}
          onOpenServiceSettings={() => {}}
        />
      )
    }

    const el = await mount(<Harness />)

    const scrollBox = el.querySelector('[data-testid="message-timeline-scroll"]') as HTMLDivElement
    Object.defineProperty(scrollBox, 'scrollHeight', { value: 2400, configurable: true })
    Object.defineProperty(scrollBox, 'clientHeight', { value: 600, configurable: true })
    scrollBox.scrollTop = 200 // distFromBottom = 1600 > 400

    await act(async () => {
      scrollBox.dispatchEvent(new Event('scroll'))
    })

    const pill = el.querySelector('[data-testid="timeline-scroll-pill"]')
    expect(pill).not.toBeNull()
    expect(pill?.textContent).toContain('回到底部')

    // Push a brand-new tail message while user is scrolled up -> switches to green "1 条新消息" & DOES NOT steal scroll!
    await act(async () => {
      pushNewMsg?.()
    })
    const unseenPill = el.querySelector('[data-testid="timeline-scroll-pill"]') as HTMLButtonElement
    expect(unseenPill.textContent).toContain('1 条新消息')
    expect(scrollBox.scrollTop).toBe(200)

    // Mount with >200 messages to verify windowing renders cleanly with bounded DOM nodes
    const manyMessages = Array.from({ length: 260 }, (_, idx) => ({
      ...initialMessages[0]!,
      id: `00000000-0000-4000-8000-${(0x900000 + idx).toString(16).padStart(12, '0')}`,
      msgSeq: idx + 1,
    }))
    const windowedEl = await mount(
      <MessageTimeline
        chatId={MOCK_LONG_CHAT_ID}
        chatKind="project"
        messages={manyMessages}
        dispatches={[]}
        runs={[]}
        activeContacts={snap.data.contacts}
        groups={snap.data.groups}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        resolveMember={() => ({ displayName: '老张', avatarAssetId: null })}
        preferRemoteProtocol={false}
        highlightedMessageId={null}
        onJumpToMessage={() => {}}
        onQuoteMessage={() => {}}
        onCopyMessage={() => {}}
        onCancelRun={async () => {}}
        onOpenServiceSettings={() => {}}
      />,
    )
    const renderedBubbles = windowedEl.querySelectorAll('.group\\/msg')
    expect(renderedBubbles.length).toBeLessThan(260)
    expect(renderedBubbles.length).toBeGreaterThan(0)
  })
})

describe('Phase 3 macOS (darwin) vs Windows (win32) dual-platform window bar & native menu actions', () => {
  it('keeps macOS (darwin) 100% native with 48px traffic-light safe area and zero custom window controls', async () => {
    const client = new MockYxinClient({ scenario: 'default', platform: 'darwin' })
    const el = await mount(<App client={client} />)
    await flush()

    expect(el.querySelector('[data-testid="win-window-controls"]')).toBeNull()
    const rail = el.querySelector('[aria-label="主导航栏"]') as HTMLElement
    expect(rail.getAttribute('data-platform')).toBe('darwin')
    const topSpacer = rail.firstElementChild as HTMLElement
    expect(topSpacer.style.height).toBe('48px')
  })

  it('renders Windows 4.0 (win32) compact nav rail, persistent top-right controls with whitelisted IPC, and reserves header clearance', async () => {
    const client = new MockYxinClient({ scenario: 'default', platform: 'win32' })
    const el = await mount(<App client={client} />)
    await flush()

    const rail = el.querySelector('[aria-label="主导航栏"]') as HTMLElement
    expect(rail.getAttribute('data-platform')).toBe('win32')
    const topSpacer = rail.firstElementChild as HTMLElement
    expect(topSpacer.style.height).toBe('14px')

    // Top-right Windows controls present with Chinese labels & red hover on close
    const controls = el.querySelector('[data-testid="win-window-controls"]') as HTMLElement
    expect(controls).not.toBeNull()
    const minBtn = findButton(controls, '最小化')
    const maxBtn = findButton(controls, '最大化')
    const closeBtn = findButton(controls, '关闭')
    expect(closeBtn.className).toContain('hover:bg-[#E81123]')

    // Header reserves right clearance so '...' button never collides with win32 controls
    const chatHeader = el.querySelector('[aria-label="聊天工作区"] header') as HTMLElement
    expect(chatHeader.style.paddingRight).toBe('128px')

    // Clicking calls whitelisted window.* APIs and syncs maximize/restore state
    await act(async () => {
      minBtn.click()
      maxBtn.click()
    })
    await flush()
    expect(findButton(controls, '还原')).toBeDefined()

    await act(async () => {
      closeBtn.click()
    })
    await flush()
    expect(client.getWindowActionsForTest()).toEqual(['minimize', 'toggleMaximize', 'close'])
  })

  it('handles app.onMenuAction (open-about, open-add-api, open-services) and renders About Y信 with dynamic version', async () => {
    const client = new MockYxinClient({ scenario: 'default', platform: 'darwin' })
    const el = await mount(<App client={client} />)
    await flush()

    await act(async () => {
      client.emitMenuActionForTest('open-about')
    })
    await flush()
    expect(el.textContent).toContain('Y信（YChat）')
    expect(el.textContent).toContain('v0.2.0')
    expect(el.textContent).toContain('stablyai/orca')
    assertZeroJargon(el.innerHTML, 'AboutYChatModal')

    await act(async () => {
      findButton(el, '知道了').click()
      client.emitMenuActionForTest('open-add-api')
    })
    await flush()
    expect(el.textContent).toContain('添加 API 模型服务')
  })

  it('keeps static SSR of OnboardingView, WinWindowControls, AboutYChatModal and API error mappings 100% jargon-free', () => {
    const client = new MockYxinClient({ scenario: 'onboarding', platform: 'win32' })
    const obHtml = renderToStaticMarkup(
      <OnboardingView
        platform="win32"
        onboarding={{
          required: true,
          completedAt: null,
          version: 1,
          scan: { status: 'done', items: [] },
        }}
        endpoints={[]}
        health={[]}
        detecting={false}
        completing={false}
        errorMessage={null}
        onDetectCli={async () => {}}
        onComplete={async () => {}}
        onOpenAddApi={() => {}}
      />,
    )
    assertZeroJargon(obHtml, 'OnboardingView SSR')

    const winHtml = renderToStaticMarkup(<WinWindowControls client={client} isMaximized={false} />)
    expect(winHtml).toContain('最小化')
    expect(winHtml).toContain('最大化')
    expect(winHtml).toContain('关闭')

    const aboutHtml = renderToStaticMarkup(<AboutYChatModal version="0.2.0" onClose={() => {}} />)
    expect(aboutHtml).toContain('v0.2.0')
    assertZeroJargon(aboutHtml, 'AboutYChatModal SSR')

    for (const issue of [
      'AUTH_REQUIRED',
      'MODEL_NOT_FOUND',
      'NETWORK_ERROR',
      'PROBE_TIMEOUT',
      'RATE_LIMITED',
      'QUOTA_EXHAUSTED',
      'INVALID_URL',
      'KEYCHAIN_UNAVAILABLE',
      'PROTOCOL_ERROR',
    ] as const) {
      assertZeroJargon(formatApiTestError(issue, 'deepseek-chat'), `formatApiTestError(${issue})`)
    }
  })

  it('renders ChatWorkspace without leaking billing tags onto ordinary non-duplicate chat bubbles', async () => {
    const client = new MockYxinClient({ scenario: 'default' })
    const snap = await client.snapshot({ chatId: '00000000-0000-4000-8000-000000000001' })
    if (!snap.ok || !snap.data.timeline) throw new Error('missing demo timeline')

    const html = renderToStaticMarkup(
      <ChatWorkspace
        platform="win32"
        client={client}
        timeline={snap.data.timeline}
        chatSummary={snap.data.chats.find((c) => c.chat.id === '00000000-0000-4000-8000-000000000001')}
        contacts={snap.data.contacts}
        groups={snap.data.groups}
        endpoints={snap.data.endpoints}
        health={snap.data.health}
        resolveMember={(id) =>
          snap.data.contacts.find((c) => c.id === id) ?? { displayName: '群成员', avatarAssetId: null }
        }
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
    expect(html).not.toContain('API · 按量')
    expect(html).toContain('padding-right:128px')
    assertZeroJargon(html, 'ChatWorkspace win32')
  })
})

it('keeps the saved endpoint across first launch and offers only actionable Windows setup paths', async () => {
  const client = new MockYxinClient({ scenario: 'onboarding', platform: 'win32' })
  const testApi = vi.spyOn(client.endpoint, 'testApi')
  const send = vi.spyOn(client.message, 'send')
  const el = await mount(<App client={client} />)
  await flush()
  const click = async (name: string) => {
    await act(async () => findButton(el, name).click())
    await flush()
  }
  expect(el.textContent).not.toContain('本机 AI 工具检测')
  expect(el.textContent).not.toContain('自动创建两位示例好友')
  await click('添加 API 或本地模型好友')
  await click('Ollama')
  await act(async () => setInputValue(el.querySelector('#api-model-input')!, 'demo'))
  await click('保存服务')
  expect(el.textContent).toContain('立即为它创建 AI 联系人')
  expect(testApi).not.toHaveBeenCalled()
  await click('测试已保存的服务')
  expect(testApi).toHaveBeenCalledExactlyOnceWith({ endpointId: expect.any(String), configRev: 1 })
  expect(send).not.toHaveBeenCalled()
  await click('立即为它创建 AI 联系人')
  expect(el.querySelector<HTMLSelectElement>('#new-contact-endpoint')?.value)
    .toBe(testApi.mock.calls[0]![0].endpointId)
  await click('关闭弹窗')
  await click('服务与模型')
  const dialog = el.querySelector('[aria-label="服务与模型"][role=dialog]')!
  expect(dialog.textContent).not.toContain('检测全部本机工具')
  expect(dialog.textContent).not.toContain('本机工具（随本机账号）')
  expect(dialog.textContent).toContain('Ollama')
})
