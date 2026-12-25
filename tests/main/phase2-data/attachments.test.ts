import { randomUUID } from 'node:crypto'
import { linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { png } from '@main/storage'
import { attachmentUrl, parseAttachmentUrl, type AttachmentTicket, type PackV2, type Selected } from '@shared/contracts'
import { budget, fakeRunner, fixture, mention, ok, send, text } from '../data-router/fixture'

function native() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'yxin-import-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  let selected = ''
  const pickAttachment = vi.fn(async () => selected)
  return { dir, pickAttachment, select: (file: string) => { selected = join(dir, file); return selected } }
}

it('blocks renderer paths before the picker, malformed bytes, size, credentials, links and private library inputs', async () => {
  const { select, pickAttachment } = native()
  const f = fixture({}, { pickAttachment })
  const { id: chatId } = await f.project()
  const pick = (kind: 'image' | 'text' = 'text') => f.api.asset.pick({ chatId, kind })
  expect(await f.api.asset.pick({ chatId, kind: 'text', ...{ path: '/tmp/file.ts' } })).toMatchObject({ error: { code: 'INVALID' } })
  expect(pickAttachment).not.toHaveBeenCalled()
  for (const name of ['x.zip', 'secrets.ts', 'service-account.json', '.env.md', 'access-token.txt']) {
    writeFileSync(select(name), 'test')
    expect((await pick()).ok).toBe(false)
  }
  for (const payload of ['\0', 'abc\u202e', 'api_key=1234567', '-----BEGIN PRIVATE KEY-----', Buffer.from([255])]) {
    writeFileSync(select('bad.txt'), payload)
    expect(await pick()).toMatchObject({ error: { code: 'ASSET_REJECTED' } })
  }
  writeFileSync(select('big.md'), 'x'.repeat(65537))
  expect(await pick()).toMatchObject({ error: { code: 'ASSET_LIMIT' } })
  writeFileSync(select('fake.jpg'), '<svg/>')
  expect(await pick('image')).toMatchObject({ error: { code: 'ASSET_REJECTED' } })
  const src = select('good.ts')
  writeFileSync(src, 'safe')
  symlinkSync(src, select('alias.ts'))
  expect((await pick()).ok).toBe(false)
  linkSync(src, select('copy.ts'))
  expect((await pick()).ok).toBe(false)
  pickAttachment.mockResolvedValueOnce(join(f.root, 'source.txt'))
  writeFileSync(join(f.root, 'source.txt'), 'private')
  expect((await pick()).ok).toBe(false)
  expect(f.s.all('SELECT id FROM assets')).toEqual([])
})

it('normalizes images, caches separate thumbnails, rejects swapped/expired/cross-window and revoked tickets', async () => {
  const { select, pickAttachment } = native()
  let now = 1000, epoch = 1
  const f = fixture({ now: () => now })
  const chat = await f.project(), other = await f.project(), chatId = chat.id
  const decoder = vi.fn(async (_bytes: Buffer, w: number, h: number) => Buffer.alloc(w * h * 4, 255))
  const win = f.data.window({ pickAttachment, attachmentDecoder: decoder, epoch: () => epoch })
  writeFileSync(select('图.png'), png(Buffer.alloc(600 * 300 * 4, 255), 600, 300))
  const asset = win.api.asset
  const pick = await ok(asset.pick({ chatId, kind: 'image' }))
  expect(pick).toMatchObject({ name: '图.png', width: 600, height: 300 })
  const sel = { kind: 'picked', pickId: pick.pickId } as const
  const issue = async (variant: 'thumb' | 'full', source: Selected = sel) => {
    const p = await ok(asset.preview({ ...source, chatId, variant }))
    if (p.kind !== 'image') throw Error('missing preview')
    return parseAttachmentUrl(attachmentUrl(p.previewId, variant))!
  }
  const thumb = await issue('thumb'), full = await issue('full')
  expect(win.resolveAttachment(thumb)?.bytes.readUInt32BE(16)).toBe(240)
  expect(win.resolveAttachment(thumb)?.bytes.readUInt32BE(20)).toBe(120)
  expect(win.resolveAttachment(full)?.bytes.readUInt32BE(16)).toBe(600)
  await issue('thumb')
  expect(decoder).toHaveBeenCalledTimes(2)
  expect(parseAttachmentUrl(attachmentUrl(thumb.previewId, 'thumb') + '/../etc')).toBeNull()
  expect(win.resolveAttachment({ ...thumb, variant: 'full' })).toBeNull()
  expect(f.data.window().resolveAttachment(thumb)).toBeNull()
  expect((await asset.preview({ ...sel, chatId: other.id, variant: 'full' })).ok).toBe(false)
  now += 60000
  expect(win.resolveAttachment(thumb)).toBeNull()
  const fresh = await issue('thumb')
  await ok(win.api.message.send({ ...send(chat, []), attachments: [sel] }))
  expect(win.resolveAttachment(fresh)).toBeNull()
  const group = (await ok(win.api.groupFile.list({ chatId, filter: 'image' }))).items[0]!
  const ref = { kind: 'group', groupFileId: group.id, expectedRev: 1 } as const
  const fromGroup = await issue('full', ref)
  await ok(win.api.groupFile.apply({ chatId, op: 'remove', groupFileId: group.id, expectedRev: 1 }))
  expect(win.resolveAttachment(fromGroup)).toBeNull()
  const message = { kind: 'message', attachmentId: group.attachmentId } as const
  const current: AttachmentTicket = await issue('thumb', message)
  epoch++
  expect(win.resolveAttachment(current)).toBeNull()
  const after = await issue('full', message)
  win.selectChat(other.id)
  expect(win.resolveAttachment(after)).toBeNull()
  win.dispose()
  expect(win.resolveAttachment(after)).toBeNull()
})

