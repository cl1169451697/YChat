import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { API_PRESETS, ErrorCode, IPC, SKIP_METADATA_MESSAGE, type ApiDraft, type ApiView, type CreateApi } from '@shared/contracts'
import type { ProbeMetadata } from '@main/api-endpoints'
import { apiResult } from '@main/ipc/api-results'
import { cloud, key, local, ok, setup } from './fixture'

const create = (value: CreateApi) => ({ op: 'create', expectedRev: 0, value } as const)
const keep = { op: 'keep' } as const
const update = ({ id, rev }: ApiView, value: ApiDraft = { ...cloud(), secret: keep }) =>
  ({ op: 'update', id, expectedRev: rev, value } as const)
const unavailable = { error: { code: 'KEYCHAIN_UNAVAILABLE' } }

it('writes only ciphertext and a tail preview, commits onboarding and keeps the key on label edits', async () => {
  const f = setup()
  const secret = key()
  const op = create(cloud(secret))
  const response = await f.endpoint.apply(op)
  const e = ok(response).endpoint
  expect(e).toMatchObject({ rev: 1, configRev: 1, secretPreview: '…' + secret.slice(-4), billingKind: 'api_payg',
    health: { state: 'untested' }, hasKey: true })
  const folder = join(f.s.root, 'credentials')
  const files = readdirSync(folder)
  expect(files).toHaveLength(1)
  if (process.platform !== 'win32') {
    expect(lstatSync(folder).mode & 0o777).toBe(0o700)
    expect(lstatSync(join(folder, files[0]!)).mode & 0o777).toBe(0o600)
  }
  const snap = ok(await f.snapshot({}))
  expect(snap.onboarding.required).toBe(false)
  expect(snap.endpoints.map(e => e.billingKind)).toEqual([...Array(3).fill('local_subscription'), 'api_payg'])
  const projections = [apiResult(IPC.endpoint.apply, response, [op]),
    apiResult(IPC.endpoint.listApi, await f.endpoint.listApi(), []),
    apiResult(IPC.snapshot, { ok: true, data: snap }, [])]
  expect(JSON.stringify(projections).includes(secret)).toBe(false)
  expect(JSON.stringify(projections).includes(files[0]!.slice(0, -4))).toBe(false)
  const disk = readdirSync(f.s.root, { recursive: true }).map(path => join(f.s.root, String(path)))
  expect(disk.filter(path => lstatSync(path).isFile() && readFileSync(path).includes(secret))).toHaveLength(0)
  const changed = ok(await f.endpoint.apply(update(e, { ...cloud(), label: 'Renamed', secret: keep }))).endpoint
  expect(changed).toMatchObject({ rev: 2, configRev: 1, secretPreview: e.secretPreview })
  expect(readdirSync(folder)).toEqual(files)
  expect(await f.endpoint.apply(update(e))).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  const model = ok(await f.endpoint.apply({ ...update(changed), value: { ...cloud(), model: 'new', secret: keep } })).endpoint
  expect(model.configRev).toBe(2)
  const rotated = ok(await f.endpoint.apply({ ...update(model), value: cloud() })).endpoint
  expect(rotated.configRev).toBe(3)
  expect(readdirSync(folder)).toHaveLength(1)
  expect(readdirSync(folder)).not.toEqual(files)
})

it('rejects retained keys in metadata without changing SQLite, WAL or public projections', async () => {
  const f = setup(), secret = randomUUID()
  const draft = { ...cloud(secret), apiPreset: 'custom' } as const
  const first = ok(await f.endpoint.apply(create(draft))).endpoint
  const changes = () => f.s.one('SELECT total_changes() AS n')
  for (const fields of [{ label: secret }, { label: 'note-' + secret }, { model: secret },
    { model: 'model-' + secret }, { apiBase: draft.apiBase + '/' + secret }]) {
    const before = changes()
    const op = update(first, { ...draft, ...fields, secret: keep })
    const response = await f.endpoint.apply(op)
    expect(response.ok).toBe(false)
    expect(response).toMatchObject({ error: { code: 'INVALID' } })
    expect(changes()).toEqual(before)
    const result = apiResult(IPC.endpoint.apply, response, [op])
    const list = await f.endpoint.listApi(), snapshot = await f.snapshot({})
    expect(JSON.stringify([response, result, apiResult(IPC.endpoint.listApi, list, []),
      apiResult(IPC.snapshot, snapshot, [])]).includes(secret)).toBe(false)
    expect(ok(list)).toEqual([first])
    expect(ok(snapshot).endpoints).toContainEqual(first)
  }
  for (const name of readdirSync(f.s.root).filter(name => name.startsWith('yxin.sqlite')))
    expect(readFileSync(join(f.s.root, name)).includes(secret)).toBe(false)
})

