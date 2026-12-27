import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AppRuntime, type NativeWindow } from '@main/app-runtime'
import { currentRun, progress } from '@main/conversations/run-state'
import { CredentialVault } from '@main/credentials'
import type { MainServices } from '@main/ipc/services'
import { windowServices } from '@main/window/chrome'
import { ErrorCode, SKIP_METADATA_MESSAGE, type ApiProtocol, type CreateApi, type Result } from '@shared/contracts'

// No public network. For keyed protocols only, terminate simulated DNS/TLS
// at the local HTTP fixture. Keep the production request, decoder and vault.
const network = vi.hoisted(() => ({ lookup: vi.fn(), tls: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: network.lookup }))
vi.mock('node:tls', () => ({ connect: network.tls }))

async function ok<T>(value: Promise<Result<T>>) {
  const r = await value
  if (!r.ok) throw Error(r.error.code)
  return r.data
}

function setup() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'ychat-integration-')))
  const project = join(base, 'project')
  mkdirSync(project)
  const secrets = new Map<string, string>()
  const review = vi.fn(async () => true)
  const evidence = vi.fn(async () => true)
  const note = join(base, 'notes.txt')
  writeFileSync(note, '附件正文')
  const port: NativeWindow = {
    gesture: () => true, confirmApi: review, confirmDelete: async () => true, confirmEvidence: evidence,
    pickDirectory: async () => project, pickImage: async () => null, reveal: vi.fn(),
    approval: () => ({ confirm: async () => false }), disclose: async () => false,
    confirmStop: async () => false, confirmRollback: async () => false, confirmAttachments: async () => false,
    pickAttachment: async () => note, saveAttachment: async () => null,
  }
  let runtime: AppRuntime
  function open() {
    runtime = new AppRuntime(join(base, 'data'), {
      vault: store => new CredentialVault(store, {
        async isAsyncEncryptionAvailable() { return true },
        async encryptStringAsync(value) {
          const bytes = randomBytes(32)
          secrets.set(bytes.toString('hex'), value)
          return bytes
        },
        async decryptStringAsync(bytes) { return { result: secrets.get(bytes.toString('hex'))!, shouldReEncrypt: false } },
      }, () => true),
      detectCli: async () => {
        const ep = runtime.data.store.one<{ id: string }>("SELECT id FROM endpoints WHERE provider='codex'")
        return { ok: true, data: { status: 'done', items: [{ endpointId: ep.id, configRev: 1,
          checkedAt: Date.now(), cli: 'present', version: '1', auth: 'verified', protocol: 'ok', capabilities: ['read'] }] } }
      },
    })
    const scope = runtime.window(port)
    let maximized = false
    const events = new EventEmitter()
    const controls = Object.assign(events, {
      isDestroyed: () => false, isMaximized: () => maximized, minimize: vi.fn(), close: vi.fn(),
      maximize() { maximized = true; events.emit('maximize') },
      unmaximize() { maximized = false; events.emit('unmaximize') },
    })
    const api: MainServices = windowServices(scope.api, controls, port.gesture,
      { platform: 'win32', packaged: true, version: '1' })
    return { runtime, s: runtime.data.store, api, scope, controls }
  }
  onTestFinished(async () => {
    await runtime?.dispose()
    rmSync(base, { recursive: true, force: true })
    vi.resetAllMocks()
  })
  return { ...open(), open, review, evidence, project }
}