it('deduplicates bytes, consumes only committed picks, persists attachments, requires explicit same-chat references', async () => {
  const { select, pickAttachment } = native()
  writeFileSync(select('note.ts'), '以后请用中文回复\r\n')
  const confirmAttachments = vi.fn(async () => true)
  const f = fixture({}, { pickAttachment, confirmAttachments })
  await f.ready()
  const a = await f.contact(), chat = await f.project(a.id), other = await f.project(a.id)
  const { api } = f, chatId = chat.id
  const pick = async () => ({ kind: 'picked' as const, pickId: (await ok(api.asset.pick({ chatId, kind: 'text' }))).pickId })
  const first = await pick(), second = await pick()
  expect(f.s.all('SELECT id FROM assets')).toHaveLength(1)
  expect((await api.message.send({ ...send(chat, []), attachments: [first, first] })).ok).toBe(false)
  const req = { ...send(chat, []), attachments: [first, second] }
  expect((await api.message.send({ ...req, expectedRev: 2 })).ok).toBe(false)
  const saved = await ok(api.message.send(req))
  expect(saved.targets).toEqual([])
  expect(await ok(api.message.send(req))).toEqual(saved)
  expect((await api.message.send({ ...req, clientMsgId: randomUUID() })).ok).toBe(false)
  const snap = await f.snapshot(chat)
  expect(snap.timeline?.messages[0]?.attachments).toHaveLength(2)
  expect(snap.timeline?.groupFileCount).toBe(2)
  expect(snap.chats.find(item => item.chat.id === chat.id)?.preview).toBe('[文件] note.ts')
  const list = await ok(api.groupFile.list({ chatId, filter: 'file', query: 'NOTE' }))
  expect(list.total).toBe(2)
  expect(confirmAttachments).not.toHaveBeenCalled()
  const item = list.items[0]!
  const ref = { kind: 'group', groupFileId: item.id, expectedRev: 1 } as const
  const message = { kind: 'message', attachmentId: item.attachmentId } as const
  expect(await api.message.send({ ...send(other, [mention(a.id)]), attachments: [ref] }))
    .toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect((await api.asset.preview({ chatId: other.id, ...message, variant: 'text' })).ok).toBe(false)
  expect((await api.groupFile.apply({ chatId: other.id, op: 'save', attachmentId: item.attachmentId })).ok).toBe(false)
  expect((await api.groupFile.list({ chatId: other.id, filter: 'all', afterId: item.id })).ok).toBe(false)
  expect((await api.message.send({ ...send(chat, []), attachments: [message] })).ok).toBe(false)
  const quote = await f.send(chat, [mention(a.id)], { replyToMessageId: saved.inputId })
  const quoted = (await f.snapshot(chat)).timeline?.messages[1]!
  expect(quoted.quotedAttachments).toHaveLength(2)
  expect(quoted.attachments).toEqual([])
  expect(f.data.context.build(quote.targets[0]!.runId, budget).p2).toMatchObject({ attachments: [] })
  const forward = await ok(api.message.send({ ...send(chat, [mention(a.id), text('以后请用中文回复')]), attachments: [ref] }))
  const [ticket] = await f.data.ledger.claim(forward.inputId)
  const sent = vi.fn(async (_pack: PackV2, _bytes: Buffer[]) => {})
  await f.data.ledger.deliver(ticket!, { runner: fakeRunner(), budget, evidence: null, authorize: async () => true, sendV2: sent })
  expect(sent.mock.calls[0]?.[0].p2.attachments[0]).toMatchObject({ index: 0, name: 'note.ts' })
  expect(sent.mock.calls[0]?.[1][0]?.toString()).toBe('以后请用中文回复\r\n')
  await f.data.ledger.acknowledge(ticket!, 'ack')
  await f.data.ledger.settle(ticket!, 'succeeded')
  expect(f.s.all('SELECT * FROM memory_suggestions')).toEqual([])
  const direct = await ok(api.message.send({ ...send(chat, [], { replyToMessageId: saved.inputId }), attachments: [message] }))
  const copy = (await f.snapshot(chat)).timeline!.messages.find(m => m.id === direct.inputId)!.attachments[0]!
  expect((await api.groupFile.apply({ chatId, op: 'save', attachmentId: copy.attachmentId })).ok).toBe(false)
  expect(await ok(api.groupFile.apply({ chatId, op: 'remove', groupFileId: ref.groupFileId, expectedRev: 1 })))
    .toMatchObject({ removed: true, rev: 2 })
  expect((await api.message.send({ ...send(chat, []), attachments: [ref] })).ok).toBe(false)
  await f.restart()
  expect((await f.snapshot(chat)).timeline!.groupFileCount).toBe(1)
  expect(await ok(f.api.asset.preview({ chatId, ...message, variant: 'text' }))).toMatchObject({ text: '以后请用中文回复\r\n' })
  const left = await f.edit(chat)
  const rejoined = await f.edit(left, a.id)
  const next = list.items[1]!
  expect(await f.api.message.send({ ...send(rejoined, [mention(a.id)]), attachments: [{ ...ref, groupFileId: next.id }] }))
    .toMatchObject({ error: { code: 'UNAUTHORIZED' } })
})

