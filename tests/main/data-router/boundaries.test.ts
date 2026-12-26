import { resolve as resolvePath } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { endpointId, fixture, mention, ok, send, text } from './fixture'

it('notifies a restricted window only of actual visible shared-root transitions', async () => {
  const f = fixture()
  await f.ready()
  const a = await f.contact()
  const x = await f.project(a.id), y = await f.project(a.id)
  const scoped = f.data.window({ visible: id => id === x.id })
  const changed = vi.fn(), event = vi.fn()
  await ok(scoped.api.subscribeChats(changed))
  await ok(scoped.api.subscribe(x.id, 0, event))
  const first = await f.send(y, [mention(a.id)])
  expect(changed).not.toHaveBeenCalled()
  const [ticket] = await f.data.ledger.claim(first.inputId)
  expect(changed.mock.calls).toEqual([[]])
  await f.deliver(ticket!)
  await f.data.ledger.delta(ticket!, 4, '不可见的消息')
  expect(changed).toHaveBeenCalledTimes(1)
  const snap = await ok(scoped.api.snapshot({ chatId: x.id }))
  expect(snap.chats).toHaveLength(1)
  expect(snap.timeline?.workspace?.lockState).toBe('reading')
  expect(JSON.stringify(snap)).not.toContain(y.id)
  await f.data.ledger.settle(ticket!, 'succeeded')
  expect(changed.mock.calls).toEqual([[], []])
  expect(event).not.toHaveBeenCalled()
  scoped.dispose()
  await f.send(x, [text('窗口已关闭')])
  expect(changed).toHaveBeenCalledTimes(2)
  expect(event).not.toHaveBeenCalled()
})

it('rejects malformed replay frames and oversized sends without exposing storage fields', async () => {
  const f = fixture()
  const chat = await f.project()
  const large = send(chat, [text('m'.repeat(1024 * 1024))])
  expect(await f.api.message.send(large)).toMatchObject({ error: { code: 'CONTEXT_LIMIT' } })
  await f.send(chat, [text('保留')])
  const listener = vi.fn()
  f.s.run('UPDATE events SET payload=? WHERE chat_id=?', JSON.stringify({ reason: 'accepted', rev: 1, private: true }), chat.id)
  expect(await f.api.subscribe(chat.id, 0, listener)).toMatchObject({ error: { code: 'RESYNC_REQUIRED' } })
  expect(listener).not.toHaveBeenCalled()
})

it('invalidates old authorizations and prior binding content for all chats sharing a rotated grant', async () => {
  const f = fixture()
  const a = await f.contact()
  const x = await f.project(a.id), y = await f.project(a.id)
  const old = await f.send(x, [text('上一授权的私密材料'), mention(a.id)])
  await f.send(y, [mention(a.id)])
  const store = f.data.workspaces
  await expect(store.updateGrant(x.workspaceId!, 1, { ...f.grant, canonicalPath: resolvePath('/other') }))
    .rejects.toMatchObject({ detail: { code: 'BASE_CHANGED' } })
  await store.updateGrant(x.workspaceId!, 1, { ...f.grant, grantRef: randomUUID() })
  expect(f.data.ledger.pending()).toEqual([])
  expect((await f.snapshot(y)).timeline?.workspace?.bindingRev).toBe(2)
  const chat = (await f.snapshot(x)).timeline!.chat
  expect(await f.api.message.send(send(chat, [mention(a.id)], { replyToMessageId: old.inputId })))
    .toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  const task = await f.send(chat, [mention(a.id)])
  expect((await f.snapshot(x)).timeline!.dispatches.at(-1)?.bindingRev).toBe(2)
  await f.data.endpoints.configure(endpointId, 1, resolvePath('/mock/bin/new'))
  expect(await f.data.ledger.claim(task.inputId)).toEqual([])
})

it('does not hold a transaction during write consent and revalidates role revisions on return', async () => {
  const f = fixture()
  const a = await f.contact()
  const chat = await f.project(a.id)
  const win = f.data.window({ confirmWrite: async () => {
    expect(f.s.db.isTransaction).toBe(false)
    await ok(f.api.contacts.writeMemory({ contactId: a.id, memory: '更新', expectedRev: 1 }))
    return true
  } })
  const req = send(chat, [mention(a.id)], { write: { createPath: 'notes.md' } })
  expect(await win.api.message.send(req)).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect((await f.snapshot(chat)).timeline?.throughEventSeq).toBe(0)
  for (const createPath of ['/absolute', '../outside', 'a//b', '.env', 'a/./x']) {
    expect(await win.api.message.send({ ...req, write: { createPath } })).toMatchObject({ error: { code: 'UNSAFE_PATH' } })
  }
})

it('rejects unresolvable private-root overlap and malformed text without creating records', async () => {
  const f = fixture()
  const a = await f.contact()
  const denied = f.data.window({ redeem: async () => ({ ...f.grant, canonicalPath: f.s.root }) })
  expect(await denied.api.conversation.apply({ op: 'create', expectedRev: 0,
    value: { kind: 'project', title: 'test', memberIds: [a.id], pickId: randomUUID() } }))
    .toMatchObject({ error: { code: 'UNSAFE_PATH' } })
  const chat = await f.dm(a.id)
  for (const body of ['abc\0def', '\ud800']) {
    expect(await f.api.message.send(send(chat, [text(body)]))).toMatchObject({ error: { code: 'INVALID' } })
  }
  expect(f.s.all('SELECT * FROM messages')).toEqual([])
})
