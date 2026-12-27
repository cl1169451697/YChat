// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  ContactGroup,
  ContactView,
  EndpointView,
  Id,
  MessagePart,
  MessageV2,
} from '@shared/contracts'
import App from '@renderer/App'
import { ComposerCard, type PendingAttachment } from '@renderer/components/ComposerCard'
import { createComposerDraftStore } from '@renderer/lib/composer-drafts'
import {
  createEmptySegments,
  extractMentionContactIds,
  getVisibleText,
  insertMentionKeepingText,
  isImeComposingEvent,
  reconcileMentionMembers,
  segmentsToMessageParts,
  setVisibleText,
} from '@renderer/lib/composer-model'
import { MockYxinClient } from '@renderer/lib/mock-yxin-client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CHAT_A = '00000000-0000-4000-8000-000000000201'
const CHAT_B = '00000000-0000-4000-8000-000000000202'
const EP_CODEX = '00000000-0000-4000-8000-000000000011'
const LAO_ZHANG_DEV = '00000000-0000-4000-8000-000000000031'
const LAO_ZHANG_REVIEW = '00000000-0000-4000-8000-000000000131'
const XIAO_LIN = '00000000-0000-4000-8000-000000000032'

const SAMPLE_ENDPOINTS: EndpointView[] = [
  { id: EP_CODEX, provider: 'codex', model: 'default', configRev: 1 },
]

const SAMPLE_GROUPS: ContactGroup[] = [
  {
    id: '00000000-0000-4000-8000-000000000021',
    name: '开发组',
    nameKey: '开发组',
    sortKey: 100,
    rev: 1,
  },
  {
    id: '00000000-0000-4000-8000-000000000022',
    name: '审查组',
    nameKey: '审查组',
    sortKey: 200,
    rev: 1,
  },
]

function makeContact(
  id: Id,
  displayName: string,
  groupId: Id | null = SAMPLE_GROUPS[0]!.id,
): ContactView {
  return {
    id,
    endpointId: EP_CODEX,
    groupId,
    displayName,
    avatarAssetId: null,
    sortKey: 100,
    instructions: '',
    rev: 1,
    archivedAt: null,
  }
}

const SAMPLE_MEMBERS: ContactView[] = [
  makeContact(LAO_ZHANG_DEV, '老张', SAMPLE_GROUPS[0]!.id),
  makeContact(LAO_ZHANG_REVIEW, '老张', SAMPLE_GROUPS[1]!.id),
  makeContact(XIAO_LIN, '小林', SAMPLE_GROUPS[1]!.id),
]

function mount(node: React.ReactNode) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  onTestFinished(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })
  return {
    container,
    render: async (next: React.ReactNode) => {
      await act(async () => {
        root.render(next)
      })
    },
    initialRender: async () => {
      await act(async () => {
        root.render(node)
      })
    },
  }
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string, caret = value.length) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set
  setter?.call(textarea, value)
  textarea.setSelectionRange(caret, caret)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

function dispatchKeyDown(
  target: HTMLElement,
  init: KeyboardEventInit & { keyCode?: number },
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { value: init.isComposing })
  }
  target.dispatchEvent(event)
  return event
}