it('fails closed on a retained-key read error and rechecks the revision after decryption', async () => {
  const f = setup(), secret = randomUUID()
  const first = ok(await f.endpoint.apply(create(cloud(secret)))).endpoint
  const decrypt = f.encryption.decryptStringAsync
  const reads = vi.spyOn(f.encryption, 'decryptStringAsync')
  reads.mockRejectedValueOnce(Error(secret))
  const failed = await f.endpoint.apply(update(first))
  expect(failed).toMatchObject(unavailable)
  expect(JSON.stringify(failed).includes(secret)).toBe(false)
  reads.mockImplementationOnce(async bytes => {
    ok(await f.window().endpoint.apply(update(first, cloud())))
    return decrypt(bytes)
  })
  expect(await f.endpoint.apply(update(first))).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect(ok(await f.endpoint.listApi())[0]).toMatchObject({ rev: 2, configRev: 2 })
})

it('never contacts the keychain for loopback and refuses cloud fallback', async () => {
  const f = setup()
  f.encryption.isAsyncEncryptionAvailable = vi.fn(async () => false)
  expect(await f.endpoint.apply(create(cloud()))).toMatchObject(unavailable)
  expect(ok(await f.onboarding.read()).required).toBe(true)
  expect(ok(await f.endpoint.listApi())).toEqual([])
  const e = ok(await f.endpoint.apply(create(local))).endpoint
  expect(e).toMatchObject({ hasKey: false, billingKind: 'local_model', secretPreview: null })
  f.ports.probeMetadata = async target => {
    expect('resolveKey' in target).toBe(false)
    return { ok: true, data: { status: 'skipped_unsupported', checkedAt: 1, message: SKIP_METADATA_MESSAGE } }
  }
  expect(ok(await f.endpoint.testApi({ endpointId: e.id, configRev: 1 })).status).toBe('skipped_unsupported')
  expect(f.encryption.isAsyncEncryptionAvailable).toHaveBeenCalledOnce()
  expect(existsSync(join(f.s.root, 'credentials'))).toBe(false)
})

it('retains prior ciphertext on failed readback, failed CAS and a keychain exception', async () => {
  const f = setup()
  const prior = ok(await f.endpoint.apply(create(cloud()))).endpoint
  const folder = join(f.s.root, 'credentials')
  const old = readdirSync(folder)
  const op = { ...update(prior), value: cloud() }
  const decrypt = f.encryption.decryptStringAsync
  f.encryption.decryptStringAsync = async () => { throw Error(op.value.secret.key) }
  const error = await f.endpoint.apply(op)
  expect(error).toMatchObject(unavailable)
  expect(JSON.stringify(error).includes(op.value.secret.key)).toBe(false)
  f.encryption.decryptStringAsync = decrypt
  f.s.db.exec(`CREATE TEMP TRIGGER fail_swap BEFORE UPDATE ON api_endpoint_settings
    BEGIN SELECT RAISE(ABORT,'fixture'); END`)
  expect((await f.endpoint.apply(op)).ok).toBe(false)
  expect(readdirSync(folder)).toEqual(old)
  expect(ok(await f.endpoint.listApi())).toEqual([prior])
})

