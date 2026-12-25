import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import {
  ErrorCode, IPC, type Api, type Result, type RunEvent, type RunEventListener,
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

it('exposes exactly 30 methods, with structured failures for every unwired service', async () => {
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
  expect(surface(api)).toEqual([...methods, ...additions].sort())
  expect([...handlers.keys()].sort()).toEqual([...methods, ...additions, IPC.unsubscribe].sort())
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