async function flushUi(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('composer-model & composer-drafts safety guarantees', () => {
  it('keeps preceding and trailing text visible and editable when inserting structured mentions', () => {
    let segs = setVisibleText(createEmptySegments(), '请先看旧逻辑 @老 再看新逻辑')
    const res1 = insertMentionKeepingText(segs, LAO_ZHANG_DEV, '老张', {
      startOffset: 7,
      caretOffset: 9,
    })
    expect(res1.visibleText).toBe('请先看旧逻辑 再看新逻辑')
    expect(res1.caretOffset).toBe(7)
    expect(getVisibleText(res1.segments)).toBe('请先看旧逻辑 再看新逻辑')

    // Distinct duplicate-name contactId via toolbar button keeps existing text intact
    const res2 = insertMentionKeepingText(res1.segments, LAO_ZHANG_REVIEW, '老张')
    expect(getVisibleText(res2.segments)).toBe('请先看旧逻辑 再看新逻辑')
    expect(extractMentionContactIds(res2.segments)).toEqual([LAO_ZHANG_DEV, LAO_ZHANG_REVIEW])

    // Clearing visible text leaves zero hidden text behind
    segs = setVisibleText(res2.segments, '')
    expect(segmentsToMessageParts(segs)).toEqual([
      { kind: 'mention', contactId: LAO_ZHANG_DEV },
      { kind: 'mention', contactId: LAO_ZHANG_REVIEW },
    ])
  })

  it('reconciles removed/renamed members and strips mentions in dm without losing text', () => {
    const start = insertMentionKeepingText(
      insertMentionKeepingText(
        setVisibleText(createEmptySegments(), '保留正文'),
        LAO_ZHANG_DEV,
        '老张',
      ).segments,
      XIAO_LIN,
      '小林',
    ).segments

    const afterGroupEdit = reconcileMentionMembers(start, 'project', [
      { id: XIAO_LIN, displayName: '小林（架构）' },
    ])
    expect(getVisibleText(afterGroupEdit)).toBe('保留正文')
    expect(extractMentionContactIds(afterGroupEdit)).toEqual([XIAO_LIN])
    expect(afterGroupEdit[0]).toMatchObject({ type: 'mention', displayName: '小林（架构）' })

    const afterDm = reconcileMentionMembers(start, 'dm', [])
    expect(getVisibleText(afterDm)).toBe('保留正文')
    expect(extractMentionContactIds(afterDm)).toEqual([])
  })

  it('stores drafts strictly in memory, reconciles without bumping rev, and guards clearIfUnchanged', () => {
    const store = createComposerDraftStore()
    const segs = insertMentionKeepingText(
      setVisibleText(createEmptySegments(), '初稿'),
      LAO_ZHANG_DEV,
      '老张',
    ).segments
    const rev1 = store.save(CHAT_A, segs)
    expect(store.getRev(CHAT_A)).toBe(rev1)

    // Member reconciliation cleans stale mention without bumping user-edit rev
    const reconciled = store.reconcile(CHAT_A, 'project', [{ id: XIAO_LIN, displayName: '小林' }])
    expect(getVisibleText(reconciled)).toBe('初稿')
    expect(extractMentionContactIds(reconciled)).toEqual([])
    expect(store.getRev(CHAT_A)).toBe(rev1)

    // New user edit bumps rev so stale clearIfUnchanged does not wipe new draft
    const rev2 = store.save(CHAT_A, setVisibleText(reconciled, '发送中补写的新内容'))
    expect(store.clearIfUnchanged(CHAT_A, rev1)).toBe(false)
    expect(getVisibleText(store.reconcile(CHAT_A, 'project', SAMPLE_MEMBERS))).toBe('发送中补写的新内容')

    // Matching rev clears cleanly
    expect(store.clearIfUnchanged(CHAT_A, rev2)).toBe(true)
    expect(getVisibleText(store.reconcile(CHAT_A, 'project', SAMPLE_MEMBERS))).toBe('')

    // Prune drops deleted chats
    store.save(CHAT_B, setVisibleText(createEmptySegments(), '待清理'))
    store.pruneChats(new Set([CHAT_A]))
    expect(getVisibleText(store.reconcile(CHAT_B, 'project', SAMPLE_MEMBERS))).toBe('')
  })

  it('detects all IME composition signals before key handling', () => {
    expect(isImeComposingEvent({ isComposing: false }, false)).toBe(false)
    expect(isImeComposingEvent({ isComposing: true }, false)).toBe(true)
    expect(isImeComposingEvent({ nativeEvent: { isComposing: true } }, false)).toBe(true)
    expect(isImeComposingEvent({ keyCode: 229 }, false)).toBe(true)
    expect(isImeComposingEvent({ nativeEvent: { keyCode: 229 } }, false)).toBe(true)
    expect(isImeComposingEvent({}, true)).toBe(true)
  })
})

describe('ComposerCard interactive safety & draft regression tests', () => {
  function renderComposer(overrides: Partial<React.ComponentProps<typeof ComposerCard>> = {}) {
    const props: React.ComponentProps<typeof ComposerCard> = {
      chatId: CHAT_A,
      chatKind: 'project',
      disabledReason: null,
      groupMembers: SAMPLE_MEMBERS,
      groups: SAMPLE_GROUPS,
      endpoints: SAMPLE_ENDPOINTS,
      resolveMember: (id) => {
        const found = SAMPLE_MEMBERS.find((m) => m.id === id)
        return { displayName: found?.displayName ?? '成员', avatarAssetId: null }
      },
      preferRemoteProtocol: false,
      quotedMessage: null,
      onClearQuote: vi.fn(),
      pendingAttachments: [],
      onAddPendingAttachment: vi.fn(),
      onRemovePendingAttachment: vi.fn(),
      onClearPendingAttachments: vi.fn(),
      bannerNotice: null,
      onDismissBanner: vi.fn(),
      sending: false,
      awaitingWriteConfirm: false,
      hasRunningTask: false,
      onStopActiveRun: vi.fn(async () => {}),
      onSend: vi.fn(async () => true),
      ...overrides,
    }
    return { props, element: <ComposerCard {...props} /> }
  }

  it('keeps preceding text visible/editable after @ select and prevents hidden text submission after clearing', async () => {
    const onSend = vi.fn(async () => true)
    const { element } = renderComposer({ onSend })
    const view = mount(element)
    await view.initialRender()

    const textarea = view.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(textarea, '先写前文 @老')
    })

    // Mention listbox opens; select the first member (老张)
    const options = view.container.querySelectorAll('[role="option"]')
    expect(options.length).toBe(2)
    await act(async () => {
      options[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })

    // Preceding text MUST stay visible and editable in textarea
    expect(textarea.value).toBe('先写前文 ')
    expect(view.container.textContent).toContain('@老张')

    // User clears all visible text and removes the mention pill
    await act(async () => {
      setTextareaValue(textarea, '')
    })
    const removePillBtn = view.container.querySelector(
      'button[aria-label="移除提及 老张"]',
    ) as HTMLButtonElement
    expect(removePillBtn).toBeTruthy()
    await act(async () => {
      removePillBtn.click()
    })

    const sendBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '发送',
    ) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(true)

    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('never upgrades plain typed @name to structured mention and only accepts explicit selection', async () => {
    const sentPayloads: { parts: MessagePart[] }[] = []
    const onSend = vi.fn(async (payload: { parts: MessagePart[] }) => {
      sentPayloads.push(payload)
      return true
    })
    const { element } = renderComposer({ onSend })
    const view = mount(element)
    await view.initialRender()

    const textarea = view.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(textarea, '@老张 请直接当纯文本处理')
    })
    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })

    expect(sentPayloads).toHaveLength(1)
    expect(sentPayloads[0]!.parts).toEqual([{ kind: 'text', text: '@老张 请直接当纯文本处理' }])
  })

  it('blocks Chinese IME events BEFORE mention picking, Backspace chip removal, and Enter send', async () => {
    const onSend = vi.fn(async () => true)
    const { element } = renderComposer({ onSend })
    const view = mount(element)
    await view.initialRender()

    const textarea = view.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(textarea, '@')
    })
    expect(view.container.querySelector('[role="listbox"]')).toBeTruthy()

    // Start Chinese IME composition while mention menu is open
    await act(async () => {
      textarea.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      dispatchKeyDown(textarea, { key: 'Enter' })
      dispatchKeyDown(textarea, { key: 'Tab' })
      dispatchKeyDown(textarea, { key: 'ArrowDown' })
    })
    // Must NOT have selected the first candidate!
    expect(view.container.querySelector('button[aria-label^="移除提及"]')).toBeNull()
    expect(view.container.querySelector('[role="listbox"]')).toBeTruthy()

    // Also test synthetic isComposing / keyCode 229 without compositionstart state
    await act(async () => {
      textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    })
    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter', isComposing: true })
      dispatchKeyDown(textarea, { key: 'Enter', keyCode: 229 })
    })
    expect(view.container.querySelector('button[aria-label^="移除提及"]')).toBeNull()

    // Normal Enter (non-composing) selects first candidate
    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })
    expect(view.container.querySelector('button[aria-label="移除提及 老张"]')).toBeTruthy()

    // Backspace at caret 0 during IME composition must NOT delete the mention chip
    await act(async () => {
      textarea.setSelectionRange(0, 0)
      textarea.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      dispatchKeyDown(textarea, { key: 'Backspace' })
    })
    expect(view.container.querySelector('button[aria-label="移除提及 老张"]')).toBeTruthy()

    await act(async () => {
      textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
      dispatchKeyDown(textarea, { key: 'Backspace', keyCode: 229 })
    })
    expect(view.container.querySelector('button[aria-label="移除提及 老张"]')).toBeTruthy()

    // Enter during IME composition with menu closed must NOT send
    await act(async () => {
      setTextareaValue(textarea, '拼音输入中')
      textarea.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      dispatchKeyDown(textarea, { key: 'Enter' })
    })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('preserves new typing during in-flight send, and preserves everything when send fails', async () => {
    const draftStore = createComposerDraftStore()
    const firstSend = createDeferred<boolean>()
    const onSend = vi.fn(() => firstSend.promise)
    const onClearQuote = vi.fn()
    const onRemovePendingAttachment = vi.fn()
    const onClearPendingAttachments = vi.fn()

    const attachment1: PendingAttachment = {
      key: 'picked:att-1',
      selection: { kind: 'picked', pickId: 'att-1' },
      meta: { kind: 'file', mime: 'text/plain', name: 'spec.md', bytes: 120, ext: '.md' },
      previewId: null,
    }
    const quoteMsg = {
      id: '00000000-0000-4000-8000-000000000901',
      authorName: '小林',
      parts: [{ kind: 'text', text: '原始消息' }],
      attachments: [],
    } as unknown as MessageV2

    const { props } = renderComposer({
      draftStore,
      onSend,
      quotedMessage: quoteMsg,
      onClearQuote,
      pendingAttachments: [attachment1],
      onRemovePendingAttachment,
      onClearPendingAttachments,
    })
    const view = mount(<ComposerCard {...props} />)
    await view.initialRender()

    const textarea = view.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(textarea, '第一条待发送消息')
    })

    // Trigger send (stays pending)
    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })
    expect(onSend).toHaveBeenCalledTimes(1)

    // Rerender with sending=true and user types a brand new message while waiting
    await view.render(<ComposerCard {...props} sending={true} />)
    await act(async () => {
      setTextareaValue(textarea, '等待回执时继续输入的新草稿')
    })

    // Previous send resolves true: MUST NOT wipe the new draft!
    await act(async () => {
      firstSend.resolve(true)
      await Promise.resolve()
    })
    await view.render(<ComposerCard {...props} sending={false} />)
    expect(textarea.value).toBe('等待回执时继续输入的新草稿')
    expect(getVisibleText(draftStore.reconcile(CHAT_A, 'project', SAMPLE_MEMBERS))).toBe(
      '等待回执时继续输入的新草稿',
    )
    expect(onClearQuote).toHaveBeenCalledTimes(1)
    expect(onClearPendingAttachments).toHaveBeenCalledTimes(1)

    // Now test failure (onSend returns false): MUST preserve text, mention, quote, attachments, and write scope
    const failSend = vi.fn(async () => false)
    const onClearQuote2 = vi.fn()
    const onClearPending2 = vi.fn()
    await view.render(
      <ComposerCard
        {...props}
        onSend={failSend}
        onClearQuote={onClearQuote2}
        onClearPendingAttachments={onClearPending2}
        quotedMessage={quoteMsg}
        pendingAttachments={[attachment1]}
      />,
    )

    // Enable write scope
    const writeBtn = view.container.querySelector(
      'button[aria-label="允许本次写文件"]',
    ) as HTMLButtonElement
    await act(async () => {
      writeBtn.click()
    })
    const pathInput = view.container.querySelector(
      'input[aria-label="允许新建的相对文件路径"]',
    ) as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set
      setter?.call(pathInput, 'src/demo.ts')
      pathInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Pick a single mention so write scope is valid
    const atBtn = view.container.querySelector('button[aria-label="提及群成员"]') as HTMLButtonElement
    await act(async () => {
      atBtn.click()
    })
    const opt = view.container.querySelector('[role="option"]') as HTMLButtonElement
    await act(async () => {
      opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })

    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })
    expect(failSend).toHaveBeenCalledTimes(1)
    expect(textarea.value).toBe('等待回执时继续输入的新草稿')
    expect(view.container.querySelector('button[aria-label="移除提及 老张"]')).toBeTruthy()
    expect(
      (
        view.container.querySelector(
          'input[aria-label="允许新建的相对文件路径"]',
        ) as HTMLInputElement
      )?.value,
    ).toBe('src/demo.ts')
    expect(onClearQuote2).not.toHaveBeenCalled()
    expect(onClearPending2).not.toHaveBeenCalled()
  })

  it('preserves per-chat drafts across chat switch, revalidates members, and never caches write permissions', async () => {
    const draftStore = createComposerDraftStore()
    const { props } = renderComposer({ draftStore, chatId: CHAT_A })
    const view = mount(<ComposerCard {...props} />)
    await view.initialRender()

    const textarea = view.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(textarea, '群A草稿 @老')
    })
    const opts = view.container.querySelectorAll('[role="option"]')
    await act(async () => {
      opts[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    // Also toggle write permission on Chat A (must NOT be cached!)
    const writeBtn = view.container.querySelector(
      'button[aria-label="允许本次写文件"]',
    ) as HTMLButtonElement
    await act(async () => {
      writeBtn.click()
    })
    expect(
      view.container.querySelector('input[aria-label="允许新建的相对文件路径"]'),
    ).toBeTruthy()

    // Switch to Chat B and type Chat B draft
    await view.render(<ComposerCard {...props} chatId={CHAT_B} />)
    expect(textarea.value).toBe('')
    expect(
      view.container.querySelector('input[aria-label="允许新建的相对文件路径"]'),
    ).toBeNull()
    await act(async () => {
      setTextareaValue(textarea, '群B草稿')
    })

    // Switch back to Chat A, with 老张 removed from groupMembers!
    const membersWithoutDev = [
      makeContact(XIAO_LIN, '小林', SAMPLE_GROUPS[1]!.id),
    ]
    await view.render(
      <ComposerCard {...props} chatId={CHAT_A} groupMembers={membersWithoutDev} />,
    )
    expect(textarea.value).toBe('群A草稿 ')
    // Removed member mention MUST be dropped on restore
    expect(view.container.querySelector('button[aria-label="移除提及 老张"]')).toBeNull()
    // Sensitive write authorization MUST NOT be cached
    expect(
      view.container.querySelector('input[aria-label="允许新建的相对文件路径"]'),
    ).toBeNull()

    // Switch back to Chat B -> Chat B draft still intact
    await view.render(<ComposerCard {...props} chatId={CHAT_B} />)
    expect(textarea.value).toBe('群B草稿')
  })

  it.each([false, true])('handles a remounted composer before the previous receipt (new edit: %s)', async edited => {
    const gate = createDeferred<boolean>()
    const { props } = renderComposer({ draftStore: createComposerDraftStore(), onSend: () => gate.promise })
    const view = mount(<ComposerCard key="first" {...props} />)
    await view.initialRender()
    const box = () => view.container.querySelector('textarea')!
    await act(async () => setTextareaValue(box(), '已发送'))
    await act(async () => { dispatchKeyDown(box(), { key: 'Enter' }) })
    await view.render(<ComposerCard key="back" {...props} sending />)
    if (edited) await act(async () => setTextareaValue(box(), '新内容'))
    await act(async () => gate.resolve(true))
    expect(box().value).toBe(edited ? '新内容' : '')
  })

  it('clears original chat draft if sent while switched away without touching the active chat', async () => {
    const draftStore = createComposerDraftStore()
    const slowSend = createDeferred<boolean>()
    const { props } = renderComposer({
      draftStore,
      chatId: CHAT_A,
      onSend: vi.fn(() => slowSend.promise),
    })
    const view = mount(<ComposerCard {...props} />)
    await view.initialRender()

    const textarea = view.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(textarea, '发完就切群')
    })
    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })

    // Switch to Chat B before Chat A's send resolves, and type in Chat B
    await view.render(<ComposerCard {...props} chatId={CHAT_B} />)
    await act(async () => {
      setTextareaValue(textarea, '群B正在写的内容')
    })

    // Chat A's send resolves true
    await act(async () => {
      slowSend.resolve(true)
      await Promise.resolve()
    })

    // Chat B is untouched
    expect(textarea.value).toBe('群B正在写的内容')
    // Chat A's sent draft is cleanly cleared in store
    expect(getVisibleText(draftStore.reconcile(CHAT_A, 'project', SAMPLE_MEMBERS))).toBe('')
  })
})

