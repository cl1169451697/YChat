import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { apiResult } from '@main/ipc/api-results'
import { IPC } from '@shared/contracts'
import { cloud, deletion, local, ok, setup } from './fixture'

async function endpoint() {
  const f = setup()
  const { id } = ok(await f.endpoint.apply({ op: 'create', expectedRev: 0, value: cloud() })).endpoint
  const inspect = async () => ok(await f.endpoint.inspectDelete({ endpointId: id }))
  return { ...f, id, inspect }
}

it('requires a valid one-use ticket, originating window, user, fresh gesture and native approval', async () => {
  const f = await endpoint()
  const op = deletion(await f.inspect())
  const expired = { error: { code: 'APPROVAL_EXPIRED' } }
  const denied = { error: { code: 'UNAUTHORIZED' } }
  expect(await f.endpoint.deleteApi({ ...op, reviewId: randomUUID() })).toMatchObject(expired)
  expect(await f.window().endpoint.deleteApi(op)).toMatchObject(denied)
  f.ports.gesture = () => false
  expect(await f.endpoint.deleteApi(op)).toMatchObject(denied)
  f.ports.gesture = () => true
  f.time.now += 60_000
  expect(await f.endpoint.deleteApi(op)).toMatchObject(expired)
  expect(await f.endpoint.deleteApi({ ...deletion(await f.inspect()), disposition: 'archive' })).toMatchObject(denied)
  const abort = f.window()
  abort.ports.epoch = () => 2
  expect(await abort.endpoint.inspectDelete({ endpointId: f.id })).toMatchObject(denied)
  const other = f.window()
  other.ports.localUser = randomUUID()
  expect(await other.endpoint.listApi()).toMatchObject(denied)
  expect(f.list()).toHaveLength(1)
  const valid = deletion(await f.inspect())
  expect(ok(await f.endpoint.deleteApi(valid))).toEqual({ id: f.id, op: 'delete', cleanup: 'done' })
  expect(await f.endpoint.deleteApi(valid)).toMatchObject(expired)
  expect(f.s.get('SELECT id FROM endpoints WHERE id=?', f.id)).toBeUndefined()
  expect(readdirSync(join(f.s.root, 'credentials'))).toHaveLength(0)
})

it('rechecks every dependency after approval, including contacts outside the first five', async () => {
  const f = await endpoint()
  const op = deletion(await f.inspect())
  await Promise.all([7, 6, 5, 4, 3, 2, 1].map(i => f.contact(f.id, i)))
  expect(await f.endpoint.deleteApi(op)).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  const review = await f.inspect()
  expect(review.affectedCount).toBe(7)
  expect(review.affectedContacts.map(c => c.displayName)).toEqual([1, 2, 3, 4, 5].map(i => '联系人' + i))
  expect(apiResult(IPC.endpoint.inspectDelete, { ok: true, data: review }, []).ok).toBe(true)
  f.s.run('UPDATE contacts SET rev=rev+1 WHERE sort_key=7')
  expect(await f.endpoint.deleteApi(deletion(review))).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect(f.list()).toHaveLength(1)
})

