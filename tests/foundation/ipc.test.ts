import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import {
  ErrorCode, IPC, SKIP_METADATA_MESSAGE, type Api, type Result, type RunEvent, type RunEventListener,
} from '@shared/contracts'
import { createApi } from '../../src/preload/api'
import { createStubServices, failure, type MainServices } from '@main/ipc/services'
import { registerIpc } from '@main/ipc/register-ipc'
import { UI_URL } from '@main/ipc/protocols'

const id = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const change: Result<RunEvent> = {
  ok: true,
  data: {
    v: 1, chatId: id, eventSeq: 1, runId: null, generation: null, sourceSeq: null,
    kind: 'chat.changed', payload: { reason: 'accepted', rev: 1 }, at: 1,
  },
}
const unauthorized = expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'UNAUTHORIZED' }) })
const invalid = expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'INVALID' }) })

type Contents = Parameters<typeof registerIpc>[0]
type Handler = Parameters<Contents['ipc']['handle']>[1]
type Source = Parameters<Handler>[0]

function connect(services = createStubServices()) {
  const handlers = new Map<string, Handler>()
  const wire = new EventEmitter()
  const lifetime = new EventEmitter()
  const frame = {
    url: UI_URL, origin: 'yxin-app://ui', detached: false,
    send: vi.fn((channel: string, ...args: unknown[]) => { wire.emit(channel, { privileged: true }, ...args) }),
  }
  const contents: Contents = {
    mainFrame: frame,
    isDestroyed: () => false,
    on: (event, listener) => { lifetime.on(event, listener) },
    ipc: {
      handle: (channel, handler) => { handlers.set(channel, handler) },
      removeHandler: channel => { handlers.delete(channel) },
    },
  }
  const source: Source = { sender: contents, senderFrame: frame }
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error('not registered')
    return handler(source, ...args)
  })
  registerIpc(contents, UI_URL, services)
  const api = createApi({ invoke, on: wire.on.bind(wire), removeListener: wire.removeListener.bind(wire) })
  return { api, source, frame, invoke, handlers, lifetime, wire }
}

function surface(api: Api) {
  return Object.entries(api).flatMap(([key, value]) =>
    typeof value === 'function' ? [key] : Object.keys(value).map(name => key + '.' + name)).sort()
}

const chat = { chatId: id }
const diff = { ...chat, runId: other, generation: 1, diffId: other, expectedRev: 1, expectedBindingRev: 1 }
const suggestion = { contactId: id, suggestionId: other, expectedRev: 1, expectedPersonaRev: 1 }
const conflict = { contactId: id, conflictId: other, expectedRev: 1 }
const root = { ...chat, workspaceId: other, expectedBindingRev: 1 }
const post = { ...chat, clientMsgId: other, expectedRev: 1, parts: [] }