it('maps family and protocol, validates before saving and rejects destination changes with keep', async () => {
  const f = setup()
  const first = ok(await f.endpoint.apply(create(cloud()))).endpoint
  const changed = { ...cloud(), apiPreset: 'custom', apiBase: 'https://api.openai.com/v2', secret: keep } as const
  for (const draft of [changed, { ...changed, apiBase: first.apiBase, apiProtocol: 'anthropic' as const }]) {
    expect(await f.endpoint.apply({ ...update(first), value: draft })).toMatchObject({ error: { code: 'INVALID' } })
    expect(await f.endpoint.testApi({ existingEndpointId: first.id, configRev: 1, draft })).toMatchObject({ error: { code: 'INVALID' } })
  }
  for (const [apiProtocol, family] of [['openai-compatible', 'openai'], ['anthropic', 'anthropic'], ['gemini', 'gemini']] as const) {
    const e = ok(await f.endpoint.apply(create({ ...cloud(), apiPreset: 'custom', apiProtocol }))).endpoint
    expect(e.apiProtocol).toBe(apiProtocol)
    expect(f.s.get('SELECT family FROM api_endpoint_settings WHERE endpoint_id=?', e.id)).toEqual({ family })
  }
  f.ports.validateBase = () => ({ ok: false, error: { code: ErrorCode.INVALID_URL, message: '', retryable: false } })
  expect(await f.endpoint.apply(create(local))).toMatchObject({ error: { code: 'INVALID_URL' } })
})

it('tests drafts without writes, and exposes a bound single-use key only during an authorized operation', async () => {
  const f = setup(), secret = key()
  let retained: (() => Promise<string>) | undefined
  f.ports.probeMetadata = async target => {
    expect(Object.isFrozen(target)).toBe(true)
    expect(target.apiBase).toBe(API_PRESETS.openai.apiBase)
    retained = target.resolveKey
    expect(await retained!() === secret).toBe(true)
    await expect(retained!()).rejects.toThrow()
    return { ok: true, data: { status: 'metadata_ok', checkedAt: 1, latencyMs: 1 } }
  }
  ok(await f.endpoint.testApi({ draft: cloud(secret) }))
  expect(ok(await f.onboarding.read()).required).toBe(true)
  expect(ok(await f.endpoint.listApi())).toEqual([])
  expect(existsSync(join(f.s.root, 'credentials'))).toBe(false)
  const e = ok(await f.endpoint.apply(create(cloud(secret)))).endpoint
  ok(await f.endpoint.testApi({ existingEndpointId: e.id, configRev: 1, draft: { ...cloud(), secret: keep } }))
  expect(f.list()[0]!.health.state).toBe('untested')
  ok(await f.endpoint.testApi({ endpointId: e.id, configRev: 1 }))
  expect(f.list()[0]!.health.state).toBe('metadata-ok')
  const call = vi.fn(async () => ({ ok: true as const, data: undefined }))
  expect((await f.withChatTarget(e.id, 1, f.ports.signal, () => false, call)).ok).toBe(false)
  expect(call).not.toHaveBeenCalled()
  ok(await f.withChatTarget(e.id, 1, f.ports.signal, () => true, async target => {
    retained = target.resolveKey
    return { ok: true, data: undefined }
  }))
  await expect(retained!()).rejects.toThrow()
  expect(f.list()[0]!.health.state).toBe('ready')
  expect(ok(await f.window().endpoint.listApi())[0]!.health.state).toBe('untested')
  f.time.now += 300_000
  expect(f.list()[0]!.health.state).toBe('untested')
})

it('blocks a swapped encrypted payload and suppresses transport diagnostics', async () => {
  const f = setup()
  const a = ok(await f.endpoint.apply(create(cloud()))).endpoint
  const b = ok(await f.endpoint.apply(create(cloud()))).endpoint
  const path = (id: string) => join(f.s.root, 'credentials',
    f.s.one<{ credentialRef: string }>('SELECT credential_ref FROM endpoints WHERE id=?', id).credentialRef + '.bin')
  writeFileSync(path(a.id), readFileSync(path(b.id)))
  f.ports.probeMetadata = async target => { await target.resolveKey!(); throw Error() }
  expect(await f.endpoint.testApi({ endpointId: a.id, configRev: 1 })).toMatchObject(unavailable)
  const privateText = key()
  f.ports.probeMetadata = async () => ({ ok: false, error: { code: ErrorCode.AUTH_REQUIRED, message: privateText, retryable: false } })
  const error = await f.endpoint.testApi({ endpointId: b.id, configRev: 1 })
  expect(JSON.stringify(error).includes(privateText)).toBe(false)
  expect(f.list().find(e => e.id === b.id)?.health).toMatchObject({ state: 'failed', issue: 'AUTH_REQUIRED' })
})

