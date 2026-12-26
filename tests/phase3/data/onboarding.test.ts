import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { cliViews } from '@main/onboarding'
import { ok, setup } from './fixture'

const samples = { mode: 'enter_with_samples' } as const

it('reads a clean installation without probing, scans once on trusted readiness and never populates manual health', async () => {
  const f = setup()
  const detect = vi.fn(async () => ({ ok: true as const, data: f.ready() }))
  const w = f.window(detect)
  expect(ok(await w.onboarding.read())).toMatchObject({ required: true, completedAt: null, version: 0 })
  expect(ok(await w.snapshot({})).onboarding.scan.status).toBe('idle')
  expect(detect).not.toHaveBeenCalled()
  expect(ok(await w.onReady()).items).toHaveLength(3)
  await w.onReady()
  expect(detect).toHaveBeenCalledOnce()
  expect(f.s.all('SELECT * FROM endpoint_health')).toEqual([])
})

it.each(['archived', 'conversation'])('silently completes a legacy library with only %s history', async kind => {
  const f = setup()
  if (kind === 'archived') f.s.run(`INSERT INTO contacts(id,endpoint_id,display_name,sort_key,archived_at)
    VALUES(?,?,'旧联系人',1,1)`, randomUUID(), cliViews(f.s)[0]!.id)
  else f.project()
  const detect = vi.fn(async () => ({ ok: true as const, data: f.ready() }))
  const w = f.window(detect)
  expect(ok(await w.snapshot({})).onboarding).toMatchObject({ required: false, version: 1, completedAt: f.time.now })
  await w.onReady()
  expect(detect).not.toHaveBeenCalled()
  const first = f.time.now++
  expect(ok(await w.onboarding.complete(samples))).toEqual({ completed: true })
  expect(ok(await w.onboarding.read()).completedAt).toBe(first)
})

it.each(['enter', 'skip'] as const)('persists %s without a service and does not add samples later', async mode => {
  const f = setup()
  ok(await f.onboarding.complete({ mode }))
  f.time.now++
  ok(await f.onboarding.detectCli({}))
  expect(ok(await f.onboarding.complete(samples))).toEqual({ completed: true })
  expect(ok(await f.window().onboarding.read()).completedAt).toBe(f.time.now - 1)
  expect(f.s.all('SELECT * FROM contacts')).toHaveLength(0)
})

it('serializes competing windows, creates two distinct profiles, avatars and empty memories once', async () => {
  const f = setup(), w = f.window()
  await Promise.all([f.onReady(), w.onboarding.detectCli({})])
  const completed = (await Promise.all([f.onboarding.complete(samples), w.onboarding.complete(samples)])).map(ok)
  expect(completed.filter(c => c.createdContactIds)).toHaveLength(1)
  const snap = ok(await f.snapshot({}))
  expect(snap.contacts.map(c => c.id)).toEqual(completed.find(c => c.createdContactIds)!.createdContactIds)
  expect(snap.contacts.map(c => c.displayName)).toEqual(['开发', '审查'])
  expect(new Set(snap.contacts.map(c => c.avatarAssetId)).size).toBe(2)
  expect(snap.groups).toEqual([])
  for (const c of snap.contacts) {
    expect(c.groupId).toBeNull()
    expect(c.endpointId).toBe(cliViews(f.s)[0]!.id)
    expect(f.docs.read(f.docs.persona(c.id), 'memory')).toBe('')
  }
  expect(f.s.all('SELECT * FROM documents')).toHaveLength(4)
  expect(f.s.all('SELECT * FROM conversations')).toEqual([])
})

it('rolls back both samples, their pointers and completion if the second insert fails', async () => {
  const f = setup()
  await f.onReady()
  f.s.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON contacts WHEN NEW.display_name='审查'
    BEGIN SELECT RAISE(ABORT,'fixture'); END`)
  expect((await f.onboarding.complete(samples)).ok).toBe(false)
  expect(f.s.all('SELECT * FROM documents')).toHaveLength(0)
  expect(f.s.all('SELECT * FROM contacts')).toHaveLength(0)
  expect(ok(await f.onboarding.read()).required).toBe(true)
  f.s.db.exec('DROP TRIGGER fail_second')
  expect(ok(await f.onboarding.complete(samples)).createdContactIds).toHaveLength(2)
})

it('rejects absent, stale and revised evidence and requires a new gesture', async () => {
  const f = setup()
  const unavailable = async () => expect(await f.onboarding.complete(samples)).toMatchObject({ error: { code: 'ENDPOINT_UNAVAILABLE' } })
  await unavailable()
  await f.onReady()
  f.time.now += 300_000
  await unavailable()
  await f.onboarding.detectCli({})
  f.s.run('UPDATE endpoints SET config_rev=config_rev+1')
  await unavailable()
  f.ports.gesture = () => false
  expect(await f.onboarding.detectCli({})).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(ok(await f.onboarding.read()).required).toBe(true)
})

it('coalesces concurrent scans and aborts a delayed result on navigation', async () => {
  const f = setup()
  let start!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const detect = vi.fn(() => new Promise<never>(() => start()))
  const w = f.window(detect)
  const scans = [w.onboarding.detectCli({}), w.onboarding.detectCli({})]
  await started
  w.controller.abort()
  expect(detect).toHaveBeenCalledOnce()
  for (const res of await Promise.all(scans)) expect(res).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
})