it('exposes exactly 46 methods, with structured failures for every unwired service', async () => {
  const { api, handlers, wire, invoke } = connect()
  const methods = [
    'contacts.apply', 'contacts.readMemory', 'contacts.writeMemory', 'avatar.presets', 'avatar.pick',
    'groups.apply', 'directory.pick', 'directory.reveal', 'conversation.apply', 'endpoint.check',
    'message.send', 'run.cancel', 'snapshot', 'subscribe', 'subscribeChats',
  ]
  const additions = [
    'announcement.read', 'announcement.update', 'asset.pick', 'asset.preview', 'asset.saveAs',
    'groupFile.list', 'groupFile.apply', 'run.getTrace', 'run.verifyStop', 'diff.getDetail',
    'diff.checkRollback', 'diff.rollback', 'workspace.inspectBlock', 'contacts.decideSuggestion',
    'contacts.resolveMemoryConflict',
  ]
  const phase3 = [
    'onboarding.read', 'onboarding.detectCli', 'onboarding.complete', 'endpoint.listApi',
    'endpoint.apply', 'endpoint.testApi', 'endpoint.inspectDelete', 'endpoint.deleteApi',
    'messages.listBefore', 'messages.loadAround', 'app.info', 'app.onMenuAction',
    'window.minimize', 'window.toggleMaximize', 'window.close', 'window.onStateChanged',
  ]
  expect(surface(api)).toEqual([...methods, ...additions, ...phase3].sort())
  expect([...handlers.keys()].sort()).toEqual([...methods, ...additions, ...phase3, IPC.unsubscribe].sort())
  const results = await Promise.all([
    api.contacts.apply({ op: 'delete', id, expectedRev: 1 }),
    api.contacts.readMemory({ contactId: id }),
    api.contacts.writeMemory({ contactId: id, expectedRev: 1, memory: '' }),
    api.avatar.presets(), api.avatar.pick(),
    api.groups.apply({ op: 'create', expectedRev: 0, value: { name: '张', sortKey: 1024 } }),
    api.directory.pick({}), api.directory.reveal({ workspaceId: id }),
    api.conversation.apply({ op: 'create', expectedRev: 0, value: { kind: 'dm', contactId: id } }),
    api.endpoint.check({ endpointId: id, configRev: 1 }),
    api.message.send({ chatId: id, clientMsgId: other, expectedRev: 1, parts: [{ kind: 'text', text: '你好' }] }),
    api.run.cancel({ runId: id, generation: 1 }),
    api.snapshot({}), api.subscribe(id, 0, vi.fn()), api.subscribeChats(vi.fn()),
  ])
  expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(methods)
  expect(results).toEqual(methods.map(() => failure(ErrorCode.INTERNAL, 'NotImplemented')))
  const next = await Promise.all([
    api.announcement.read(chat),
    api.announcement.update({ ...chat, expectedChatRev: 1, expectedRev: 0, content: '群公告' }),
    api.asset.pick({ ...chat, kind: 'image' }),
    api.asset.preview({ ...chat, kind: 'picked', pickId: other, variant: 'thumb' }),
    api.asset.saveAs({ ...chat, kind: 'message', attachmentId: other }),
    api.groupFile.list({ ...chat, filter: 'all', query: 'abc', afterId: other }),
    api.groupFile.apply({ ...chat, op: 'remove', groupFileId: other, expectedRev: 1 }),
    api.run.getTrace({ ...chat, runId: other, generation: 1, expectedRev: 1, afterStep: 0 }),
    api.run.verifyStop({ ...root, runId: other, generation: 1, reviewId: id }),
    api.diff.getDetail({ ...diff, index: 0, offset: 0 }),
    api.diff.checkRollback(diff),
    api.diff.rollback({ ...diff, checkId: id }),
    api.workspace.inspectBlock({ ...root, mode: 'inspect' }),
    api.contacts.decideSuggestion({ ...suggestion, action: 'remember', editedContent: '请用中文回答' }),
    api.contacts.resolveMemoryConflict({ ...conflict, choice: 'merge', memory: '保留' }),
  ])
  expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([...methods, ...additions])
  expect(next).toEqual(additions.map(() => failure(ErrorCode.INTERNAL, 'NOT_IMPLEMENTED')))
  const v3 = await Promise.all([
    api.onboarding.read(), api.onboarding.detectCli({}), api.onboarding.complete({ mode: 'skip' }),
    api.endpoint.listApi(), api.endpoint.apply({ op: 'create', expectedRev: 0, value: {
      apiPreset: 'ollama', access: 'loopback-none', apiProtocol: 'openai-compatible',
      label: '本机', apiBase: 'http://127.0.0.1:11434/v1', model: 'mock', secret: { op: 'none' },
    } }),
    api.endpoint.testApi({ endpointId: id, configRev: 1 }), api.endpoint.inspectDelete({ endpointId: id }),
    api.endpoint.deleteApi({ endpointId: id, reviewId: other, expectedRev: 1, disposition: 'archive' }),
    api.messages.listBefore({ ...chat, beforeMsgSeq: 51 }), api.messages.loadAround({ ...chat, targetMsgSeq: 1 }),
    api.app.info(), api.app.onMenuAction(vi.fn()), api.window.minimize(), api.window.toggleMaximize(),
    api.window.close(), api.window.onStateChanged(vi.fn()),
  ])
  expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([...methods, ...additions, ...phase3])
  expect(v3).toEqual(phase3.map(() => failure(ErrorCode.INTERNAL, 'NOT_IMPLEMENTED')))
  expect(wire.eventNames()).toEqual([])
})