it('archives only the service and preserves contacts, memberships, quote, messages, persona, memory and avatar', async () => {
  const f = await endpoint(), win = f.data.window()
  const c = ok(await f.apply({ op: 'create', expectedRev: 0, value: { displayName: '助手', endpointId: f.id,
    groupId: null, sortKey: 1, avatarAssetId: ok(await win.api.avatar.presets())[0]!, instructions: '独立人设', initialMemory: '偏好' } }))
  const { chatId, quote } = f.project(5)
  quote(5, 1)
  f.s.run('INSERT INTO members(chat_id,contact_id,joined_seq) VALUES(?,?,1)', chatId, c.id)
  const read = () => ['contacts', 'members', 'conversations', 'messages', 'quote_snapshots', 'message_parts',
    'personas', 'documents', 'document_versions', 'avatar_assets'].map(table => f.s.all('SELECT * FROM ' + table))
  const before = read()
  const ref = () => f.s.get('SELECT credential_ref FROM endpoints WHERE id=?', f.id)
  const old = ref()
  const op = deletion(await f.inspect())
  expect(ok(await f.endpoint.deleteApi(op))).toEqual({ id: f.id, op: 'archive', cleanup: 'done' })
  expect(ref()).not.toEqual(old)
  expect(f.s.get('SELECT secret_preview,archived_at FROM api_endpoint_settings WHERE endpoint_id=?', f.id))
    .toEqual({ secretPreview: null, archivedAt: f.time.now })
  expect(read()).toEqual(before)
  expect(f.docs.read(f.docs.persona(c.id), 'memory')).toBe('偏好')
  expect(ok(await f.snapshot({ chatId })).contacts[0]).toMatchObject({ endpointRemoved: true, instructions: '独立人设' })
  expect(f.list()).toHaveLength(0)
  expect((await f.endpoint.inspectDelete({ endpointId: f.id })).ok).toBe(false)
  const replacement = ok(await f.endpoint.apply({ op: 'create', expectedRev: 0, value: local })).endpoint
  const { displayName, avatarAssetId, groupId, sortKey, instructions } = c
  const updated = ok(await f.apply({ op: 'update', id: c.id, expectedRev: c.rev,
    value: { displayName, avatarAssetId, groupId, sortKey, instructions, endpointId: replacement.id } }))
  expect(updated.endpointRemoved).toBe(false)
  expect(f.docs.read(f.docs.persona(c.id), 'memory')).toBe('偏好')
  win.dispose()
})

it('archives with zero active contacts and counts only fresh tested alternatives', async () => {
  const f = await endpoint()
  const c = await f.contact(f.id)
  ok(await f.apply({ op: 'delete', id: c.id, expectedRev: c.rev }))
  const e = ok(await f.endpoint.apply({ op: 'create', expectedRev: 0, value: local })).endpoint
  expect(await f.inspect()).toMatchObject({ affectedCount: 0, disposition: 'archive', hasAlternativeReadyEndpoint: false })
  ok(await f.endpoint.testApi({ endpointId: e.id, configRev: e.configRev }))
  expect((await f.inspect()).hasAlternativeReadyEndpoint).toBe(true)
  f.time.now += 300_000
  expect((await f.inspect()).hasAlternativeReadyEndpoint).toBe(false)
  expect(ok(await f.endpoint.deleteApi(deletion(await f.inspect()))).op).toBe('archive')
})

it('reports pending cleanup and reconciles only verifiable unreferenced ciphertext', async () => {
  const f = await endpoint()
  const discard = vi.spyOn(f.vault, 'discard').mockReturnValueOnce(false)
  expect(ok(await f.endpoint.deleteApi(deletion(await f.inspect()))).cleanup).toBe('pending')
  discard.mockRestore()
  ok(await f.endpoint.apply({ op: 'create', expectedRev: 0, value: cloud() }))
  expect(await f.vault.reconcile()).toEqual({ pending: 0 })
  expect(readdirSync(join(f.s.root, 'credentials'))).toHaveLength(1)
})

it('preserves a health-only dependency without constructing CLI evidence', async () => {
  const f = await endpoint()
  f.s.run('INSERT INTO endpoint_evidence(endpoint_id,config_rev) VALUES(?,1)', f.id)
  expect(ok(await f.endpoint.deleteApi(deletion(await f.inspect()))).op).toBe('archive')
  expect(f.s.all('SELECT * FROM endpoint_evidence')).toHaveLength(1)
})

it('rejects native cancellation, ticket expiration during review and late dependency changes', async () => {
  const f = await endpoint()
  f.ports.confirmDelete = async () => false
  expect(await f.endpoint.deleteApi(deletion(await f.inspect()))).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  f.ports.confirmDelete = async () => { f.time.now += 60_000; return true }
  expect(await f.endpoint.deleteApi(deletion(await f.inspect()))).toMatchObject({ error: { code: 'APPROVAL_EXPIRED' } })
  f.ports.confirmDelete = async () => { await f.contact(f.id); return true }
  expect(await f.endpoint.deleteApi(deletion(await f.inspect()))).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect(f.list()).toHaveLength(1)
})
