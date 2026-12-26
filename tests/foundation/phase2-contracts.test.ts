import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import {
  ENGINE_COMMAND, ErrorCode, MEMORY_PHRASES, type AddedErrorCode, type ApiV2, type EndpointHealth, type MemoryRead,
  type ModelEndpoint, type PathRequest, type Result, type RunEvent, type SnapshotV2, type YxinError,
} from '@shared/contracts'
import { EventJournal, changed } from '@main/conversations/events'
import * as windows from '@main/platform/windows'
import * as execution from '@main/drivers/process'
import { EndpointHealthProbe } from '@main/drivers'
import { YxinData } from '@main/storage'
import { getEndpointHealthPresentation, getProviderDisplayName } from '@renderer/lib/format'
import { MockYxinClient } from '@renderer/lib/mock-yxin-client'
import { fixture, ok, text } from '../main/data-router/fixture'

it('keeps v2 payloads typed, scoped and free of deletion, approval and raw invocation', () => {
  expectTypeOf<AddedErrorCode>().toExtend<keyof typeof ErrorCode>()
  expectTypeOf<ApiV2['snapshot']>().returns.resolves.toEqualTypeOf<Result<SnapshotV2>>()
  expectTypeOf<ApiV2['contacts']['readMemory']>().returns.resolves.toEqualTypeOf<Result<MemoryRead>>()
  expectTypeOf<PathRequest['op']>().toEqualTypeOf<'create' | 'modify'>()
  expectTypeOf<ApiV2>().not.toHaveProperty('invoke')
  expectTypeOf<ApiV2['diff']>().not.toHaveProperty('apply')
  expectTypeOf<ApiV2['workspace']>().not.toHaveProperty('unlock')
  expectTypeOf<NonNullable<SnapshotV2['timeline']>['messages'][number]>().not.toHaveProperty('p2')
  expectTypeOf<Extract<YxinError, { code: ErrorCode.ROLLBACK_CONFLICT }>>().toHaveProperty('driftedFiles')
  expect(Object.values(MEMORY_PHRASES).flat()).toHaveLength(8)
  expect(Object.values(ErrorCode).slice(18, 27)).toEqual([
    'ASSET_REJECTED', 'ASSET_LIMIT', 'ATTACHMENT_UNSUPPORTED', 'PATCH_INVALID', 'APPROVAL_EXPIRED',
    'ROLLBACK_CONFLICT', 'PUBLICATION_UNCERTAIN', 'MEMORY_CONFLICT_STALE', 'PROBE_TIMEOUT',
  ])
})

it('replays all seven v2 changes without run sequence numbers or raw tool output', async () => {
  const f = fixture()
  const contact = await f.contact()
  const chat = await f.dm(contact.id)
  const journal = new EventJournal(f.s)
  const received: RunEvent[] = []
  const cursor = chat.nextEventSeq - 1
  const stop = await ok(journal.subscribe(chat.id, cursor, res => { if (res.ok) received.push(res.data) }))
  const reasons = ['announcement', 'groupFiles', 'diff', 'rollback', 'suggestion', 'lock'] as const
  const summary = { reason: 'execution' as const, replyId: randomUUID(), executionSummary: {
    rev: 2, totalSteps: 1, activeLabel: '正在查看文件', state: 'running' as const, doneSummary: null, hasFailure: false,
  } }
  f.s.tx(() => {
    for (const reason of reasons) changed(f.s, chat.id, reason)
    changed(f.s, chat.id, summary)
  })
  stop()
  expect(received).toHaveLength(7)
  expect(received.every(e => e.runId === null && e.generation === null && e.sourceSeq === null)).toBe(true)
  expect(received.at(-1)?.payload).toEqual({ ...summary, rev: chat.rev })
  expect(journal.read(chat.id, cursor)).toEqual(received)
  const injected = { ...summary, executionSummary: { ...summary.executionSummary, raw: 'unsafe' } }
  expect(() => f.s.tx(() => changed(f.s, chat.id, injected))).toThrow()
  expect(journal.read(chat.id, cursor)).toEqual(received)
  f.s.run("UPDATE events SET payload=json_set(payload,'$.raw','forbidden') WHERE chat_id=? AND event_seq=?", chat.id, cursor + 7)
  expect(() => journal.read(chat.id, cursor)).toThrow(/游标/)
})