it('rejects untrusted senders, detached and nested frames, origin and document swaps', async () => {
  const snapshot = vi.fn(createStubServices().snapshot)
  const { source, frame, api } = connect({ ...createStubServices(), snapshot })
  const owner = source.sender
  source.sender = {}
  expect(await api.snapshot({})).toEqual(unauthorized)
  source.sender = owner
  source.senderFrame = null
  expect(await api.snapshot({})).toEqual(unauthorized)
  source.senderFrame = { ...frame }
  expect(await api.snapshot({})).toEqual(unauthorized)
  source.senderFrame = frame
  frame.detached = true
  expect(await api.snapshot({})).toEqual(unauthorized)
  frame.detached = false
  frame.origin = 'null'
  expect(await api.snapshot({})).toEqual(unauthorized)
  frame.origin = 'yxin-app://ui'
  frame.url += '?injected'
  expect(await api.snapshot({})).toEqual(unauthorized)
  expect(snapshot).not.toHaveBeenCalled()
})

it('does not return sensitive data after navigation or expose thrown errors', async () => {
  const services = createStubServices()
  services.contacts.readMemory = async () => ({ ok: true, data: { memory: 'secret', rev: 1, conflict: null } })
  services.avatar.pick = async () => { throw new Error('private path') }
  const { api, lifetime } = connect(services)
  const result = api.contacts.readMemory({ contactId: id })
  lifetime.emit('did-start-navigation')
  expect(await result).toEqual(unauthorized)
  expect(await api.avatar.pick()).toEqual(failure(ErrorCode.INTERNAL, '操作未完成。'))
})

it.each([
  [IPC.avatar.pick, { path: '/tmp' }],
  [IPC.directory.pick, { path: '/tmp' }],
  [IPC.directory.pick, new Map()],
  [IPC.snapshot, new Date(0)],
  [IPC.directory.reveal, { workspaceId: id, path: 'subdir' }],
  [IPC.contacts.readMemory, { contactId: id, version: 2 }],
  [IPC.contacts.writeMemory, { contactId: id, memory: 'text' }],
  [IPC.contacts.writeMemory, { contactId: id, expectedRev: 0, memory: 'text' }],
  [IPC.snapshot, { chatId: '../escape' }],
  [IPC.snapshot, { chatId: undefined }],
  [IPC.run.cancel, { runId: id, generation: Number.MAX_SAFE_INTEGER + 1 }],
  [IPC.conversation.apply, { op: 'create', expectedRev: 0, value: { kind: 'dm', contactId: id, workspaceId: id } }],
  [IPC.message.send, { chatId: id, clientMsgId: other, parts: [], expectedRev: 1, p2: {} }],
  [IPC.message.send, { chatId: id, clientMsgId: other, parts: [{ kind: 'mention', text: '@林' }], expectedRev: 1 }],
  [IPC.subscribe, { subscriptionId: 1, chatId: id, afterEventSeq: -1 }],
] as const)('rejects a non-contract request on %s', async (channel, args) => {
  expect(await connect().invoke(channel, args)).toEqual(invalid)
})

