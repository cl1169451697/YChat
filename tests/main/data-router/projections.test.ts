import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { AvatarStore } from '@main/storage'
import { SessionPolicy, type ResumeCheck, type SessionScope } from '@main/router'
import { avatarUrl } from '@shared/contracts'
import { fixture, mention, ok, text } from './fixture'

it('projects a stable 9 of 13, monotonic unread watermarks, lastAt and a minimal archived mapping only where needed', async () => {
  let time = 100
  const f = fixture({ now: () => time })
  const avatarAssetId = (await ok(f.api.avatar.presets()))[0]!
  const a = await f.contact('老张', { instructions: '秘密设定', avatarAssetId })
  const members = await Promise.all(Array.from({ length: 12 }, (_, i) => f.contact('林' + i)))
  const ids = [a.id, ...members.map(c => c.id)]
  const chat = await f.project(...ids)
  const summary = (await f.snapshot()).chats[0]!
  expect(summary.avatarMemberIds).toEqual(ids.sort().slice(0, 9))
  expect(summary.memberCount).toBe(13)
  expect(summary.lastAt).toBeNull()
  const task = await f.send(chat, [mention(a.id)])
  time = 200
  await f.data.ledger.settle(task.targets[0]!, 'failed', null)
  const failed = (await f.snapshot()).chats[0]!
  expect(failed).toMatchObject({ unread: 1, lastAt: 200, activeRunCount: 0 })
  expect(failed.preview).toContain('失败')
  time = 300
  const read = (throughMsgSeq: number) => f.api.conversation.apply({ op: 'read', id: chat.id, throughMsgSeq })
  await ok(read(2))
  await ok(read(0))
  expect(await read(3)).toMatchObject({ error: { code: 'INVALID' } })
  const archived = await ok(f.api.contacts.apply({ op: 'delete', id: a.id, expectedRev: 1 }))
  expect(archived).toEqual({ id: a.id, displayName: '老张', avatarAssetId, archivedAt: 300 })
  expect((await f.snapshot()).archivedContacts).toEqual([])
  const detail = await f.snapshot(chat)
  expect(detail.archivedContacts).toEqual([archived])
  expect(detail.chats[0]).toMatchObject({ unread: 0, memberCount: 12, lastAt: 200 })
  expect(detail.timeline?.messages[1]?.authorName).toBe('老张')
  expect(JSON.stringify(detail)).not.toContain('秘密设定')
  expect(await f.api.contacts.readMemory({ contactId: a.id })).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(await f.api.message.send({ chatId: chat.id, expectedRev: 2, clientMsgId: randomUUID(), parts: [mention(a.id)] }))
    .toMatchObject({ error: { code: 'UNAUTHORIZED' } })
})

it('keeps archived DMs read-only, cancels queued tasks and filters inaccessible timeline and list events', async () => {
  const f = fixture()
  const a = await f.contact()
  const dm = await f.dm(a.id)
  const denied = f.data.window({ visible: () => false })
  const changes = vi.fn()
  await ok(denied.api.subscribeChats(changes))
  await f.send(dm, [text('a')])
  expect(changes).not.toHaveBeenCalled()
  expect(await ok(denied.api.snapshot({}))).toMatchObject({ chats: [], timeline: null })
  expect(await denied.api.snapshot({ chatId: dm.id })).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(await denied.api.subscribe(dm.id, 0, vi.fn())).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  const archived = await ok(f.api.contacts.apply({ op: 'delete', id: a.id, expectedRev: 1 }))
  expect((await f.snapshot()).archivedContacts).toEqual([archived])
  const detail = await f.snapshot(dm)
  expect(detail.chats[0]).toMatchObject({ memberCount: 0, avatarMemberIds: [], lockState: null, activeRunCount: 0 })
  expect(detail.timeline?.runs).toMatchObject([{ state: 'cancelled' }])
  expect(await f.api.message.send({ chatId: dm.id, expectedRev: 2, clientMsgId: randomUUID(), parts: [text('x')] }))
    .toMatchObject({ error: { code: 'UNAUTHORIZED' } })
})

