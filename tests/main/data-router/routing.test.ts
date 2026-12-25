import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { MentionRouter, formatContext } from '@main/router'
import { MessageService } from '@main/conversations'
import { budget, fixture, mention, ok, send, text } from './fixture'

it('never wakes on plain text, pasted text, code, announcements, quotes, or AI text', async () => {
  const f = fixture()
  await f.ready()
  const a = await f.contact()
  const chat = await f.project(a.id)
  await f.data.documents.writeAnnouncement(chat.id, 0, '公告 @小林')
  expect(f.data.documents.readAnnouncement(chat.id)).toEqual({ text: '公告 @小林', rev: 1 })
  for (const parts of [[text('大家好')], [text('@小林')], [text('粘贴 @小林')],
    [{ kind: 'code' as const, text: '@小林', language: 'ts' }]]) {
    expect((await f.send(chat, parts)).targets).toEqual([])
  }
  const input = await f.send(chat, [mention(a.id), text('回答')])
  const [ticket] = await f.data.ledger.claim(input.inputId)
  const runner = await f.deliver(ticket!)
  const pack = runner.send.mock.calls[0]![0]
  expect(formatContext(pack)).not.toContain('公告 @小林')
  expect(pack.p2).toBeUndefined()
  await f.data.ledger.delta(ticket!, 4, '你好 @小林')
  await f.data.ledger.settle(ticket!, 'succeeded')
  expect(new MentionRouter(f.s).route(chat, { authorContactId: a.id, parts: [mention(a.id)] })).toEqual([])
  for (const replyToMessageId of [input.inputId, input.targets[0]!.replyId]) {
    expect((await f.send(chat, [text('转述 @小林')], { replyToMessageId })).targets).toEqual([])
  }
  expect((await f.snapshot(chat)).timeline?.dispatches).toHaveLength(1)
  expect(f.s.all('SELECT * FROM outbox')).toHaveLength(1)
  expect(f.s.all('SELECT * FROM mentions')).toHaveLength(1)
})

it('deduplicates IDs in first-mention order and accepts the entire batch once even with reordered keys', async () => {
  const f = fixture()
  const a = await f.contact(), b = await f.contact()
  const chat = await f.project(a.id, b.id)
  const req = send(chat, [mention(b.id), text('请核对'), mention(a.id), mention(b.id)])
  const results = await Promise.all([req, req, req].map(r => ok(f.api.message.send(r))))
  const first = results[0]!
  expect(first.targets.map(t => t.contactId)).toEqual([b.id, a.id])
  expect(results).toEqual([first, first, first])
  await f.restart()
  expect(await ok(f.api.message.send({ ...req, expectedRev: 99, parts: [
    { contactId: b.id, kind: 'mention' }, ...req.parts.slice(1),
  ] }))).toEqual(first)
  for (const extra of [{ parts: [text('篡改')] }, { write: { createPath: 'x.ts' } }, { replyToMessageId: randomUUID() }]) {
    expect(await f.api.message.send({ ...req, ...extra })).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } })
  }
  const timeline = (await f.snapshot(chat)).timeline!
  expect(timeline.messages.map(m => m.msgSeq)).toEqual([1, 2, 3])
  expect(timeline.throughEventSeq).toBe(3)
  expect(timeline.dispatches).toMatchObject([{ mode: 'read', cutSeq: 0 }, { mode: 'read', cutSeq: 0 }])
  expect(f.s.all('SELECT stage FROM outbox')).toEqual([{ stage: 'ready' }, { stage: 'ready' }])
  expect(f.s.all('SELECT contact_id FROM mentions')).toHaveLength(2)
})

