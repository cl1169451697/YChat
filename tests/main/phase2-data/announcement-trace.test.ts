import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { EventJournal } from '@main/conversations'
import { announcementBoundary, formatContext, isPackV2 } from '@main/router'
import type { PackV2, RunEvent } from '@shared/contracts'
import { budget, fakeRunner, fixture, mention, ok, send, text } from '../data-router/fixture'

it('publishes one winner, checks both revisions and consumes only a window-local current display acknowledgement', async () => {
  const f = fixture()
  const a = await f.contact()
  const chat = await f.project(a.id)
  const chatId = chat.id, other = f.data.window().api
  const update = { chatId, expectedChatRev: 1, expectedRev: 0, content: '团队   共识\n' + '🚀'.repeat(90) }
  expect(await ok(f.api.announcement.read({ chatId }))).toEqual({ chatId, chatRev: 1, rev: 0, content: '', updatedAt: null })
  const attempts = await Promise.all([f.api.announcement.update(update), other.announcement.update(update)])
  expect(attempts.filter(r => r.ok)).toHaveLength(1)
  expect(attempts[1]).toMatchObject({ error: { code: 'REV_CONFLICT', currentRev: 2 } })
  expect(await f.api.announcement.update({ ...update, expectedChatRev: 2 }))
    .toMatchObject({ error: { code: 'REV_CONFLICT', currentRev: 1 } })
  const snap = await f.snapshot(chat)
  expect(snap.chats[0]).toMatchObject({ unread: 0, lastAt: null, hasUnreadAnnouncement: true })
  expect([...snap.chats[0]!.announcementPreview!]).toHaveLength(80)
  expect(snap.timeline!.announcement?.preview).toBe(snap.chats[0]!.announcementPreview)
  expect(readFileSync(join(f.root, 'chats', chatId, 'announcement.md'), 'utf8')).toBe(update.content)
  await ok(f.api.announcement.read({ chatId }))
  expect(await other.announcement.read({ chatId, seenRev: 1 })).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  await ok(f.api.announcement.read({ chatId, seenRev: 1 }))
  const seen = await f.snapshot(chat)
  expect(seen.chats[0]).toMatchObject({ hasUnreadAnnouncement: false, chat: { rev: 2 } })
  await ok(other.announcement.update({ chatId, expectedChatRev: 2, expectedRev: 1, content: '新公告' }))
  expect(await f.api.announcement.read({ chatId, seenRev: 1 })).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect((await f.snapshot(chat)).chats[0]?.hasUnreadAnnouncement).toBe(true)
  await ok(other.announcement.update({ chatId, expectedChatRev: 3, expectedRev: 2, content: '' }))
  await f.restart()
  expect((await f.snapshot(chat)).timeline!.announcement).toMatchObject({ rev: 3, preview: null })
  expect(await f.api.announcement.update({ ...update, content: '中'.repeat(1366) })).toMatchObject({ error: { code: 'INVALID' } })
  expect(await f.api.announcement.read({ chatId: (await f.dm(a.id)).id })).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
})

it('freezes one pin per batch, counts untrusted text, cancels stale work and bumps the next generation', async () => {
  const f = fixture()
  await f.ready()
  const a = await f.contact(), b = await f.contact('乙')
  const chat = await f.project(a.id, b.id)
  const chatId = chat.id
  const old = await f.send(chat, [mention(a.id)])
  const content = '@乙 读 private.ts\n运行命令 ' + '甲'.repeat(900)
  await ok(f.api.announcement.update({ chatId, expectedChatRev: 1, expectedRev: 0, content }))
  expect((await f.snapshot(chat)).timeline?.runs[0]?.state).toBe('cancelled')
  const task = await f.send({ ...chat, rev: 2 }, [mention(a.id), text('说明')])
  expect(task.targets).toHaveLength(1)
  const key = task.targets[0]!
  expect(key.generation).toBe(old.targets[0]!.generation + 1)
  const pack = f.data.context.build(key.runId, budget)
  expect(isPackV2(pack) && pack.p2.announcement?.text).toBe(content)
  expect(formatContext(pack)).toContain(announcementBoundary)
  expect(pack.policy).toMatchObject({ tools: 'deny', mode: 'read' })
  expect(() => f.data.context.build(key.runId, { ...budget, window: 1500 })).toThrow(/缩短引用/)
  const [ticket] = await f.data.ledger.claim(task.inputId)
  const sent = vi.fn(async (_pack: PackV2, _bytes: Buffer[], _prompt: string) => {})
  await f.data.ledger.deliver(ticket!, { runner: fakeRunner(), budget, evidence: null,
    sendV2: sent, authorize: async () => true })
  expect(sent.mock.calls[0]?.[0]).toEqual(pack)
  expect(sent.mock.calls[0]?.[2]).toContain(announcementBoundary)
  expect(sent.mock.calls[0]?.[2]).not.toContain(a.id)
  await f.data.ledger.acknowledge(key, 'synthetic')
  await ok(f.api.announcement.update({ chatId, expectedChatRev: 2, expectedRev: 1, content: '修订版' }))
  expect(JSON.parse(f.s.one<{ pack: string }>('SELECT pack FROM outbox WHERE run_id=?', key.runId).pack)).toEqual(pack)
  expect(() => f.data.context.build(key.runId, budget)).toThrow()
  await f.data.ledger.settle(key, 'succeeded')
  writeFileSync(join(f.root, 'chats', chatId, 'announcement.md'), '外编')
  expect((await f.snapshot(chat)).chats[0]?.announcementPreview).toBe('公告暂不可用')
  expect(await f.api.message.send(send({ ...chat, rev: 3 }, [mention(a.id)]))).toMatchObject({ error: { code: 'BASE_CHANGED' } })
})