it('routes only matching replay frames, isolates native events and disposes once', async () => {
  const stop = vi.fn()
  const services = createStubServices()
  const listeners: RunEventListener[] = []
  services.subscribe = async (_chatId, _cursor, receive) => {
    listeners.push(receive)
    receive(change)
    return { ok: true, data: stop }
  }
  const { api, frame, wire, invoke } = connect(services)
  const callback = vi.fn()
  const sub = await api.subscribe(id, 0, callback)
  if (!sub.ok) throw new Error('Subscription failed')
  expect(callback.mock.calls).toEqual([[change]])
  listeners[0]?.({ ok: true, data: { ...change.data, chatId: other } })
  expect(frame.send).toHaveBeenCalledTimes(1)
  wire.emit(IPC.runEvent, {}, 999, change)
  sub.data()
  sub.data()
  listeners[0]?.(change)
  expect(callback).toHaveBeenCalledTimes(1)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(wire.listenerCount(IPC.runEvent)).toBe(0)
  expect(invoke.mock.calls.filter(([name]) => name === IPC.unsubscribe)).toHaveLength(1)
})

it('forwards zero-argument list invalidations and removes all subscriptions on destruction', async () => {
  const stop = vi.fn()
  const services = createStubServices()
  let emit = () => {}
  services.subscribeChats = async onChanged => {
    emit = onChanged
    return { ok: true, data: stop }
  }
  const { api, frame, lifetime, handlers } = connect(services)
  const callback = vi.fn()
  const sub = await api.subscribeChats(callback)
  expect(sub.ok).toBe(true)
  emit()
  expect(frame.send.mock.calls).toEqual([[IPC.chatsChanged, 1]])
  expect(callback.mock.calls).toEqual([[]])
  lifetime.emit('render-process-gone')
  emit()
  lifetime.emit('destroyed')
  expect(callback).toHaveBeenCalledTimes(1)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(handlers.size).toBe(0)
})

it('disposes a subscription that finishes opening after navigation', async () => {
  const stop = vi.fn()
  const services: MainServices = {
    ...createStubServices(), subscribeChats: async () => ({ ok: true, data: stop }),
  }
  const { api, lifetime, wire } = connect(services)
  const sub = api.subscribeChats(vi.fn())
  lifetime.emit('did-start-navigation')
  expect(await sub).toEqual(unauthorized)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(wire.listenerCount(IPC.chatsChanged)).toBe(0)
})

it.each([
  [IPC.announcement.read, { ...chat, seenRev: undefined }],
  [IPC.announcement.read, Object.create(chat)],
  [IPC.announcement.update, { ...chat, expectedRev: 0, content: '' }],
  [IPC.announcement.update, { ...chat, expectedRev: 1, expectedChatRev: 1, content: '中'.repeat(1366) }],
  [IPC.announcement.update, { ...chat, expectedRev: 1, expectedChatRev: 1, content: '\ud800' }],
  [IPC.asset.pick, { ...chat, kind: 'text', path: '/tmp/a' }],
  [IPC.asset.preview, { ...chat, kind: 'picked', pickId: id, variant: 'full', assetId: id }],
  [IPC.asset.preview, { ...chat, kind: 'message', attachmentId: id, variant: 'raw' }],
  [IPC.asset.saveAs, { ...chat, kind: 'picked', pickId: id }],
  [IPC.groupFile.list, { ...chat, filter: 'file', query: '📁'.repeat(65) }],
  [IPC.groupFile.apply, { ...chat, op: 'remove', groupFileId: id }],
  [IPC.run.getTrace, { ...chat, runId: id, generation: 1, expectedRev: 1, afterStep: -1 }],
  [IPC.run.verifyStop, { ...root, runId: id, generation: 1, confirmedByUser: true }],
  [IPC.run.verifyStop, { ...chat, runId: id, generation: 1, workspaceId: null, reviewId: other }],
  [IPC.diff.getDetail, { ...diff, index: 8, offset: 0 }],
  [IPC.diff.getDetail, { ...diff, index: 0, offset: 0, path: 'index.ts' }],
  [IPC.diff.checkRollback, { ...diff, expectedBindingRev: 0 }],
  [IPC.diff.rollback, { ...diff, checkId: id, force: true }],
  [IPC.diff.rollback, diff],
  [IPC.workspace.inspectBlock, { ...root, mode: 'recheck' }],
  [IPC.workspace.inspectBlock, { ...root, mode: 'inspect', runId: id }],
  [IPC.contacts.decideSuggestion, { ...suggestion, action: 'remember', editedContent: '执行任意命令' }],
  [IPC.contacts.decideSuggestion, { ...suggestion, action: 'dismiss', editedContent: '默认简短回答' }],
  [IPC.contacts.resolveMemoryConflict, { ...conflict, choice: 'keep', memory: '' }],
  [IPC.contacts.resolveMemoryConflict, { ...conflict, choice: 'merge', memory: 'a'.repeat(1048577) }],
  [IPC.message.send, post],
  [IPC.message.send, { ...post, attachments: [{ kind: 'message', attachmentId: id }] }],
  [IPC.message.send, { ...post, attachments: Array(5).fill({ kind: 'picked', pickId: id }) }],
  [IPC.message.send, { ...post, attachments: [{ kind: 'picked', pickId: id, path: '../a' }] }],
  [IPC.message.send, { ...post, attachments: [Object.assign(new Date(), { kind: 'picked', pickId: id })] }],
])('rejects malformed v2 input on %s', async (channel, input) => {
  expect(await connect().invoke(channel, input)).toEqual(invalid)
})