it('supports DM disclosure refusal, expiry, and exclusive native save-as without overwriting', async () => {
  const { dir, select, pickAttachment } = native()
  let now = 300
  const dest = join(dir, 'copy.txt')
  const confirmAttachments = vi.fn(async () => false)
  const f = fixture({ now: () => now }, { pickAttachment, confirmAttachments, saveAttachment: async () => dest })
  await f.ready()
  const chat = await f.dm((await f.contact()).id), chatId = chat.id
  writeFileSync(select('a.txt'), '安全')
  const pick = await ok(f.api.asset.pick({ chatId, kind: 'text' }))
  const selection = { kind: 'picked', pickId: pick.pickId } as const
  const post = { ...send(chat, []), attachments: [selection] }
  expect((await f.api.message.send(post)).ok).toBe(false)
  expect((await f.snapshot(chat)).timeline!.messages).toEqual([])
  confirmAttachments.mockResolvedValueOnce(true)
  await ok(f.api.message.send(post))
  const file = (await f.snapshot(chat)).timeline!.messages[0]!.attachments[0]!
  const save = () => f.api.asset.saveAs({ chatId, kind: 'message', attachmentId: file.attachmentId })
  expect(await ok(save())).toEqual({ saved: true })
  expect((await save()).ok).toBe(false)
  expect(readFileSync(dest, 'utf8')).toBe('安全')
  const next = await ok(f.api.asset.pick({ chatId, kind: 'text' }))
  now += 300000
  expect((await f.api.asset.preview({ chatId, kind: 'picked', pickId: next.pickId, variant: 'text' })).ok).toBe(false)
})

it('requires image capability at every target, refuses missing image budgets and revalidates just before transmission', async () => {
  const { select, pickAttachment } = native()
  const confirmAttachments = vi.fn(async () => true)
  const f = fixture({}, { pickAttachment, confirmAttachments,
    attachmentDecoder: async (_, w, h) => Buffer.alloc(w * h * 4, 255) })
  const health = await f.ready()
  const a = await f.contact(), chat = await f.project(a.id), chatId = chat.id
  writeFileSync(select('image.png'), png(Buffer.alloc(4, 255), 1, 1))
  const pick = await ok(f.api.asset.pick({ chatId, kind: 'image' }))
  const upload = { ...send(chat, [mention(a.id)]), attachments: [{ kind: 'picked' as const, pickId: pick.pickId }] }
  expect(await f.api.message.send(upload)).toMatchObject({ error: { code: 'ATTACHMENT_UNSUPPORTED' } })
  expect(confirmAttachments).not.toHaveBeenCalled()
  await f.data.endpoints.record({ ...health, checkedAt: 101, capabilities: [...health.capabilities, 'image'] })
  const sent = await ok(f.api.message.send(upload))
  expect(() => f.data.context.build(sent.targets[0]!.runId, budget)).toThrow(/图片预算/)
  const attachment = (await f.snapshot(chat)).timeline!.messages[0]!.attachments[0]!
  const { id } = await ok(f.api.groupFile.apply({ op: 'save', chatId, attachmentId: attachment.attachmentId }))
  const forwarded = await ok(f.api.message.send({ ...send(chat, [mention(a.id)]),
    attachments: [{ kind: 'group', groupFileId: id, expectedRev: 1 }] }))
  const [ticket] = await f.data.ledger.claim(forwarded.inputId)
  const runner = fakeRunner(), sendV2 = vi.fn(async () => {})
  runner.open.mockImplementation(async () => {
    await ok(f.api.groupFile.apply({ op: 'remove', chatId, groupFileId: id, expectedRev: 1 }))
  })
  await expect(f.data.ledger.deliver(ticket!, { runner, budget: { ...budget, imageTokens: () => 50 },
    evidence: null, sendV2, authorize: async () => true })).rejects.toThrow()
  expect(sendV2).not.toHaveBeenCalled()
})