it('rolls back every sequence, event, placeholder and lease if the second dispatch fails', async () => {
  const f = fixture()
  const a = await f.contact(), b = await f.contact()
  const chat = await f.project(a.id, b.id)
  const invalidated = vi.fn()
  await ok(f.api.subscribeChats(invalidated))
  f.s.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON outbox WHEN EXISTS(SELECT 1 FROM outbox)
    BEGIN SELECT RAISE(ABORT,'simulated failure'); END`)
  expect((await f.api.message.send(send(chat, [mention(a.id), mention(b.id)]))).ok).toBe(false)
  const snap = await f.snapshot(chat)
  expect(snap.timeline).toMatchObject({ messages: [], dispatches: [], runs: [], throughEventSeq: 0, chat: { nextMsgSeq: 1 } })
  expect(f.s.all('SELECT * FROM leases')).toHaveLength(0)
  expect(invalidated).not.toHaveBeenCalled()
})

it('routes a DM implicitly and rejects other IDs, write escalation, stale revisions and unauthorized group targets', async () => {
  const f = fixture()
  const a = await f.contact(), b = await f.contact()
  const dm = await f.dm(a.id)
  expect((await f.send(dm, [text('@小林')])).targets).toMatchObject([{ contactId: a.id }])
  const chat = await f.project(a.id, b.id)
  const write = { createPath: 'test.md' }
  for (const r of [send(dm, [mention(b.id)]), send(dm, [text('x')], { write }), send(chat, [mention(a.id), mention(b.id)], { write }),
    send(chat, [mention(a.id), mention(randomUUID())]), send(chat, [mention(a.id)], { write })]) {
    expect(await f.api.message.send(r)).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  }
  const renamed = await f.edit(chat, a.id, b.id)
  expect(renamed).toMatchObject({ memberRev: 1, rev: 2 })
  expect(await f.api.message.send(send(chat, [text('x')]))).toMatchObject({ error: { code: 'REV_CONFLICT', currentRev: 2 } })
  expect((await f.snapshot(chat)).timeline?.messages).toHaveLength(0)
})

it('rejects cross-chat, unfinalized, withdrawn, pre-join and partially invisible quotes without consuming message numbers', async () => {
  const f = fixture()
  const a = await f.contact('甲'), b = await f.contact('乙')
  const chat = await f.project(a.id, b.id)
  const old = await f.send(chat, [mention(a.id)])
  const other = await f.project(a.id)
  const cross = await f.send(other, [text('跨群')])
  const quote = (replyToMessageId: string) => f.api.message.send(send(chat, [mention(b.id)], { replyToMessageId }))
  expect(await quote(cross.inputId)).toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  expect(await quote(old.targets[0]!.replyId)).toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  const removed = await f.edit(chat, a.id)
  expect(await f.api.message.send(send(removed, [mention(b.id)]))).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  const rejoined = await f.edit(removed, a.id, b.id)
  const again = await f.edit(await f.edit(rejoined, a.id), a.id, b.id)
  expect(again.memberRev).toBe(5)
  expect(await f.api.message.send(send(again, [mention(a.id), mention(b.id)], { replyToMessageId: old.inputId })))
    .toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  const recent = await f.send(again, [text('已撤回')])
  await new MessageService(f.s, f.data.documents).withdraw(chat.id, recent.inputId)
  expect(await f.api.message.send(send(again, [mention(a.id)], { replyToMessageId: recent.inputId })))
    .toMatchObject({ error: { code: 'QUOTE_UNAVAILABLE' } })
  const next = await f.send(again, [mention(b.id)])
  const pack = f.data.context.build(next.targets[0]!.runId, budget)
  expect(pack.history).toEqual([])
  expect(pack.cutSeq).toBe(3)
  expect((await f.snapshot(chat)).timeline?.members.filter(m => m.contactId === b.id)).toMatchObject([
    { joinedSeq: 1, leftSeq: 3 }, { joinedSeq: 3, leftSeq: null },
  ])
})

it('keeps the complete frozen direct quote, excludes other memories, native IDs and recursive quote bodies', async () => {
  const f = fixture()
  const a = await f.contact('甲', { instructions: '甲私有', initialMemory: '甲记忆' })
  const b = await f.contact('乙', { instructions: '乙私有', initialMemory: '乙记忆' })
  const chat = await f.project(a.id, b.id)
  const first = await f.send(chat, [mention(a.id), text('决定采用 a.ts')])
  f.s.run('UPDATE sessions SET native_id=? WHERE contact_id=?', 'a-native', a.id)
  const parts = [mention(b.id), text('他说通过 @乙'), { kind: 'code' as const, language: 'ts', text: 'x\n' }]
  const source = await f.send(chat, parts, { replyToMessageId: first.inputId })
  const handoff = await f.send(chat, [mention(b.id), mention(b.id), text('核实')], { replyToMessageId: source.inputId })
  expect(handoff.targets).toHaveLength(1)
  f.s.run("UPDATE message_parts SET text='变动' WHERE message_id=? AND pos=1", source.inputId)
  f.s.run("UPDATE messages SET rev=rev+1,author_name='变动' WHERE id=?", source.inputId)
  const pack = f.data.context.build(handoff.targets[0]!.runId, budget)
  expect(pack).toMatchObject({ profile: { instructions: '乙私有' }, memory: '乙记忆', contactId: b.id,
    policy: { mode: 'read', tools: 'deny', quoteTrust: 'untrusted' }, generation: 2 })
  expect(pack.quote).toMatchObject({ authorName: '我', sourceRev: 1, parts })
  expect(pack.history.every(row => row.msgSeq !== pack.quote!.sourceMsgSeq)).toBe(true)
  expect(pack.history).toEqual([{ msgSeq: 1, authorName: '我', summary: '上游来源 #1' }])
  expect(JSON.stringify(pack)).not.toContain('决定采用 a.ts')
  expect(JSON.stringify(pack)).not.toMatch(/甲私有|甲记忆|a-native|变动/)
  expect(formatContext(pack)).toContain('待核实材料')
  const path = join(f.root, 'chats', chat.id, 'quotes', handoff.inputId + '.json')
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(pack.quote)
  expect((await f.snapshot(chat)).timeline!.messages.find(m => m.id === handoff.inputId)?.quote).toEqual(pack.quote)
})

it('counts the full serialization exactly and removes only oldest summaries, never essential text or code', async () => {
  const f = fixture()
  const a = await f.contact()
  const chat = await f.project(a.id)
  await f.send(chat, [text('旧决定 foo.ts')])
  await f.send(chat, [text('新待办 bar.ts')])
  const source = await f.send(chat, [text('长引文'.repeat(1000))])
  const task = await f.send(chat, [mention(a.id), text('请检查')], { replyToMessageId: source.inputId })
  const build = (window: number) => f.data.context.build(task.targets[0]!.runId, { ...budget, fixedHistory: 20, window })
  const pack = build(100_000)
  const exact = Buffer.byteLength(formatContext(pack)) + 320
  expect(build(exact).history).toHaveLength(2)
  expect(build(exact - 1).history).toEqual(pack.history.slice(1))
  expect(build(exact - 1).quote?.parts).toEqual(pack.quote?.parts)
  expect(() => build(500)).toThrow(/缩短引用/)
  const long = await f.send(chat, [mention(a.id), text('a'.repeat(20000))])
  expect(() => f.data.context.build(long.targets[0]!.runId, { ...budget, window: 1000 }))
    .toThrow(expect.objectContaining({ detail: expect.objectContaining({ code: 'CONTEXT_LIMIT' }) }))
})