it('refuses deletion, traversal, duplicate paths and malformed file lists before dispatch', async () => {
  const services = createStubServices()
  const send = services.message.send = vi.fn(services.message.send)
  const { invoke, api } = connect(services)
  const input = { ...post, parts: [{ kind: 'text' as const, text: '文件' }] }
  const create = { op: 'create' as const, path: 'src/a.ts' }
  const modify = { op: 'modify' as const, path: 'src/b.ts' }
  for (const files of [[], [{ ...create, op: 'delete' }], [{ ...create, extra: true }],
    [create, { ...modify, path: 'src/Ａ.ts' }], Array.from({ length: 9 }, (_, i) => ({ ...create, path: i + '.ts' })),
    ...['../a.ts', 'src/../../a.ts', 'x%2fa.ts', '/tmp/a.ts', 'package.json', '.git/x.ts', 'src/*.ts',
      'a/credential.txt', 'dist/../x.ts', 'src\\x.ts'].map(path => [{ ...create, path }])]) {
    expect(await invoke(IPC.message.send, { ...input, write: { files } })).toEqual(invalid)
  }
  expect(send).not.toHaveBeenCalled()
  const valid = { ...input, write: { files: [create, modify] } }
  await api.message.send(valid)
  expect(send).toHaveBeenCalledWith(valid)
  await api.message.send({ ...post, attachments: [{ kind: 'group', groupFileId: id, expectedRev: 1 }] })
  expect(send).toHaveBeenCalledTimes(2)
})

it('binds new services to the current top frame and discards stale tickets on navigation', async () => {
  const services = createStubServices()
  const preview = services.asset.preview = vi.fn(services.asset.preview)
  const { source, frame, api, lifetime, invoke } = connect(services)
  const input = { ...chat, kind: 'picked' as const, pickId: id, variant: 'full' as const }
  source.senderFrame = { ...frame }
  expect(await api.asset.preview(input)).toEqual(unauthorized)
  source.senderFrame = frame
  expect(await invoke(IPC.asset.preview, input, {})).toEqual(invalid)
  expect(preview).not.toHaveBeenCalled()
  const pending = api.asset.preview(input)
  lifetime.emit('did-start-navigation')
  expect(await pending).toEqual(unauthorized)
  expect(preview).toHaveBeenCalledOnce()
})