async function http(protocol: ApiProtocol) {
  const requests: { method: string; body: string; keyed: boolean }[] = []
  const mode = { unsupported: false, hang: false, closed: false, disconnect: false, truncated: false }
  const secret = randomUUID()
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const bytes of req) body += bytes
    requests.push({ method: req.method!, body, keyed: Object.values(req.headers).some(v => v === secret) })
    if (req.method === 'GET') {
      if (mode.unsupported) return void res.writeHead(405).end()
      return void res.end(JSON.stringify({ models: [{ name: 'demo' }], data: [{ id: 'demo' }] }))
    }
    if (mode.disconnect) return void res.destroy()
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const data = (value: unknown) => res.write('data: ' + JSON.stringify(value) + '\n\n')
    if (protocol === 'anthropic') {
      data({ type: 'message_start' })
      data({ type: 'content_block_start', index: 0, content_block: { type: 'text' } })
      data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '答' } })
    } else if (protocol === 'gemini') data({ candidates: [{ content: { parts: [{ text: '答' }] } }] })
    else data({ choices: [{ delta: { content: mode.truncated ? 'task-list' : '答' } }] })
    if (mode.hang) {
      res.on('close', () => { mode.closed = true })
      return
    }
    if (protocol === 'anthropic') {
      data({ type: 'content_block_stop', index: 0 })
      data({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
      data({ type: 'message_stop' })
    } else if (protocol === 'gemini') data({ candidates: [{ finishReason: 'STOP' }] })
    else {
      data({ choices: [{ delta: {}, finish_reason: mode.truncated ? 'length' : 'stop' }] })
      res.write('data: [DONE]\n\n')
    }
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address() as { port: number }
  const address = '93.184.216.34'
  network.lookup.mockResolvedValue([{ address, family: 4 }])
  network.tls.mockImplementation(({ signal }) => {
    const socket = connect({ host: '127.0.0.1', port, signal })
    socket.once('connect', () => {
      Object.defineProperties(socket, { authorized: { value: true }, remoteAddress: { value: address }, remotePort: { value: 443 } })
      socket.emit('secureConnect')
    })
    return socket
  })
  const common = { apiPreset: 'custom', label: protocol, model: 'demo' } as const
  const draft: CreateApi = protocol === 'openai-compatible' ? { ...common, apiProtocol: protocol, access: 'loopback-none',
    apiBase: 'http://127.0.0.1:' + port + '/v1', secret: { op: 'none' } } : { ...common, apiProtocol: protocol,
    access: 'https-key', apiBase: 'https://api.example.com/v1', secret: { op: 'replace', key: secret } }
  return { draft, requests, mode, secret }
}

async function friend(api: MainServices, value: CreateApi) {
  const { endpoint } = await ok(api.endpoint.apply({ op: 'create', expectedRev: 0, value }))
  const endpointId = endpoint.id
  const role = await ok(api.contacts.apply({ op: 'create', expectedRev: 0, value: {
    endpointId, displayName: '读者', instructions: '专属人设', initialMemory: '独立记忆',
    avatarAssetId: null, groupId: null, sortKey: 9999,
  } }))
  const chat = await ok(api.conversation.apply({ op: 'create', expectedRev: 0, value: { kind: 'dm', contactId: role.id } }))
  const input = { chatId: chat.id, clientMsgId: randomUUID(), expectedRev: chat.rev,
    parts: [{ kind: 'text' as const, text: '只读' }] }
  return { endpointId, input, role, endpoint }
}

it.each(['openai-compatible', 'anthropic', 'gemini'] as const)('production services stream and cancel %s once', async protocol => {
  const { api, scope, review, runtime, open, s } = setup()
  const { draft, requests, mode, secret } = await http(protocol)
  expect((await ok(api.onboarding.read())).required).toBe(true)
  await ok(scope.onReady())
  const completed = await ok(api.onboarding.complete({ mode: 'enter_with_samples' }))
  expect(completed.createdContactIds).toHaveLength(2)
  expect((await ok(api.snapshot({}))).contacts.map(c => c.displayName)).toEqual(['开发', '审查'])
  mode.unsupported = true
  expect(await ok(api.endpoint.testApi({ draft }))).toMatchObject({
    status: 'skipped_unsupported', message: SKIP_METADATA_MESSAGE,
  })
  const { endpointId, input, endpoint, role } = await friend(api, draft)
  expect(endpoint.billingKind).toBe(protocol === 'openai-compatible' ? 'local_model' : 'api_payg')
  expect((await api.message.send(input)).ok).toBe(false)
  mode.unsupported = false
  await ok(api.endpoint.testApi({ endpointId, configRev: 1 }))
  review.mockResolvedValueOnce(false)
  expect((await api.message.send(input)).ok).toBe(false)
  expect(requests.map(r => r.method)).toEqual(['GET', 'GET'])
  await ok(api.snapshot({ chatId: input.chatId }))
  const pick = await ok(api.asset.pick({ chatId: input.chatId, kind: 'text' }))
  const withText = { ...input, attachments: [{ kind: 'picked' as const, pickId: pick.pickId }] }
  const sent = await ok(api.message.send(withText))
  expect(await ok(api.message.send(withText))).toEqual(sent)
  const state = (id: string) => s.one<{ state: string }>('SELECT state FROM runs WHERE id=?', id).state
  await vi.waitFor(() => expect(state(sent.targets[0]!.runId)).toBe('succeeded'))
  expect(s.one('SELECT stage,receipt FROM outbox')).toEqual({ stage: 'closed', receipt: 'api-stream' })
  expect(requests[2]!.body).toContain('独立记忆')
  expect(requests[2]!.body).toContain('附件正文')
  expect(review).toHaveBeenCalledTimes(2)
  expect(requests[2]!.body).not.toContain(role.id)
  expect(requests[2]!.body).not.toContain(secret)
  expect(requests.every(r => r.keyed === (protocol !== 'openai-compatible'))).toBe(true)
  mode.hang = true
  const next = await ok(api.message.send({ ...input, clientMsgId: randomUUID() }))
  const { runId, generation } = next.targets[0]!
  await vi.waitFor(() => expect(state(runId)).toBe('running'))
  expect((await api.run.cancel({ runId, generation: generation - 1 })).ok).toBe(false)
  await ok(api.run.cancel({ runId, generation }))
  await vi.waitFor(() => { expect(state(runId)).toBe('cancelled'); expect(mode.closed).toBe(true) })
  const { chatId } = input
  const before = await ok(api.snapshot({ chatId }))
  expect(before.timeline!.messages[1]!.parts[0]).toMatchObject({ text: '答' })
  expect(JSON.stringify([before, endpoint, await ok(api.endpoint.listApi())])).not.toContain(secret)
  const ticket = await ok(api.endpoint.inspectDelete({ endpointId }))
  expect(ticket).toMatchObject({ affectedCount: 1, disposition: 'archive' })
  await ok(api.endpoint.deleteApi({ endpointId, reviewId: ticket.reviewId, disposition: 'archive', expectedRev: ticket.rev }))
  await runtime.dispose()
  const reopened = open()
  const after = await ok(reopened.api.snapshot({ chatId }))
  expect(after.onboarding.required).toBe(false)
  expect(after.contacts.find(c => c.id === role.id)?.endpointRemoved).toBe(true)
  expect(after.timeline).toEqual(before.timeline)
  expect(requests.map(r => r.method)).toEqual(['GET', 'GET', 'POST', 'POST'])
  expect(reopened.runtime.data.ledger.pending()).toEqual([])
})

it('paginates 602 real sends, locates a displayed quote, handles window events and revokes the epoch', async () => {
  const { api, scope, controls, runtime, open } = setup()
  await ok(api.onboarding.complete({ mode: 'skip' }))
  const changes: boolean[] = []
  const stop = await ok(api.window.onStateChanged(e => changes.push(e.isMaximized)))
  await ok(api.window.toggleMaximize())
  expect((await ok(api.app.info())).isMaximized).toBe(true)
  await ok(api.window.toggleMaximize())
  stop()
  await ok(api.window.minimize())
  await ok(api.window.close())
  expect(controls.close).toHaveBeenCalledOnce()
  expect(controls.minimize).toHaveBeenCalledOnce()
  expect(changes).toEqual([true, false])
  const { pickId } = await ok(api.directory.pick({}))
  const { id: chatId, rev: expectedRev } = await ok(api.conversation.apply({ op: 'create', expectedRev: 0,
    value: { kind: 'project', title: '长会话', memberIds: [], pickId } }))
  const ids: string[] = []
  for (let n = 1; n <= 602; ++n) {
    const msg = await ok(api.message.send({ chatId, expectedRev, clientMsgId: randomUUID(),
      parts: [{ kind: 'text', text: '第' + n + '条' }], ...(n === 602 && { replyToMessageId: ids[2]! }) }))
    ids.push(msg.inputId)
  }
  const page = (await ok(api.snapshot({ chatId }))).timeline!
  expect(page.messages).toHaveLength(50)
  const around = await ok(api.messages.loadAround({ chatId, targetMsgSeq: 3 }))
  expect(around.messages[2]?.id).toBe(ids[2])
  const seen = page.messages.map(m => m.id)
  while (seen.length < ids.length) {
    const earlier = await ok(api.messages.listBefore({ chatId, beforeMsgSeq: ids.length - seen.length + 1 }))
    expect(earlier.messages.length).toBeGreaterThan(0)
    seen.unshift(...earlier.messages.map(m => m.id))
  }
  expect(seen).toEqual(ids)
  scope.dispose()
  expect((await api.messages.loadAround({ chatId, targetMsgSeq: 3 })).ok).toBe(false)
  await runtime.dispose()
  expect((await ok(open().api.snapshot({ chatId }))).timeline).toEqual(page)
}, 120_000)

it.each([false,true])('drains a read-only POST without replay (legacy blocked row: %s)', async legacy => {
  const { api, s, project, evidence, open, runtime } = setup()
  const { draft, mode, requests } = await http('openai-compatible')
  const { role, endpointId } = await friend(api, draft)
  await ok(api.endpoint.testApi({ endpointId, configRev: 1 }))
  writeFileSync(join(project, 'a.ts'), 'const allowed = 1')
  writeFileSync(join(project, 'b.ts'), 'const unrelated = 2')
  const { pickId } = await ok(api.directory.pick({}))
  const { id: chatId, rev: expectedRev } = await ok(api.conversation.apply({ op: 'create', expectedRev: 0,
    value: { kind: 'project', title: '资料', memberIds: [role.id], pickId } }))
  const input = { chatId, expectedRev, clientMsgId: randomUUID(),
    parts: [{ kind: 'mention' as const, contactId: role.id }, { kind: 'text' as const, text: '读取 a.ts' }] }
  expect((await api.message.send({ ...input, write: { files: [{ path: 'a.ts', op: 'modify' }] } })).ok).toBe(false)
  const state = (id: string) => s.one<{ state: string }>('SELECT state FROM runs WHERE id=?', id).state
  evidence.mockResolvedValueOnce(false)
  const refusal = await ok(api.message.send({ ...input, clientMsgId: randomUUID() }))
  await vi.waitFor(() => expect(state(refusal.targets[0]!.runId)).toBe('failed'))
  expect(requests).toHaveLength(1)
  if (legacy) {
    // Simulate the previous release's disconnect handler, keeping real
    // transactions, lock transitions, IPC and restart recovery in the test.
    vi.spyOn(runtime.data.ledger, 'settleInTransaction').mockImplementationOnce((key, _, error) => {
      expect(error).toBe(ErrorCode.DELIVERY_UNKNOWN)
      s.run("UPDATE outbox SET stage='unknown',rev=rev+1 WHERE run_id=? AND stage='sending'", key.runId)
      progress(s, currentRun(s, key.runId, key.generation), 'reconciling', error)
    })
  }
  mode.disconnect = true
  const sent = await ok(api.message.send(input))
  const runId = sent.targets[0]!.runId
  await vi.waitFor(() => expect(state(runId)).toBe(legacy ? 'reconciling' : 'failed'))
  expect(s.one('SELECT error FROM runs WHERE id=?', runId)).toEqual({ error: 'DELIVERY_UNKNOWN' })
  expect(s.one('SELECT status FROM leases WHERE run_id=?', runId)).toEqual({ status: legacy ? 'blocked' : 'released' })
  expect(evidence).toHaveBeenCalledTimes(2)
  expect(requests[1]?.body).toContain('const allowed')
  expect(requests[1]?.body).not.toContain('const unrelated')
  expect(s.one('SELECT stage,receipt FROM outbox WHERE run_id=?', runId))
    .toEqual({ stage: legacy ? 'unknown' : 'closed', receipt: null })
  await runtime.dispose()
  const reopened = open()
  expect(reopened.runtime.data.ledger.pending()).toEqual([])
  expect(reopened.s.one('SELECT state,error FROM runs WHERE id=?', runId))
    .toEqual({ state: 'failed', error: 'DELIVERY_UNKNOWN' })
  expect(await ok(reopened.api.message.send(input))).toEqual(sent)
  expect(requests).toHaveLength(2)
  mode.disconnect = false
  await ok(reopened.api.endpoint.testApi({ endpointId, configRev: 1 }))
  const next = await ok(reopened.api.message.send({ ...input, clientMsgId: randomUUID() }))
  await vi.waitFor(() => expect(reopened.s.one('SELECT state FROM runs WHERE id=?', next.targets[0]!.runId))
    .toEqual({ state: 'succeeded' }))
  expect(requests.map(r => r.method)).toEqual(['GET', 'POST', 'GET', 'POST'])
})

it('requires fresh saved-service check and consent, keeps truncated replies without blocking the next turn', async () => {
  const { api, s, review } = setup()
  const { draft, requests, mode } = await http('openai-compatible')
  mode.unsupported = true
  await ok(api.endpoint.testApi({ draft }))
  const { input, endpointId } = await friend(api, draft)
  expect((await api.message.send(input)).ok).toBe(false)
  expect(review).not.toHaveBeenCalled()
  await ok(api.endpoint.testApi({ endpointId, configRev: 1 }))
  expect((await ok(api.endpoint.listApi()))[0]?.health.state).toBe('unsupported')
  review.mockResolvedValueOnce(false)
  expect((await api.message.send(input)).ok).toBe(false)
  expect(requests.map(r => r.method)).toEqual(['GET', 'GET'])
  mode.truncated = true
  const first = await ok(api.message.send(input))
  const state = (id: string) => s.one('SELECT state,error FROM runs WHERE id=?', id)
  await vi.waitFor(() => expect(state(first.targets[0]!.runId))
    .toEqual({state: 'failed', error: 'OUTPUT_TRUNCATED'}))
  const timeline = (await ok(api.snapshot({chatId: input.chatId}))).timeline!
  expect(timeline.messages[1]?.parts[0]).toMatchObject({text: 'task-list'})
  mode.truncated = false
  const second = await ok(api.message.send({...input, clientMsgId: randomUUID()}))
  await vi.waitFor(() => expect(state(second.targets[0]!.runId)).toMatchObject({ state: 'succeeded' }))
  expect(review).toHaveBeenCalledTimes(3)
  const original = s.now.bind(s)
  vi.spyOn(s, 'now').mockImplementation(() => original() + 301_000)
  expect((await api.message.send({...input, clientMsgId: randomUUID()})).ok).toBe(false)
  expect(requests.map(r => r.method)).toEqual(['GET', 'GET', 'POST', 'POST'])
})