it('prevents mutation during a probe, then cancels the request on navigation', async () => {
  const f = setup()
  const e = ok(await f.endpoint.apply(create(local))).endpoint
  let signal!: AbortSignal
  f.ports.probeMetadata = (_, abort) => { signal = abort; return new Promise<never>(() => {}) }
  const pending = f.endpoint.testApi({ endpointId: e.id, configRev: 1 })
  expect(await f.window().endpoint.apply({ ...update(e), value: local })).toMatchObject({ error: { code: 'ENDPOINT_IN_USE' } })
  f.controller.abort()
  expect(await pending).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(signal.aborted).toBe(true)
})

it('refuses an expired write and quarantines reserved legacy rows', async () => {
  const f = setup()
  f.s.run("INSERT INTO endpoints(id,provider,model,api_base,credential_ref) VALUES(?,'api','old','legacy','legacy')", randomUUID())
  f.encryption.isAsyncEncryptionAvailable = async () => { f.controller.abort(); return true }
  expect(await f.endpoint.apply(create(cloud()))).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(ok(await f.window().endpoint.listApi())).toEqual([])
  expect(ok(await f.window().onboarding.read()).required).toBe(true)
})

it('times out exactly one metadata request, revokes its key reader and ignores delayed results', async () => {
  const f = setup()
  const e = ok(await f.endpoint.apply(create(cloud()))).endpoint
  let retained!: () => Promise<string>
  let finish!: () => void
  const probe = vi.fn<ProbeMetadata>(
    target => new Promise(resolve => {
      retained = target.resolveKey!
      finish = () => resolve({ ok: true, data: { status: 'metadata_ok', checkedAt: 1, latencyMs: 1 } })
    }))
  f.ports.probeMetadata = probe
  vi.useFakeTimers()
  try {
    const pending = f.endpoint.testApi({ endpointId: e.id, configRev: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toMatchObject({ error: { code: 'PROBE_TIMEOUT' } })
    await expect(retained()).rejects.toThrow()
    finish()
    await Promise.resolve()
    expect(probe).toHaveBeenCalledOnce()
    expect(f.list()[0]!.health.state).toBe('failed')
  } finally { vi.useRealTimers() }
})

it('refuses plaintext returned by a broken encryption backend before opening a file', async () => {
  const f = setup()
  f.encryption.encryptStringAsync = async text => Buffer.from(text)
  expect(await f.endpoint.apply(create(cloud()))).toMatchObject(unavailable)
  expect(existsSync(join(f.s.root, 'credentials'))).toBe(false)
})

it('does not block the store during OS authorization and loses a concurrent edit without leaking staging', async () => {
  const f = setup()
  const e = ok(await f.endpoint.apply(create(cloud()))).endpoint
  const original = readdirSync(join(f.s.root, 'credentials'))
  const decrypt = f.encryption.decryptStringAsync
  let begin!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { begin = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(f.encryption, 'decryptStringAsync').mockImplementationOnce(async bytes => {
    begin(); await resume; return decrypt(bytes)
  })
  const inFlight = f.endpoint.apply(update(e, cloud()))
  await entered
  try {
    expect(ok(await f.endpoint.listApi())).toEqual([e])
    expect(await f.vault.reconcile()).toEqual({ pending: 0 })
    ok(await f.window().endpoint.apply(update(e, { ...cloud(), label: 'Edited', secret: keep })))
  } finally { release() }
  expect(await inFlight).toMatchObject({ error: { code: 'REV_CONFLICT' } })
  expect(readdirSync(join(f.s.root, 'credentials'))).toEqual(original)
})

it('rejects a hard-linked credential before decryption and leaves the extra link untouched', async () => {
  const f = setup()
  const e = ok(await f.endpoint.apply(create(cloud()))).endpoint
  const folder = join(f.s.root, 'credentials')
  const file = join(folder, readdirSync(folder)[0]!)
  const extra = join(f.s.root, 'extra.bin')
  linkSync(file, extra)
  const decrypt = vi.spyOn(f.encryption, 'decryptStringAsync')
  f.ports.probeMetadata = async target => { await target.resolveKey!(); throw Error() }
  expect(await f.endpoint.testApi({ endpointId: e.id, configRev: 1 })).toMatchObject(unavailable)
  expect(decrypt).not.toHaveBeenCalled()
  expect(existsSync(extra)).toBe(true)
})