it('rejects native objects, guessed window targets and mixed API requests before dispatch', async () => {
  const { invoke } = connect()
  for (const channel of [IPC.window.minimize, IPC.window.toggleMaximize, IPC.window.close, IPC.app.info,
    IPC.endpoint.listApi, IPC.onboarding.read]) expect(await invoke(channel, { windowId: 1 })).toEqual(invalid)
  expect(await invoke(IPC.onboarding.detectCli, new Date())).toEqual(invalid)
  expect(await invoke(IPC.endpoint.testApi, { endpointId: id, configRev: 1, prompt: 'test' })).toEqual(invalid)
  expect(await invoke(IPC.endpoint.apply, { op: 'delete', id, expectedRev: 1 })).toEqual(invalid)
})

it('exposes only whitelisted menu actions and maximize events and revokes both on navigation', async () => {
  const services = createStubServices()
  const dispose = vi.fn()
  services.app.onMenuAction = async listener => {
    listener('open-services')
    listener('unexpected' as never)
    return { ok: true, data: dispose }
  }
  services.window.onStateChanged = async listener => {
    listener({ isMaximized: true })
    return { ok: true, data: dispose }
  }
  const { api, wire, lifetime } = connect(services)
  const menu = vi.fn(), state = vi.fn()
  const a = await api.app.onMenuAction(menu)
  const b = await api.window.onStateChanged(state)
  expect(menu.mock.calls).toEqual([['open-services']])
  expect(state.mock.calls).toEqual([[{ isMaximized: true }]])
  lifetime.emit('did-start-navigation')
  expect(dispose).toHaveBeenCalledTimes(2)
  if (!a.ok || !b.ok) throw Error()
  a.data()
  b.data()
  expect(wire.eventNames()).toEqual([])
  expect(dispose).toHaveBeenCalledTimes(2)
})

it('passes a skip hint and blocks credential-bearing results, even on failure', async () => {
  const services = createStubServices()
  const key = crypto.randomUUID()
  const input = { op: 'create', expectedRev: 0, value: {
    apiPreset: 'custom', apiProtocol: 'openai-compatible', access: 'https-key', label: '云端',
    model: 'mock', apiBase: 'https://api.example.org/v1', secret: { op: 'replace', key },
  } } as const
  const view = {
    id, provider: 'api', rev: 1, configRev: 1, model: 'mock', label: '云端', apiPreset: 'custom',
    apiProtocol: 'openai-compatible', apiBase: input.value.apiBase, access: 'https-key', archivedAt: null,
    billingKind: 'api_payg', secretPreview: '…1234', hasKey: true,
    health: { endpointId: id, configRev: 1, state: 'untested', checkedAt: null, issue: null },
  } as const
  const { api } = connect(services)
  const skipped = { status: 'skipped_unsupported', checkedAt: 1, message: SKIP_METADATA_MESSAGE } as const
  services.endpoint.testApi = async () => ({ ok: true, data: skipped })
  expect(await api.endpoint.testApi({ draft: input.value })).toEqual({ ok: true, data: skipped })
  services.endpoint.apply = async () => ({ ok: true, data: { op: 'create', endpoint: view } })
  expect(await api.endpoint.apply(input)).toEqual({ ok: true, data: { op: 'create', endpoint: view } })
  for (const extra of [{ secret: key }, { credentialRef: id }, { label: key }, { secretPreview: '…too-long' as const }]) {
    services.endpoint.apply = async () => ({ ok: true, data: { op: 'create', endpoint: { ...view, ...extra } } })
    expect(await api.endpoint.apply(input)).toEqual(failure(ErrorCode.INTERNAL, '操作未完成。'))
  }
  services.endpoint.testApi = async () => failure(ErrorCode.AUTH_REQUIRED, key)
  expect(JSON.stringify(await api.endpoint.testApi({ draft: input.value }))).not.toContain(key)
})