it('projects empty v2 fields and never silently accepts unknown tickets, unauthorized writes or stop requests', async () => {
  const f = fixture()
  const user = await f.contact()
  const chat = await f.dm(user.id)
  await f.send(chat, [text('原消息')])
  const result = await f.snapshot(chat)
  expect(result.chats[0]).toMatchObject({ announcementPreview: null, hasUnreadAnnouncement: false })
  expect(result.timeline).toMatchObject({ announcement: null, groupFileCount: 0 })
  expect(result.timeline?.messages[0]).toMatchObject({ attachments: [], quotedAttachments: [],
    executionSummary: null, diffSummary: null, suggestion: null })
  expect(result.timeline?.dispatches[0]?.patch).toBe(false)
  expect(result.timeline?.runs[0]?.manuallyReviewed).toBe(false)
  const post = { chatId: chat.id, clientMsgId: randomUUID(), expectedRev: chat.rev, parts: [text('未授权')] }
  for (const api of [f.api, new MockYxinClient()]) {
    for (const pending of [
      api.message.send({ ...post, attachments: [{ kind: 'picked', pickId: randomUUID() }] }),
      api.message.send({ ...post, write: { files: [{ op: 'modify', path: 'a.ts' }] } }),
      api.run.verifyStop({ chatId: chat.id, runId: randomUUID(), generation: 1, workspaceId: null }),
    ]) expect(await pending).toMatchObject({ ok: false, error: { code: expect.any(String) } })
  }
  expect((await f.snapshot(chat)).timeline?.messages).toEqual(result.timeline?.messages)
})

it('seeds Claude Code as unknown, supports contacts and reports missing without probing another CLI', async () => {
  const f = fixture()
  const snap = await f.snapshot()
  const claude = snap.endpoints.find(e => e.provider === 'claude-code')!
  expect(ENGINE_COMMAND['claude-code']).toBe('claude')
  expect(getProviderDisplayName(claude.provider)).toBe('Claude Code')
  const initial = snap.health.find(h => h.endpointId === claude.id)!
  expect(initial).toMatchObject({ checkedAt: null, cli: 'unknown', protocol: 'unknown', auth: 'unknown', capabilities: [] })
  expect(getEndpointHealthPresentation(claude, initial).ready).toBe(false)
  const check = vi.fn(async () => 'unexpected')
  const probe = new EndpointHealthProbe(undefined, check)
  const endpoint = f.data.endpoints.endpoint(claude.id)
  const missing = await probe.probe(endpoint)
  expect(check).not.toHaveBeenCalled()
  expect(missing).toMatchObject({ cli: 'missing', probeIssue: 'NOT_INSTALLED', capabilities: [] })
  expect(getEndpointHealthPresentation(claude, missing)).toMatchObject({ badge: '未安装', ready: false })
  expect(await f.data.endpoints.record(missing)).toEqual(missing)
  const contact = await f.contact('本机助手', { endpointId: claude.id })
  expect((await f.dm(contact.id)).dmContactId).toBe(contact.id)
  await f.restart()
  expect((await f.snapshot()).endpoints).toEqual(snap.endpoints)
  expect(f.data.endpoints.cached(claude)).toEqual(missing)
  expect((await f.snapshot()).health.find(h => h.endpointId === claude.id)?.probeIssue).toBe('NOT_INSTALLED')
})

it('keeps a cold login diagnosis bound to its winning configuration and clears it on success', async () => {
  const f = fixture()
  const initial = (await f.snapshot()).endpoints[0]!
  const ep = await f.data.endpoints.configure(initial.id, initial.configRev, resolvePath('/mock/bin/codex'), false, 'first')
  const required: EndpointHealth = { endpointId: ep.id, configRev: ep.configRev, checkedAt: 200,
    cli: 'present', auth: 'required', protocol: 'ok', version: 'offline', capabilities: [] }
  await f.data.endpoints.record(required)
  await f.data.endpoints.record({ ...required, checkedAt: 199, probeIssue: 'timeout' })
  await f.restart()
  const cold = f.data.endpoints.cached(ep)
  expect(cold.probeIssue).toBe('AUTH_REQUIRED')
  expect(getEndpointHealthPresentation(ep, { ...cold, auth: 'unknown', protocol: 'unknown' }))
    .toMatchObject({ badge: '需登录', ready: false })
  expect(f.data.endpoints.matchesScope(ep.id, ep.configRev, 'first')).toBe(true)
  await f.data.endpoints.record({ ...required, checkedAt: 201, auth: 'verified', capabilities: ['read'] })
  await f.restart()
  expect(f.data.endpoints.cached(ep).probeIssue).toBeUndefined()
  await f.data.endpoints.record({ ...required, checkedAt: 202, probeIssue: 'handshake_failed' })
  const other = await f.data.endpoints.configure(ep.id, ep.configRev, ep.cliPath, true, 'next')
  await f.restart()
  expect(f.data.endpoints.cached(other).probeIssue).toBeUndefined()
  expect(f.data.endpoints.cached(ep).probeIssue).toBe('handshake_failed')
})