describe('App + MockYxinClient end-to-end composer draft & isolation tests', () => {
  it('preserves text and structured @ mentions across chat/tab switches strictly in memory without caching write scope', async () => {
    window.localStorage.clear()
    window.sessionStorage.clear()

    const mockClient = new MockYxinClient()
    const view1 = mount(<App client={mockClient} />)
    await view1.initialRender()
    await flushUi()

    // Find chat list buttons inside ChatListPanel (<section>) to switch between two conversations
    const findChatButton = (label: string) =>
      Array.from(view1.container.querySelectorAll('section button')).find(
        (b) =>
          b.textContent?.includes(label) &&
          (label !== '老张' || !b.textContent?.includes('限额样例协作群')),
      ) as HTMLButtonElement | undefined

    const projectChatBtn = findChatButton('限额样例协作群')
    const dmChatBtn = findChatButton('老张')
    expect(projectChatBtn).toBeTruthy()
    expect(dmChatBtn).toBeTruthy()

    await act(async () => {
      projectChatBtn!.click()
    })
    await flushUi()

    const getTextarea = () =>
      view1.container.querySelector('textarea[aria-label="聊天输入框"]') as HTMLTextAreaElement

    // Type text + structured @ mention in project chat, enable write scope, and attach an image
    await act(async () => {
      setTextareaValue(getTextarea(), '跨会话保留前文 @老')
    })
    const firstOption = view1.container.querySelector('[role="option"]') as HTMLButtonElement
    expect(firstOption).toBeTruthy()
    await act(async () => {
      firstOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    expect(getTextarea().value).toBe('跨会话保留前文 ')
    expect(view1.container.querySelector('button[aria-label^="移除提及"]')).toBeTruthy()

    const writeToggle = view1.container.querySelector(
      'button[aria-label="允许本次写文件"]',
    ) as HTMLButtonElement
    await act(async () => {
      writeToggle.click()
    })
    expect(
      view1.container.querySelector('input[aria-label="允许新建的相对文件路径"]'),
    ).toBeTruthy()

    const pickFileBtn = view1.container.querySelector(
      'button[aria-label="选择文件"]',
    ) as HTMLButtonElement
    await act(async () => {
      pickFileBtn.click()
    })
    await flushUi()
    expect(view1.container.querySelector('button[aria-label^="移除附件 "]')).toBeTruthy()

    // Switch to DM chat and write a DM draft
    await act(async () => {
      dmChatBtn!.click()
    })
    await flushUi()
    expect(getTextarea().value).toBe('')
    await act(async () => {
      setTextareaValue(getTextarea(), '私聊未发草稿')
    })

    // Switch to Contacts tab and back to Chats tab
    const contactsTab = view1.container.querySelector('button[aria-label="通讯录"]') as HTMLButtonElement
    const chatsTab = view1.container.querySelector('button[aria-label="聊天"]') as HTMLButtonElement
    await act(async () => {
      contactsTab.click()
    })
    await flushUi()
    await act(async () => {
      chatsTab.click()
    })
    await flushUi()

    // DM draft survives tab switch
    expect(getTextarea().value).toBe('私聊未发草稿')

    // Switch back to project chat: text + structured @ mention restored, write scope & attachment NOT cached
    const projectChatBtnAgain = findChatButton('限额样例协作群')
    expect(projectChatBtnAgain).toBeTruthy()
    await act(async () => {
      projectChatBtnAgain!.click()
    })
    await flushUi()

    expect(getTextarea().value).toBe('跨会话保留前文 ')
    expect(view1.container.querySelector('button[aria-label^="移除提及"]')).toBeTruthy()
    expect(
      view1.container.querySelector('input[aria-label="允许新建的相对文件路径"]'),
    ).toBeNull()
    expect(view1.container.querySelector('button[aria-label^="移除附件 "]')).toBeNull()

    // Strict in-memory isolation: zero browser storage writes, and a fresh App instance sees clean state
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)

    const view2 = mount(<App client={new MockYxinClient()} />)
    await view2.initialRender()
    await flushUi()
    const freshTextarea = view2.container.querySelector(
      'textarea[aria-label="聊天输入框"]',
    ) as HTMLTextAreaElement
    expect(freshTextarea.value).toBe('')
  })

  it('keeps new input typed while App message.send is awaiting response', async () => {
    const mockClient = new MockYxinClient()
    const originalSend = mockClient.message.send.bind(mockClient.message)
    const gate = createDeferred<void>()
    let capturedParts: MessagePart[] | null = null

    mockClient.message.send = async (input) => {
      capturedParts = input.parts
      await gate.promise
      return originalSend(input)
    }

    const view = mount(<App client={mockClient} />)
    await view.initialRender()
    await flushUi()

    const textarea = view.container.querySelector(
      'textarea[aria-label="聊天输入框"]',
    ) as HTMLTextAreaElement

    await act(async () => {
      setTextareaValue(textarea, '第一句待确认')
    })
    await act(async () => {
      dispatchKeyDown(textarea, { key: 'Enter' })
    })
    await flushUi(2)
    expect(capturedParts).toEqual([{ kind: 'text', text: '第一句待确认' }])

    // While send is still awaiting gate, type next message
    await act(async () => {
      setTextareaValue(textarea, '等待期间新输入')
    })

    // Resolve first send
    await act(async () => {
      gate.resolve()
    })
    await flushUi()

    // New input MUST survive previous send completion
    expect(textarea.value).toBe('等待期间新输入')
  })
})