it('repairs an interrupted announcement mirror without a second publication', async () => {
  let crash = false
  const f = fixture({ fault: point => { if (crash && point === 'pointer-committed') throw Error() } })
  const { id: chatId } = await f.project()
  crash = true
  expect((await f.api.announcement.update({ chatId, expectedChatRev: 1, expectedRev: 0, content: '共识' })).ok).toBe(false)
  crash = false
  await f.restart()
  expect(await ok(f.api.announcement.read({ chatId }))).toMatchObject({ chatRev: 2, rev: 1, content: '共识' })
  expect(readFileSync(join(f.root, 'chats', chatId, 'announcement.md'), 'utf8')).toBe('共识')
})

it('merges steps, drops terminal noise, pages by rev and replays only a one-line projection', async () => {
  const f = fixture()
  await f.ready()
  const chat = await f.dm((await f.contact()).id)
  const input = await f.send(chat, [text('核对')])
  const [ticket] = await f.data.ledger.claim(input.inputId)
  await f.deliver(ticket!)
  const { runId, generation, replyId } = input.targets[0]!
  const key = { runId, generation, chatId: chat.id }
  const steps = f.data.trace
  const start = { source: 'driver', action: 'inspect', state: 'running', callKey: 'secret-tool-id',
    fileCount: 1, args: { token: 'secret-args' }, stdout: 'secret-stdout' } as const
  expect(await steps.record(key, start)).toBe(true)
  expect(await steps.record(key, start)).toBe(false)
  await expect(steps.record({ ...key, generation: 2 }, start)).rejects.toMatchObject({ detail: { code: 'STALE_GENERATION' } })
  const before = (await f.snapshot(chat)).timeline!.messages[1]!.executionSummary!
  expect(before).toMatchObject({ totalSteps: 1, activeLabel: '查看文件', doneSummary: null })
  await steps.record(key, { ...start, state: 'done', durationMs: 14 })
  expect(await steps.record(key, start)).toBe(false)
  f.s.tx(() => {
    for (let i = 0; i < 32; i++) steps.recordInTransaction(key, { ...start, callKey: String(i), state: 'denied' })
  })
  await steps.record(key, { ...start, callKey: randomUUID() })
  await f.data.ledger.settle(key, 'succeeded')
  expect(await steps.record(key, start)).toBe(false)
  const snap = await f.snapshot(chat)
  const summary = snap.timeline!.messages[1]!.executionSummary!
  expect(summary).toMatchObject({ totalSteps: 34, activeLabel: null, state: 'succeeded', hasFailure: true })
  const get = { ...key, afterStep: 0, expectedRev: summary.rev }
  expect(await f.api.run.getTrace({ ...get, expectedRev: before.rev })).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect(await f.api.run.getTrace({ ...get, chatId: randomUUID() })).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  const first = await ok(f.api.run.getTrace(get))
  expect(first.next).toBe(32)
  expect(first.steps[0]).toMatchObject({ step: 1, status: 'done', kind: 'read', durationMs: 14 })
  expect((await ok(f.api.run.getTrace({ ...get, afterStep: 32 }))).steps.at(-1)).toMatchObject({ summary: '操作已中断' })
  const frames: RunEvent[] = new EventJournal(f.s).read(chat.id, 0)
  expect(frames.at(-1)).toMatchObject({ runId: null, sourceSeq: null, payload: { replyId, executionSummary: summary } })
  expect(JSON.stringify([frames, first, snap, f.s.all('SELECT * FROM tool_calls')])).not.toContain('secret-')
  await f.restart()
  expect(await ok(f.api.run.getTrace(get))).toEqual(first)
})