it('never probes an unsafe Claude executable or labels it uninstalled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yxin-claude-denied-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const cliPath = join(root, 'claude')
  writeFileSync(cliPath, 'not executable', { mode: 0o600 })
  const check = vi.fn(async () => 'unexpected')
  const probe = new EndpointHealthProbe(undefined, check)
  const endpoint: ModelEndpoint = { id: randomUUID(), provider: 'claude-code', model: 'default', rev: 1,
    configRev: 1, cliPath, apiBase: null, credentialRef: null }
  expect(await probe.probe(endpoint)).toMatchObject({ cli: 'unknown', probeIssue: 'unsafe_executable', capabilities: [] })
  expect(check).not.toHaveBeenCalled()
})

it('keeps Windows version-only probes unknown and rejects a changed executable', async () => {
  const cliPath = 'C:\\Tools\\claude.exe'
  const endpoint: ModelEndpoint = { id: randomUUID(), provider: 'claude-code', model: 'default', rev: 1,
    configRev: 1, cliPath, apiBase: null, credentialRef: null }
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const executable = vi.spyOn(execution, 'executable').mockReturnValue({ path: cliPath, fingerprint: 'original' })
  const version = vi.spyOn(windows, 'fileVersion').mockReturnValue('2.0.0')
  try {
    const probe = new EndpointHealthProbe()
    const health = await probe.probe(endpoint)
    expect(health).toMatchObject({ cli: 'present', version: '2.0.0', auth: 'unknown', protocol: 'unknown', capabilities: [] })
    expect(health.probeIssue).toBeUndefined()
    expect(await probe.current(endpoint)).toEqual(health)
    expect(version).toHaveBeenCalledOnce()
    probe.invalidate(endpoint.id)
    version.mockImplementationOnce(() => {
      executable.mockReturnValue({ path: cliPath, fingerprint: 'changed' })
      return '2.0.0'
    })
    await expect(probe.probe(endpoint)).rejects.toMatchObject({ status: 'STALE_GENERATION' })
  } finally { version.mockRestore(); executable.mockRestore(); platform.mockRestore() }
})

it('requires independent trusted evidence before declaring Claude ready and caches only scoped image capability', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yxin-claude-offline-'))
  const data = new YxinData(root)
  onTestFinished(async () => { await data.close(); rmSync(root, { recursive: true, force: true }) })
  const file = join(root, process.platform === 'win32' ? 'claude.exe' : 'claude')
  if (process.platform === 'win32') {
    const signer = vi.spyOn(windows, 'publisher').mockReturnValue('Anthropic')
    onTestFinished(() => { signer.mockRestore() })
  }
  writeFileSync(file, 'fixture: never execute', { mode: 0o700 })
  const id = '00000000-0000-4000-8000-000000000013'
  const endpoint: ModelEndpoint = await data.endpoints.configure(id, 1, file)
  if (process.platform === 'win32') {
    const version = vi.spyOn(windows, 'fileVersion').mockReturnValue('2.0.0')
    try {
      expect(await new EndpointHealthProbe().probe(endpoint)).toMatchObject({
        cli: 'present', version: '2.0.0', auth: 'unknown', protocol: 'unknown', capabilities: [],
      })
      expect(version).toHaveBeenCalledWith(realpathSync.native(file))
    } finally { version.mockRestore() }
  }
  const check = vi.fn(async (_file: unknown, args: readonly string[]) =>
    args[0] === '--version' ? '2.0.0 (Claude Code)' : '--input-format --output-format stream-json')
  const noProof = new EndpointHealthProbe(undefined, check)
  const cold = await noProof.probe(endpoint)
  expect(check.mock.calls[0]?.[0]).toMatchObject({ path: realpathSync.native(file) })
  expect(check.mock.calls.map(call => call[1])).toEqual([['--version'], ['--help']])
  expect(cold).toMatchObject({ cli: 'present', auth: 'unknown', protocol: 'unknown', capabilities: [] })
  const complete = new EndpointHealthProbe(() => ({ auth: 'verified', protocol: 'ok',
    capabilities: ['read', 'stream', 'image'] }), check)
  const verified: EndpointHealth = await complete.probe(endpoint)
  expect(verified.capabilities).toContain('image')
  expect(getEndpointHealthPresentation(endpoint, verified).ready).toBe(true)
  expect(await data.endpoints.record(verified)).toEqual(verified)
  const rotated = await data.endpoints.configure(id, endpoint.configRev, file, true)
  expect(data.endpoints.cached(rotated)).toMatchObject({ checkedAt: null, capabilities: [] })
  await expect(complete.current(rotated)).rejects.toMatchObject({ status: 'DRIVER_UNAVAILABLE' })
})