it('enforces one-window avatar preview, normalized deduplication, safe URL and format/size caps before decoding', async () => {
  const f = fixture()
  const id = f.avatars.catalog()[0]!.id
  const img = f.avatars.resolve(id)!
  expect(img.url).toBe(avatarUrl(id))
  const source = { bytes: img.bytes, mime: 'image/png' } as const
  const decoder = vi.fn(async () => Buffer.alloc(256 * 256 * 4, 255))
  const window = f.data.window({ pickImage: async () => source, decoder })
  for (const bad of [Buffer.from('<svg onload="alert(1)">'), Buffer.alloc(8 * 1024 * 1024 + 1), img.bytes.subarray(0, 20)]) {
    await expect(window.avatars.importImage({ bytes: bad, mime: 'image/png' })).rejects.toThrow()
  }
  await expect(window.avatars.importImage({ ...source, mime: 'image/jpeg' })).rejects.toThrow()
  expect(decoder).not.toHaveBeenCalled()
  expect(f.avatars.resolve('/etc/hosts')).toBeNull()
  expect(f.avatars.resolve(randomUUID())).toBeNull()
  const picked = await ok(window.api.avatar.pick())
  expect(await ok(window.api.avatar.pick())).toEqual(picked)
  expect(window.avatars.resolve(picked.avatarAssetId)?.bytes.readUInt32BE(16)).toBe(256)
  expect(f.avatars.resolve(picked.avatarAssetId)).toBeNull()
  const value = { endpointId: (await f.snapshot()).endpoints[0]!.id, ...picked, displayName: 'A', groupId: null, sortKey: 1, instructions: '' }
  expect((await f.api.contacts.apply({ op: 'create', expectedRev: 0, value })).ok).toBe(false)
  await ok(window.api.contacts.apply({ op: 'create', expectedRev: 0, value }))
  window.dispose()
  expect(window.avatars.resolve(picked.avatarAssetId)).toBeNull()
  await f.restart()
  expect(f.avatars.resolve(picked.avatarAssetId)?.url).toBe(avatarUrl(picked.avatarAssetId))
  expect(f.s.all("SELECT 1 FROM avatar_assets WHERE kind='picked'")).toHaveLength(1)
  expect(await new AvatarStore(f.s, async () => null).pick()).toMatchObject({ error: { code: 'INVALID' } })
})

it('permits only verified continuous private resumption with the exact identity, scope and coverage', () => {
  const scope: SessionScope = { localUser: 'me', chatId: 'dm', contactId: 'A', endpointId: 'e', joinedSeq: 1, configRev: 1,
    accountScope: 'account', workspaceId: null, bindingRev: null, personaRev: 1, memberRev: 1,
    announcementRev: 0, permissionRev: 1, historyRev: 1 }
  const previous = { scope, stoppedCleanly: true, lastActiveAt: 1000,
    session: { ...scope, id: 's', nativeId: 'handle-A', lastCoveredSeq: 4, coverage: 'full', generation: 2, rev: 1 } } as const
  const valid: ResumeCheck = { scope, now: 1200, cutSeq: 4, verifiedResume: true, latestGeneration: 2, previous }
  const policy = new SessionPolicy()
  expect(policy.decide(valid)).toEqual({ mode: 'resume', generation: 3, nativeId: 'handle-A' })
  for (const invalid of [
    { previous: null }, { verifiedResume: false }, { cutSeq: 5 }, { now: 1_801_000 },
    { previous: { ...previous, stoppedCleanly: false } },
    { previous: { ...previous, session: { ...previous.session, coverage: 'partial' as const } } },
    ...Object.keys(scope).map(key => ({ scope: { ...scope, [key]: 'other' } })),
  ]) expect(policy.decide({ ...valid, ...invalid })).toEqual({ mode: 'fresh', generation: 3, nativeId: null })
  const project = { ...scope, workspaceId: 'root', bindingRev: 1 }
  expect(policy.decide({ ...valid, scope: project, previous: { ...previous, scope: project } }).mode).toBe('fresh')
})
