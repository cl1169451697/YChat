import { closeSync, ftruncateSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { MessagePart } from '@shared/contracts'
import { budget, fakeRunner, fixture, mention, ok, text } from '../data-router/fixture'

it('derives only fixed preferences from successful human input and commits exactly one explicitly chosen phrase', async () => {
  const f = fixture()
  await f.ready()
  const { id: contactId } = await f.contact('甲', { initialMemory: '已有记忆' })
  const chat = await f.dm(contactId)
  const prefer = async (sentence: string) => {
    const task = await f.send(chat, [text(sentence)])
    const [ticket] = await f.data.ledger.claim(task.inputId)
    await f.deliver(ticket!)
    await f.data.ledger.delta(ticket!, 4, '以后请用英文回复')
    await f.data.ledger.settle(ticket!, 'succeeded')
    return (await f.snapshot(chat)).timeline!.messages.at(-1)!.suggestion
  }
  const card = await prefer('以后记住，默认用中文回复')
  expect(card).toMatchObject({ contactId, preference: 'zh', content: '默认用中文回复' })
  const decide = f.api.contacts.decideSuggestion
  const op = { suggestionId: card!.id, contactId, expectedRev: 1, expectedPersonaRev: 1, action: 'remember' } as const
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  expect(readFileSync(path, 'utf8')).toBe('已有记忆')
  expect((await decide({ ...op, editedContent: '请用英文回答' })).ok).toBe(false)
  expect(await decide({ ...op, expectedPersonaRev: 2 })).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect(await decide({ ...op, expectedRev: 2 })).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  const results = await Promise.all([decide({ ...op, editedContent: '请用中文回答' }), decide(op)])
  expect(results[0]).toMatchObject({ data: { rev: 2, status: 'accepted' } })
  expect(results[1]?.ok).toBe(false)
  expect((await f.snapshot(chat)).timeline!.messages.at(-1)?.suggestion).toBeNull()
  expect(await prefer('以后请用中文回复')).toBeNull()
  const second = await prefer('我偏好简短回答')
  expect(await ok(decide({ ...op, action: 'dismiss', expectedPersonaRev: 2, suggestionId: second!.id })))
    .toEqual({ rev: 2, status: 'dismissed' })
  await f.restart()
  expect(readFileSync(path, 'utf8')).toBe('已有记忆\n请用中文回答')
  expect(JSON.stringify(await f.snapshot(chat))).not.toContain('已有记忆')
  expect(f.s.all('SELECT stage FROM memory_suggestions ORDER BY rowid')).toEqual([{ stage: 'accepted' }, { stage: 'dismissed' }])
})

it('rejects AI-only phrases, announcements, quotes, forwarded links, code, multi-part, multi-target and failed inputs', async () => {
  const f = fixture()
  await f.ready()
  const a = await f.contact(), b = await f.contact('乙')
  const chat = await f.project(a.id, b.id)
  const sentence = '以后请用中文回复'
  await ok(f.api.announcement.update({ chatId: chat.id, expectedChatRev: 1, expectedRev: 0, content: sentence }))
  chat.rev++
  const source = await f.send(chat, [text(sentence)])
  const run = async (parts: MessagePart[], quote = false, fail = false) => {
    const task = await f.send(chat, [mention(a.id), ...parts], quote ? { replyToMessageId: source.inputId } : {})
    const tickets = await f.data.ledger.claim(task.inputId)
    for (const key of tickets) {
      await f.data.ledger.deliver(key, { budget, runner: fakeRunner(),
        evidence: null, sendV2: async () => {}, authorize: async () => true })
      await f.data.ledger.acknowledge(key, 'ack')
      await f.data.ledger.delta(key, 4, sentence)
      await f.data.ledger.settle(key, fail ? 'failed' : 'succeeded')
    }
  }
  await run([text('请看')])
  await run([text(sentence)], true)
  await run([{ kind: 'code', language: 'ts', text: sentence }])
  await run([text(sentence), text('')])
  await run([text('https://a.invalid/ ' + sentence)])
  await run([text(sentence), mention(b.id)])
  await run([text(sentence)], false, true)
  expect(f.s.all('SELECT * FROM memory_suggestions')).toEqual([])
  await run([text('统一采用简短回答')])
  expect((await f.snapshot(chat)).timeline?.messages.at(-1)?.suggestion).toMatchObject({ preference: 'brief' })
  await f.edit(chat, b.id)
  expect((await f.snapshot(chat)).timeline?.messages.at(-1)?.suggestion).toBeNull()
})

it.each(['keep', 'external', 'merge'] as const)('resolves %s with a private backup, fresh revision and clean restart', async choice => {
  const f = fixture({}, { phase2: true })
  const { id: contactId } = await f.contact('甲', { initialMemory: '原版' })
  const dir = join(f.root, 'contacts', contactId), path = join(dir, 'memory.md')
  writeFileSync(path, '外编\r\n')
  const api = f.api.contacts
  const result = await api.writeMemory({ contactId, expectedRev: 1, memory: '不能覆盖' })
  expect(result).toMatchObject({ error: { code: 'BASE_CHANGED' } })
  expect(JSON.stringify(result)).not.toContain('conflict-')
  const pair = await ok(api.readMemory({ contactId }))
  expect(pair).toMatchObject({ memory: '原版', rev: 1, conflict: { externalContent: '外编\r\n', externalUpdatedAt: expect.any(Number) } })
  const conflictId = pair.conflict!.conflictId
  const op = { contactId, conflictId, expectedRev: 1, ...(choice === 'merge' ? { choice, memory: '合并' } : { choice }) }
  expect(await f.data.window().api.contacts.resolveMemoryConflict(op)).toMatchObject({ error: { code: 'MEMORY_CONFLICT_STALE' } })
  const memory = choice === 'merge' ? '合并' : choice === 'keep' ? '原版' : '外编\r\n'
  expect(await ok(api.resolveMemoryConflict(op))).toEqual({ rev: 2, memory, remaining: false })
  expect((await api.resolveMemoryConflict(op)).ok).toBe(false)
  expect(readdirSync(dir).filter(file => file.includes('conflict'))).toEqual([])
  expect(f.s.get('SELECT stage,choice FROM memory_resolutions')).toEqual({ stage: 'installed', choice })
  await f.restart()
  expect(await ok(f.api.contacts.readMemory({ contactId }))).toEqual({ memory, rev: 2, conflict: null })
  expect(readFileSync(path, 'utf8')).toBe(memory)
  expect(f.s.get('SELECT issue,archive,mirror_pending_repair FROM mirror_status m JOIN personas p ON m.doc_id=p.memory_doc'))
    .toEqual({ issue: null, archive: null, mirrorPendingRepair: 0 })
})

it('burns short-lived tickets and detects inode swaps, old-fd writes and pending installation on restart', async () => {
  let now = 100, crash = false
  const f = fixture({ now: () => now, fault: p => { if (crash && p === 'pointer-committed') throw Error('crash') } },
    { phase2: true })
  const { id: contactId } = await f.contact('甲', { initialMemory: '原版' })
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  writeFileSync(path, '编辑')
  const read = () => ok(f.api.contacts.readMemory({ contactId }))
  const decide = (conflictId: string) => f.api.contacts.resolveMemoryConflict({ contactId, expectedRev: 1, choice: 'keep', conflictId })
  const expired = await read()
  now += 300_000
  expect(await decide(expired.conflict!.conflictId)).toMatchObject({ error: { code: 'MEMORY_CONFLICT_STALE' } })
  const stale = await read()
  writeFileSync(path + '.new', '编辑')
  renameSync(path + '.new', path)
  expect(await decide(stale.conflict!.conflictId)).toMatchObject({ error: { code: 'MEMORY_CONFLICT_STALE' } })
  const fd = openSync(path, 'r+')
  try {
    crash = true
    expect((await decide((await read()).conflict!.conflictId)).ok).toBe(false)
    crash = false
    await f.restart()
    expect(await read()).toEqual({ memory: '原版', rev: 2, conflict: null })
    ftruncateSync(fd, 0)
    writeFileSync(fd, '另一次迟写')
    await f.restart()
    expect(await read()).toMatchObject({ memory: '原版', rev: 2, conflict: { externalContent: '另一次迟写' } })
  } finally { closeSync(fd) }
})

it('preserves a second external edit during resolution and drains both registered conflicts in order', async () => {
  let overwrite = ''
  const f = fixture({ fault: point => {
    if (point === 'mirror-before-link' && overwrite) writeFileSync(overwrite, '第二次外编')
  } }, { phase2: true })
  const { id: contactId } = await f.contact('甲', { initialMemory: '原版' })
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  writeFileSync(path, '第一次外编')
  const read = () => ok(f.api.contacts.readMemory({ contactId }))
  const decide = async (choice: 'keep' | 'external') => {
    const { rev: expectedRev, conflict } = await read()
    return f.api.contacts.resolveMemoryConflict({ contactId, expectedRev, choice, conflictId: conflict!.conflictId })
  }
  overwrite = path
  expect(await decide('keep')).toMatchObject({ error: { code: 'MEMORY_CONFLICT_STALE' } })
  overwrite = ''
  await f.restart()
  expect(await read()).toMatchObject({ rev: 2, conflict: { externalContent: '第一次外编' } })
  expect(await decide('keep')).toMatchObject({ data: { remaining: true, rev: 3 } })
  expect(await read()).toMatchObject({ rev: 3, conflict: { externalContent: '第二次外编' } })
  expect(await decide('external')).toMatchObject({ data: { remaining: false, rev: 4 } })
  await f.restart()
  expect(await read()).toEqual({ rev: 4, conflict: null, memory: '第二次外编' })
})

it('does not append from an expired suggestion or over an external change', async () => {
  let now = 10
  const f = fixture({ now: () => now }, { phase2: true })
  await f.ready()
  const { id: contactId } = await f.contact()
  const chat = await f.dm(contactId)
  const task = await f.send(chat, [text('长期规范：详细回答')])
  const [ticket] = await f.data.ledger.claim(task.inputId)
  await f.deliver(ticket!)
  await f.data.ledger.settle(ticket!, 'succeeded')
  const card = (await f.snapshot(chat)).timeline!.messages.at(-1)!.suggestion!
  const op = { contactId, suggestionId: card.id, action: 'remember', expectedRev: 1, expectedPersonaRev: 1 } as const
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  writeFileSync(path, '外部版')
  const conflict = await f.api.contacts.decideSuggestion(op)
  expect(conflict).toMatchObject({ error: { code: 'BASE_CHANGED' } })
  expect(JSON.stringify(conflict)).not.toContain('conflict-')
  expect(readFileSync(path, 'utf8')).toBe('外部版')
  now += 86_400_000
  expect((await f.snapshot(chat)).timeline!.messages.at(-1)?.suggestion).toBeNull()
  expect((await f.api.contacts.decideSuggestion(op)).ok).toBe(false)
  expect(f.data.documents.persona(contactId).rev).toBe(1)
})
