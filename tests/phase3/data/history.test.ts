import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { changed } from '@main/conversations'
import { cliViews } from '@main/onboarding'
import { ok, setup } from './fixture'

it.each([501, 2000])('walks %i messages once, uses the sequence index and preserves V2 full reads', async count => {
  const f = setup()
  const { chatId, ids } = f.project(count)
  const plan = f.s.all<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT id,msg_seq FROM messages
    WHERE chat_id=? AND msg_seq<? ORDER BY msg_seq DESC LIMIT ?`, chatId, count, 51)
  expect(plan.some(p => /SEARCH .*INDEX.*msg_seq/.test(p.detail))).toBe(true)
  const start = performance.now()
  const first = ok(await f.snapshot({ chatId })).timeline!
  const firstMs = performance.now() - start
  expect(first.messages).toHaveLength(50)
  expect(first.hasMoreAfter).toBe(false)
  const result = first.messages.map(m => m.id)
  let beforeMsgSeq = first.oldestLoadedMsgSeq!
  const elapsed: number[] = []
  while (beforeMsgSeq > 1) {
    const then = performance.now()
    const page = ok(await f.messages.listBefore({ chatId, beforeMsgSeq }))
    elapsed.push(performance.now() - then)
    expect(page.newestLoadedMsgSeq).toBe(beforeMsgSeq - 1)
    expect(page.hasMoreAfter).toBe(true)
    expect(page.hasMoreBefore).toBe(beforeMsgSeq > 51)
    expect(page.messages.length).toBe(Math.min(50, beforeMsgSeq - 1))
    beforeMsgSeq = page.oldestLoadedMsgSeq!
    result.unshift(...page.messages.map(m => m.id))
  }
  expect(result).toEqual(ids)
  expect(ok(await f.messages.listBefore({ chatId, beforeMsgSeq: 1 }))).toMatchObject({
    messages: [], hasMoreAfter: true, hasMoreBefore: false, oldestLoadedMsgSeq: null, newestLoadedMsgSeq: null,
  })
  const p95 = elapsed.sort((a, b) => a - b)[Math.ceil(elapsed.length * 0.95) - 1]!
  console.info('history', { count, pages: elapsed.length + 1, firstMs, p95 })
  expect(p95).toBeLessThan(150)
  expect(ok(await f.data.window().api.snapshot({ chatId })).timeline?.messages).toHaveLength(count)
})

it('refuses duplicate sequences and reads sparse pages by actual row boundaries', async () => {
  const f = setup(), { chatId } = f.project(5)
  expect(() => f.s.run("UPDATE messages SET msg_seq=1 WHERE chat_id=? AND msg_seq=3", chatId)).toThrow()
  f.s.run('UPDATE messages SET msg_seq=10 WHERE chat_id=? AND msg_seq=5', chatId)
  f.s.run('UPDATE message_scope SET withdrawn=1 WHERE message_id IN (SELECT id FROM messages WHERE msg_seq=4)')
  expect(ok(await f.snapshot({ chatId, limit: 2 })).timeline?.messages.map(m => m.msgSeq)).toEqual([3, 10])
  expect(ok(await f.messages.listBefore({ chatId, beforeMsgSeq: 3 })).messages.map(m => m.msgSeq)).toEqual([1, 2])
})

it('locates only displayed quotes, trims both edges and keeps the previous-page cursor independent', async () => {
  const f = setup()
  const { chatId, quote, ids } = f.project(2000)
  quote(2000, 1999)
  quote(1999, 2)
  quote(1998, 777)
  quote(1900, 650)
  ok(await f.snapshot({ chatId }))
  const jump = (targetMsgSeq: number, radius?: number) =>
    f.messages.loadAround({ chatId, targetMsgSeq, ...radius !== undefined ? { radius } : {} })
  expect(ok(await jump(2))).toMatchObject({ oldestLoadedMsgSeq: 1, newestLoadedMsgSeq: 27, hasMoreBefore: false })
  expect(ok(await jump(1999))).toMatchObject({ oldestLoadedMsgSeq: 1974, newestLoadedMsgSeq: 2000, hasMoreAfter: false })
  const middle = ok(await jump(777, 50))
  expect(middle.messages).toHaveLength(101)
  expect(middle.messages[50]?.id).toBe(ids[776])
  expect(await jump(650)).toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  expect(await jump(555)).toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  ok(await f.messages.listBefore({ chatId, beforeMsgSeq: 1951, limit: 100 }))
  expect(ok(await jump(650, 1)).messages).toHaveLength(3)
  f.s.run('UPDATE message_scope SET withdrawn=1 WHERE message_id=?', ids[776]!)
  expect(await jump(777)).toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  f.s.run('UPDATE workspaces SET binding_rev=binding_rev+1')
  expect(await jump(2)).toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
})

it('rejects forged, repeated, cross-window and obsolete page requests', async () => {
  const f = setup(), { chatId } = f.project(200), other = f.project(100)
  const args = { chatId, beforeMsgSeq: 151 }
  const denied = { error: { code: 'UNAUTHORIZED' } }
  ok(await f.snapshot({ chatId }))
  expect(await f.window().messages.listBefore(args)).toMatchObject(denied)
  expect(await f.messages.listBefore({ ...args, beforeMsgSeq: 150 })).toMatchObject(denied)
  const [a, b] = await Promise.all([f.messages.listBefore(args), f.messages.listBefore(args)])
  expect(a.ok).toBe(true)
  expect(b).toMatchObject(denied)
  const stale = f.messages.listBefore({ chatId, beforeMsgSeq: 101 })
  ok(await f.snapshot({ chatId: other.chatId }))
  expect(await stale).toMatchObject(denied)
  expect(await f.messages.loadAround({ chatId, targetMsgSeq: 1 })).toMatchObject(denied)
  f.historyPorts.visible = () => false
  expect(await f.messages.listBefore({ chatId: other.chatId, beforeMsgSeq: 51 })).toMatchObject(denied)
  f.historyPorts.visible = () => true
  expect(await f.messages.listBefore({ chatId: other.chatId, beforeMsgSeq: 51 })).toMatchObject(denied)
  f.controller.abort()
  expect(await f.snapshot({ chatId })).toMatchObject(denied)
})

it('reports empty bounds and rejects invalid shapes, cursors, limits and radii', async () => {
  const f = setup(), { chatId } = f.project()
  expect(ok(await f.snapshot({})).timeline).toBeNull()
  expect(ok(await f.snapshot({ chatId })).timeline).toMatchObject({
    oldestLoadedMsgSeq: null, newestLoadedMsgSeq: null, hasMoreBefore: false, hasMoreAfter: false,
  })
  for (const promise of [
    f.snapshot({ chatId, limit: 101 }), f.snapshot({ chatId, limit: 1.2 }),
    f.messages.listBefore({ chatId, beforeMsgSeq: 0 }), f.messages.listBefore({ chatId, beforeMsgSeq: 1, limit: 0 }),
    f.messages.loadAround({ chatId, targetMsgSeq: 1, radius: 51 }), f.messages.loadAround({ chatId, targetMsgSeq: 1, radius: 0 }),
  ]) expect(await promise).toMatchObject({ error: { code: 'INVALID' } })
})

it('keeps subscribed events and global read positions independent of page watermarks', async () => {
  const f = setup(), { chatId } = f.project(120)
  const events: number[] = []
  const win = f.data.window()
  const end = ok(await win.api.subscribe(chatId, 0, evt => events.push(ok(evt).eventSeq)))
  ok(await f.snapshot({ chatId }))
  f.s.tx(() => changed(f.s, chatId, 'settings'))
  expect(ok(await f.messages.listBefore({ chatId, beforeMsgSeq: 71 })).throughEventSeq).toBe(1)
  f.s.tx(() => changed(f.s, chatId, 'settings'))
  expect(events).toEqual([1, 2])
  expect(f.s.one<{ lastReadMsgSeq: number }>('SELECT last_read_msg_seq FROM conversations WHERE id=?', chatId).lastReadMsgSeq).toBe(0)
  end()
  win.dispose()
})

it('projects only dispatches and runs for replies on this page, with historical avatar grants', async () => {
  const f = setup(), win = f.data.window()
  const avatar = ok(await win.api.avatar.presets())[0]!
  const c = ok(await f.apply({ op: 'create', expectedRev: 0, value: { displayName: '开发', avatarAssetId: avatar,
    instructions: '', groupId: null, sortKey: 1, endpointId: cliViews(f.s)[0]!.id } }))
  const chat = ok(await win.api.conversation.apply({ op: 'create', expectedRev: 0, value: { kind: 'dm', contactId: c.id } }))
  const chatId = chat.id
  for (let i = 0; i < 2; i++) ok(await win.api.message.send({ chatId, expectedRev: chat.rev, clientMsgId: randomUUID(),
    parts: [{ kind: 'text', text: '测试' }] }))
  ok(await f.apply({ op: 'delete', id: c.id, expectedRev: c.rev }))
  const first = ok(await f.snapshot({ chatId, limit: 1 })).timeline!
  expect(first.dispatches.map(d => d.replyId)).toEqual([first.messages[0]!.id])
  expect(first.runs.map(r => r.dispatchId)).toEqual([first.dispatches[0]!.id])
  f.grants.clear()
  const old = ok(await f.messages.listBefore({ chatId, beforeMsgSeq: 4, limit: 2 }))
  expect(old.dispatches.map(d => d.replyId)).toEqual([old.messages[0]!.id])
  expect(old.runs.map(r => r.dispatchId)).toEqual([old.dispatches[0]!.id])
  expect(old.archivedContacts.map(c => c.avatarAssetId)).toEqual([avatar])
  expect(f.grants.has(avatar)).toBe(true)
  win.dispose()
})
