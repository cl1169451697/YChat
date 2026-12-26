import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { YxinData, type StoreOptions, type WindowPorts } from '@main/storage'
import type { Ticket } from '@main/conversations'
import type { TokenBudget } from '@main/router'
import type { CodeVersion, ContactInput, Conversation, MessagePart, Result, Runner, Send } from '@shared/contracts'

export const endpointId = '00000000-0000-4000-8000-000000000011'
export const budget: TokenBudget = {
  window: 100_000, outputReserve: 200, toolOverhead: 50, safetyMargin: 50, fixedHistory: 0,
  countTokens: text => Buffer.byteLength(text),
}

export async function ok<T>(promise: Promise<Result<T>>) {
  const result = await promise
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.data
}

export function fixture(options: StoreOptions = {}, ports: WindowPorts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'yxin-data-'))
  let data = new YxinData(root, options)
  const grant = { canonicalPath: resolvePath('/mock/project'), physicalKey: 'disk:42', displayPath: '…/project', grantRef: randomUUID() }
  const open = () => data.window({ redeem: async () => grant, ...ports })
  let win = open()
  onTestFinished(async () => {
    await data.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    root, grant,
    get data() { return data },
    get s() { return data.store },
    get api() { return win.api },
    get avatars() { return win.avatars },
    async restart() {
      await data.close()
      data = new YxinData(root, options)
      win = open()
    },
    async ready() {
      const e = await data.endpoints.configure(endpointId, 1, resolvePath('/mock/bin/codex'))
      return data.endpoints.record({ endpointId, configRev: e.configRev, cli: 'present', auth: 'verified',
        protocol: 'ok', checkedAt: 100, version: 'mock', capabilities: ['read', 'write', 'stream', 'cancel'] })
    },
    contact(name = '小林', extra: Partial<ContactInput & { initialMemory: string }> = {}) {
      return ok(win.api.contacts.apply({ op: 'create', expectedRev: 0, value: {
        endpointId, displayName: name, groupId: null, avatarAssetId: null, sortKey: 1024, instructions: '', ...extra,
      } }))
    },
    group(name = '测试', sortKey = 1024) {
      return ok(win.api.groups.apply({ op: 'create', expectedRev: 0, value: { name, sortKey } }))
    },
    project(...memberIds: string[]) {
      return ok(win.api.conversation.apply({ op: 'create', expectedRev: 0,
        value: { kind: 'project', title: '讨论', memberIds, pickId: randomUUID() } }))
    },
    dm(contactId: string) {
      return ok(win.api.conversation.apply({ op: 'create', expectedRev: 0, value: { kind: 'dm', contactId } }))
    },
    edit(chat: Conversation, ...memberIds: string[]) {
      return ok(win.api.conversation.apply({ op: 'update', id: chat.id, expectedRev: chat.rev,
        value: { title: '编辑', memberIds, expectedMemberRev: chat.memberRev } }))
    },
    send(chat: Conversation, parts: MessagePart[], extra: Partial<Send> = {}) {
      return ok(win.api.message.send(send(chat, parts, extra)))
    },
    snapshot(chat?: Conversation) {
      return ok(win.api.snapshot(chat ? { chatId: chat.id } : {}))
    },
    async deliver(ticket: Ticket, evidence: CodeVersion | null = null, runner = fakeRunner()) {
      await data.ledger.deliver(ticket, { runner, budget, evidence, authorize: async () => true })
      await data.ledger.acknowledge(ticket, 'mock-receipt')
      return runner
    },
  }
}

export function fakeRunner() {
  return {
    open: vi.fn<Runner['open']>(async () => {}),
    send: vi.fn<Runner['send']>(async () => {}),
    probe: vi.fn<Runner['probe']>(),
    cancel: vi.fn<Runner['cancel']>(async () => {}),
    close: vi.fn<Runner['close']>(async () => {}),
  } satisfies Runner
}
export const mention = (contactId: string): MessagePart => ({ kind: 'mention', contactId })
export const text = (text: string): MessagePart => ({ kind: 'text', text })
export function send(chat: Conversation, parts: MessagePart[], extra: Partial<Send> = {}): Send {
  return { chatId: chat.id, clientMsgId: randomUUID(), expectedRev: chat.rev, parts, ...extra }
}
