import { EventEmitter, once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { avatarUrl, ErrorCode, type ContextPack, type PackV2, type Result, type RunEvent, type Send } from '@shared/contracts'
import * as publisher from '@main/security/publish'
import { AppRuntime, type NativeWindow } from '@main/app-runtime'
import { EndpointHealthProbe, StructuredDriverRegistry } from '@main/drivers'
import type { EngineHost } from '@main/drivers/local'
import { avatarResponse } from '@main/ipc/protocols'
import type { ExitAudit } from '@main/runner'
import { openSqlite } from '@main/storage/sqlite-driver'
import type { NativeApprovalPrompter } from '@main/security'

async function ok<T>(value: Promise<Result<T>>) {
  const res = await value
  if (!res.ok) throw Error(res.error.code)
  return res.data
}

async function setup(productionScan = false) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'yxin-runtime-')))
  const root = join(dir, 'private')
  const project = join(dir, 'project')
  mkdirSync(project)
  const alias = join(dir, 'alias')
  symlinkSync(project, alias)
  const registry = new StructuredDriverRegistry()
  const confirm = vi.fn<NativeApprovalPrompter['confirm']>(async () => true)
  const port: NativeWindow = {
    gesture: () => true, approval: () => ({ confirm }),
    pickAttachment: async () => null, saveAttachment: async () => null,
    disclose: async () => false, confirmAttachments: async () => false,
    confirmRollback: async () => false, confirmStop: async () => false,
    pickDirectory: async () => project, reveal: vi.fn(), pickImage: async () => null,
  }
  const mode = { next: 'relay', evidence: true, observe: () => {} }
  const isolated: string[] = []
  const audits: ExitAudit[] = []
  const calls: (ContextPack | PackV2)[] = []
  // Only temporary Node fixture executables. Neither discovery nor a network
  // connection to a provider is possible, even on signed-in machines.
  for (const name of ['codex', 'agy']) writeFileSync(join(dir, name), '#!' + process.execPath + '\n' +
    readFileSync(join('tests/main/drivers-safety/agent.cjs'), 'utf8'), { mode: 0o700 })
  const host: EngineHost = {
    resolve: engine => engine === 'claude-code' ? null : join(dir, engine === 'codex' ? 'codex' : 'agy'),
    health: new EndpointHealthProbe(() => ({ auth: 'verified', protocol: 'ok',
      capabilities: ['read', 'write', 'stream', 'cancel'] }),
    async (_, args) => args[0] === '--version' ? '1.6.4' : 'app-server acp --stdio'),
    isolate: () => {
      const home = mkdtempSync(join(dir, 'fake-'))
      isolated.push(home)
      writeFileSync(join(home, 'mode'), mode.next)
      return { permit: { isolated: true, billing: 'membership', cwd: home, home,
        grant: ['read', 'write', 'stream', 'cancel'],
        agyData: { appDataDir: join(home, 'data'), geminiDir: join(home, 'gemini') } }, dispose() {} }
    },
    create: options => {
      const driver = registry.create(options)
      const send = driver.send.bind(driver)
      driver.send = async pack => { calls.push(pack); await send(pack) }
      const sendV2 = driver.sendV2.bind(driver)
      driver.sendV2 = async pack => { calls.push(pack); await sendV2(pack) }
      return driver
    },
    async dispose() {},
  }
  const open = () => new AppRuntime(root, { host, timeouts: { termMs: 150, killMs: 2000,
    recheckMs: 30_000 }, ...(productionScan ? {} : { backgroundStopped: () => { mode.observe(); return mode.evidence } }), report: (_, state, audit) => {
    if (['succeeded', 'failed', 'cancelled', 'stop_unverified'].includes(state)) audits.push(audit)
  } })
  let runtime = open()
  onTestFinished(async () => {
    try { await runtime.dispose() } finally { rmSync(dir, { force: true, recursive: true }) }
  })
  // Exercise the original v1 intent journal, crash checkpoints, candidate
  // deltas and publish helper here. Production always uses v2 acceptance,
  // including createPath (covered separately by phase2-runtime.test.ts).
  const dataWindow = runtime.data.window.bind(runtime.data)
  const legacy = vi.spyOn(runtime.data, 'window').mockImplementation(({ confirmPatch, ...ports } = {}) =>
    dataWindow({ ...ports, phase2: false, confirmWrite: async scope => {
      if (!confirmPatch) return false
      return confirmPatch({ ...scope, files: [{ op: 'create', path: scope.createPath }] })
    } }))
  const win = runtime.window(port)
  legacy.mockRestore()
  const { api } = win
  const initial = await ok(api.snapshot({}))
  expect(initial.health.map(h => h.auth)).toEqual(['unknown', 'unknown', 'unknown'])
  for (const e of initial.endpoints) {
    const health = await ok(api.endpoint.check({ endpointId: e.id, configRev: e.configRev }))
    if (e.provider === 'claude-code')
      expect(health).toMatchObject({ cli: 'missing', probeIssue: 'NOT_INSTALLED', capabilities: [] })
  }
  const group = (await ok(api.groups.apply({ op: 'create', expectedRev: 0, value: { name: '开发', sortKey: 1 } }))).group!
  const contact = (displayName: string, index: number) => ok(api.contacts.apply({ op: 'create', expectedRev: 0, value: {
    displayName, avatarAssetId: null, groupId: group.id, endpointId: initial.endpoints[index]!.id,
    sortKey: index + 1, instructions: displayName + '的职责', initialMemory: displayName + '的记忆',
  } }))
  const a = await contact('老张', 0), b = await contact('小林', 1), c = await contact('老王', 0)
  const create = (pickId: string) => api.conversation.apply({ op: 'create', expectedRev: 0,
    value: { kind: 'project', title: '验收', memberIds: [a.id, b.id, c.id], pickId } })
  const pick = await ok(api.directory.pick({}))
  const chat = await ok(create(pick.pickId))
  const message = (contactId: string, extra: Partial<Send> = {}): Send => ({
    chatId: chat.id, clientMsgId: randomUUID(), expectedRev: chat.rev,
    parts: [{ kind: 'mention', contactId }, { kind: 'text', text: '请处理' }], ...extra,
  })
  const timeline = async (client = api) => (await ok(client.snapshot({ chatId: chat.id }))).timeline!
  // Subscribe before sending. Remember delivered events so an immediately
  // completed sibling cannot be missed while waiting for another member.
  const updates = new EventEmitter()
  const seen = new Set<string>()
  await ok(api.subscribe(chat.id, 0, next => {
    if (!next.ok || !next.data.runId) return
    const event = next.data
    const id = event.runId + ':' + (event.kind === 'reply.delta' ? 'delta' : event.payload.state)
    seen.add(id)
    updates.emit(id)
  }))
  const waitFor = async (runId: string, state: string) => {
    const id = runId + ':' + state
    if (!seen.has(id)) await once(updates, id)
  }
  const done = async (body: Send, state = 'succeeded') => {
    const accepted = await ok(api.message.send(body))
    await Promise.all(accepted.targets.map(target => waitFor(target.runId, state)))
    const t = await timeline()
    expect(accepted.targets.map(target => t.runs.find(r => r.id === target.runId)?.state))
      .toEqual(accepted.targets.map(() => state))
    return accepted
  }
  return { a, b, c, group, chat, api, win, timeline, waitFor, message, done, mode, calls, project, root, confirm, pick,
    port, alias, create, get runtime() { return runtime }, host, audits, isolated, async restart() {
      await runtime.dispose()
      runtime = open()
      return runtime.window(port).api
    } }
}

it('writes once, routes only explicit targets, pins code across edits and reopens without delivery', async () => {
  const f = await setup()
  const { a, b, api, calls, message, done, timeline, project, confirm, chat } = f
  const frames: RunEvent[] = []
  const stop = await ok(api.subscribe(chat.id, 0, next => { if (next.ok) frames.push(next.data) }))
  const input = message(a.id, { write: { createPath: 'example.ts' } })
  const first = await done(input)
  expect(await ok(api.message.send(input))).toEqual(first)
  expect(confirm).toHaveBeenCalledTimes(1)
  const path = join(project, 'example.ts')
  const text = readFileSync(path, 'utf8')
  expect(text).toContain('@小林')
  expect(confirm.mock.calls[0]?.[2]).toBe(text)
  expect(f.runtime.data.store.one('SELECT stage,before_absent FROM write_intents'))
    .toEqual({ stage: 'applied', beforeAbsent: 1 })
  expect((await done(message(a.id, { parts: [{ kind: 'text', text: '@小林 仅记录' }] }))).targets).toEqual([])
  expect(calls).toHaveLength(1)
  writeFileSync(path, 'external')
  const second = await done(message(b.id, { replyToMessageId: first.targets[0]!.replyId }))
  expect(calls).toHaveLength(2)
  expect(calls[1]?.quote?.codeVersionId).toBe((await timeline()).runs[0]!.outputVersionId)
  expect(calls[1]?.code?.files[0]?.text).toBe(text)
  expect(calls[1]?.memory).toBe('小林的记忆')
  expect(JSON.stringify(calls[1])).not.toContain('老张的记忆')
  expect(readFileSync(path, 'utf8')).toBe('external')
  await done(message(a.id, { replyToMessageId: second.targets[0]!.replyId }))
  expect(calls.map(c => c.contactId)).toEqual([a.id, b.id, a.id])
  stop()
  const before = await timeline()
  expect(before.messages).toHaveLength(7)
  expect(frames.map(f => f.eventSeq)).toEqual(frames.map((_, i) => i + 1))
  expect(frames.filter(f => f.kind === 'reply.delta')).toHaveLength(6)
  const reopened = await f.restart()
  expect(await timeline(reopened)).toEqual(before)
  const replay: RunEvent[] = []
  const off = await ok(reopened.subscribe(chat.id, 0, e => { if (e.ok) replay.push(e.data) }))
  off()
  expect(replay).toEqual(frames)
  expect(await ok(reopened.message.send(input))).toEqual(first)
  expect(calls).toHaveLength(3)
  expect(readdirSync(project)).toEqual(['example.ts'])
})

it('separates personas, preserves optimistic edits and shares only explicit human file references', async () => {
  const { a, c, api, group, done, message, calls, root, project, restart } = await setup()
  const contactId = a.id
  await ok(api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '私有更新' }))
  expect(await api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '覆盖' }))
    .toMatchObject({ ok: false, error: { code: 'REV_CONFLICT', currentRev: 2 } })
  expect(readFileSync(join(root, 'contacts', a.id, 'memory.md'), 'utf8')).toBe('私有更新')
  await ok(api.groups.apply({ op: 'delete', id: group.id, expectedRev: group.rev }))
  writeFileSync(join(project, 'sample.ts'), 'const n = 3')
  writeFileSync(join(project, 'ignored.ts'), 'do not send')
  await done(message(a.id, { parts: [{ kind: 'mention', contactId }, { kind: 'mention', contactId: c.id },
    { kind: 'text', text: '读 sample.ts' }] }))
  expect(calls[0]?.code?.id).toBe(calls[1]?.code?.id)
  expect(calls[0]?.code?.files.map(x => x.path)).toEqual(['sample.ts'])
  expect(calls.map(x => x.memory).sort()).toEqual(['私有更新', '老王的记忆'].sort())
  const reopened = await restart()
  expect((await ok(reopened.snapshot({}))).contacts.every(x => x.groupId === null)).toBe(true)
  expect(await ok(reopened.contacts.readMemory({ contactId }))).toEqual({ rev: 2, conflict: null, memory: '私有更新' })
  expect(await ok(reopened.contacts.readMemory({ contactId: c.id }))).toEqual({ rev: 1, conflict: null, memory: '老王的记忆' })
  expect(calls).toHaveLength(2)
})

it('keeps uncertain cancellation blocked across aliases, groups and restart after a real hung fixture', async () => {
  const f = await setup()
  const { port, alias, api, mode, create, message, a, isolated, audits, restart } = f
  port.pickDirectory = async () => alias
  const other = await ok(create((await ok(api.directory.pick({}))).pickId))
  expect(other.workspaceId).toBe(f.chat.workspaceId)
  const invalidations = vi.fn()
  const off = await ok(api.subscribeChats(invalidations))
  mode.next = 'hang'
  mode.evidence = false
  const target = (await ok(api.message.send(message(a.id)))).targets[0]!
  await f.waitFor(target.runId, 'delta')
  expect(existsSync(join(isolated[0]!, 'pid'))).toBe(true)
  expect((await ok(api.snapshot({}))).chats.every(c => c.lockState === 'reading')).toBe(true)
  const key = { runId: target.runId, generation: target.generation }
  expect(await api.run.cancel({ ...key, generation: key.generation + 1 })).toMatchObject({ error: { code: 'STALE_GENERATION' } })
  expect((await ok(api.run.cancel(key))).state).toBe('stopping')
  await f.waitFor(target.runId, 'stop_unverified')
  expect(audits[0]?.signals).toContain('SIGKILL')
  expect(invalidations.mock.calls.length).toBeGreaterThan(1)
  expect(invalidations.mock.calls.every(args => !args.length)).toBe(true)
  off()
  for (const client of [api, null]) {
    const current = client ?? await restart()
    const chats = (await ok(current.snapshot({}))).chats
    expect(chats.map(c => c.lockState)).toEqual(['blocked', 'blocked'])
    expect(chats.filter(c => c.hasStopUnverified)).toHaveLength(1)
    expect(await current.message.send(message(a.id, { chatId: other.id, write: { createPath: 'blocked.ts' } })))
      .toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
  }
  expect(f.calls).toHaveLength(1)
})

it('never writes after refusal, external change or attempts at escape, delete or overwrite', async () => {
  const { a, api, project, confirm, message, done, calls, timeline } = await setup()
  const write = (createPath: string) => message(a.id, { write: { createPath } })
  writeFileSync(join(project, 'existing.ts'), 'external')
  for (const path of ['../bad.ts', '/tmp/no.ts', '.env', 'existing.ts', 'package.json', 'node_modules/x.ts'])
    expect(await api.message.send(write(path))).toMatchObject({ error: { code: 'UNSAFE_PATH' } })
  const deletion = { ...write('existing.ts'), write: { operation: 'delete', createPath: 'existing.ts' } }
  expect(await api.message.send(deletion)).toMatchObject({ error: { code: 'INVALID' } })
  expect(calls).toHaveLength(0)
  confirm.mockResolvedValueOnce(false)
  await done(write('refused.ts'), 'failed')
  confirm.mockImplementationOnce(async () => { writeFileSync(join(project, 'race.ts'), 'theirs'); return true })
  await done(write('race.ts'), 'failed')
  expect((await timeline()).runs.map(r => r.error)).toEqual(['UNAUTHORIZED', 'BASE_CHANGED'])
  expect(readFileSync(join(project, 'race.ts'), 'utf8')).toEqual('theirs')
  expect(readFileSync(join(project, 'existing.ts'), 'utf8')).toEqual('external')
  expect(readdirSync(project).sort()).toEqual(['existing.ts', 'race.ts'])
})

it('rejects forged, reused and cross-window directory handles and non-image URLs', async () => {
  const { pick, create, chat, port, api, runtime, win, project, root } = await setup()
  expect(await create(pick.pickId)).toMatchObject({ error: { code: ErrorCode.UNAUTHORIZED } })
  expect(await create(randomUUID())).toMatchObject({ ok: false })
  expect(await create((await ok(runtime.window(port).api.directory.pick({}))).pickId)).toMatchObject({ ok: false })
  await ok(api.directory.reveal({ workspaceId: chat.workspaceId! }))
  expect(port.reveal).toHaveBeenCalledWith(project)
  expect(await api.directory.reveal({ workspaceId: randomUUID() })).toMatchObject({ ok: false })
  port.pickDirectory = async () => root
  expect(await api.directory.pick({})).toMatchObject({ ok: false })
  const presets = await ok(api.avatar.presets())
  expect(new Set(presets.map(id => win.resolveAvatar(id)?.bytes.toString('base64'))).size).toBe(6)
  const url = avatarUrl(presets[0]!)
  const response = (url: string) => avatarResponse({ url, method: 'GET' }, win)
  expect(response(url).headers.get('Content-Type')).toBe('image/png')
  expect(response(avatarUrl(randomUUID())).status).toBe(404)
  for (const path of [url + '?x', url + '#z', url + '/../', url.replace('avatar/', 'avatar/%2e/')])
    expect(response(path).status).toBe(400)
  win.dispose()
  expect(response(url).status).toBe(404)
})

it.each([0, 38])('rechecks exit %i after publication and before terminal commit without republishing', async code => {
  const f = await setup()
  const crash = f.root + '-crash'
  const store = f.runtime.data.store
  f.mode.observe = () => {
    if (!store.get("SELECT 1 FROM write_intents WHERE stage='applied'") || existsSync(crash)) return
    mkdirSync(crash, { mode: 0o700 })
    store.run('VACUUM INTO ?', join(crash, 'yxin.sqlite'))
    cpSync(join(f.root, 'versions'), join(crash, 'versions'), { recursive: true })
    cpSync(join(f.root, 'contacts'), join(crash, 'contacts'), { recursive: true })
  }
  await f.done(f.message(f.a.id, { write: { createPath: 'new.ts' } }))
  await f.runtime.dispose()
  if (code !== 0) {
    const db = openSqlite(join(crash, 'yxin.sqlite'))
    try { db.prepare("UPDATE shutdown_audits SET evidence=json_set(evidence,'$.code',?)").run(code) }
    finally { db.close() }
  }
  const restored = new AppRuntime(crash, { host: f.host })
  try {
    const t = await f.timeline(restored.window(f.port).api)
    expect(t.runs[0]).toMatchObject({ state: code === 0 ? 'succeeded' : 'reconciling', outputVersionId: expect.any(String) })
    expect(t.workspace?.lockState).toBe(code === 0 ? 'idle' : 'blocked')
    expect(f.calls).toHaveLength(1)
    expect(f.confirm).toHaveBeenCalledTimes(1)
    expect(readdirSync(f.project)).toEqual(['new.ts'])
  } finally { await restored.dispose() }
})

it('cancels a pending sheet before an approval can be consumed and resumes the next writer', async () => {
  const { confirm, api, message, a, project, timeline, calls, waitFor } = await setup()
  let answer!: (allow: boolean) => void
  const opened = new Promise<void>(ready => {
    confirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; ready() }))
  })
  const send = (createPath: string) => ok(api.message.send(message(a.id, { write: { createPath } })))
  const first = (await send('before.ts')).targets[0]!
  await opened
  expect(confirm).toHaveBeenCalledOnce()
  const second = (await send('next.ts')).targets[0]!
  expect(calls).toHaveLength(1)
  await ok(api.run.cancel({ runId: first.runId, generation: first.generation }))
  answer(true)
  await Promise.all([waitFor(first.runId, 'cancelled'), waitFor(second.runId, 'succeeded')])
  expect((await timeline()).runs.map(r => r.state)).toEqual(['cancelled', 'succeeded'])
  expect(readdirSync(project)).toEqual(['next.ts'])
})

it('isolates custom PNG preview grants and binds the normalized asset across restart', async () => {
  const { runtime, win, api, port, a, restart } = await setup()
  const preset = (await ok(api.avatar.presets()))[0]!
  port.pickImage = async () => ({ mime: 'image/png', bytes: win.resolveAvatar(preset)!.bytes })
  port.decoder = async () => Buffer.alloc(256 * 256 * 4, 255)
  const preview = runtime.window(port)
  const { avatarAssetId } = await ok(preview.api.avatar.pick())
  expect(preview.resolveAvatar(avatarAssetId)).toBeTruthy()
  expect(win.resolveAvatar(avatarAssetId)).toBeNull()
  const { groupId, endpointId, displayName, sortKey, instructions, rev } =
    (await ok(preview.api.snapshot({}))).contacts.find(c => c.id === a.id)!
  await ok(preview.api.contacts.apply({ op: 'update', id: a.id, expectedRev: rev,
    value: { groupId, endpointId, displayName, sortKey, instructions, avatarAssetId } }))
  expect(win.resolveAvatar(avatarAssetId)?.bytes.readUInt32BE(16)).toBe(256)
  expect((await ok((await restart()).snapshot({}))).contacts.find(c => c.id === a.id)?.avatarAssetId).toBe(avatarAssetId)
})

it('refuses required over-budget text before spawning and never resends after a crash boundary', async () => {
  const { a, api, calls, message, done, timeline, isolated, runtime, restart } = await setup()
  await done(message(a.id, { parts: [{ kind: 'mention', contactId: a.id }, { kind: 'text', text: 'x'.repeat(40_000) }] }), 'failed')
  expect((await timeline()).runs[0]?.error).toBe('CONTEXT_LIMIT')
  expect(isolated.some(dir => existsSync(join(dir, 'frames')))).toBe(false)
  const raw = runtime.data.window()
  const { inputId } = await ok(raw.api.message.send(message(a.id)))
  await runtime.data.ledger.claim(inputId)
  runtime.data.store.tx(() => runtime.data.store.run("UPDATE outbox SET stage='sending' WHERE stage='ready'"))
  await ok(raw.api.message.send(message(a.id)))
  raw.dispose()
  expect((await timeline(api)).runs).toHaveLength(3)
  const reloaded = await timeline(await restart())
  expect(reloaded.runs[1]).toMatchObject({ state: 'reconciling', error: 'DELIVERY_UNKNOWN' })
  expect(reloaded.workspace?.lockState).toBe('blocked')
  expect(reloaded.runs[2]?.state).toBe('cancelled')
  expect(calls).toHaveLength(0)
})

async function reapFixture(pid: number) {
  try { process.kill(pid, 'SIGKILL') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 })
}

it('P0-1 cleans up a detectable detached descendant without releasing the production block', async () => {
  const f = await setup(true)
  f.mode.next = 'escape'
  const target = (await ok(f.api.message.send(f.message(f.a.id, { write: { createPath: 'first.txt' } })))).targets[0]!
  await f.waitFor(target.runId, 'delta')
  const escaped = Number(readFileSync(join(f.isolated[0]!, 'escaped'), 'utf8'))
  expect(escaped).toBeGreaterThan(1)
  try {
    expect(() => process.kill(escaped, 0)).not.toThrow()
    await ok(f.api.run.cancel({ runId: target.runId, generation: target.generation }))
    await f.waitFor(target.runId, 'stop_unverified')
    expect(f.audits[0]).toMatchObject({ code: 0, drained: true, backgroundStopped: false,
      signalledDescendants: [escaped] })
    expect((await f.timeline()).workspace?.lockState).toBe('blocked')
    expect(await f.api.message.send(f.message(f.a.id, { write: { createPath: 'second.txt' } })))
      .toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
    expect(f.confirm).not.toHaveBeenCalled()
    expect(readdirSync(f.project)).toEqual([])
    await vi.waitFor(() => expect(() => process.kill(escaped, 0)).toThrow(), { timeout: 10_000 })
  } finally { await reapFixture(escaped) }
})

it.each([1, 2, 3, 4, 5, 6])('P0-1 rejects a second writer after an unmarked EOF escape and restart #%i', async () => {
  const f = await setup(true)
  f.mode.next = 'escape-eof'
  const write = (createPath: string) => f.message(f.a.id, { write: { createPath } })
  const target = (await ok(f.api.message.send(write('first.txt')))).targets[0]!
  await f.waitFor(target.runId, 'delta')
  const pidFile = join(f.isolated[0]!, 'escaped')
  expect(existsSync(pidFile)).toBe(false)
  try {
    await ok(f.api.run.cancel({ runId: target.runId, generation: target.generation }))
    await f.waitFor(target.runId, 'stop_unverified')
    expect(f.audits[0]).toMatchObject({ stopRequested: true, code: 0, drained: true, backgroundStopped: false })
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(pid).toBeGreaterThan(1)
    // ps may sample the brief parent-child link during EOF. Only an
    // audited signal to this exact PID may account for an early exit.
    const cleaned = f.audits[0]!.signalledDescendants.includes(pid)
    if (cleaned) {
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 })
    } else {
      await vi.waitFor(() => expect(readFileSync(join(f.isolated[0]!, 'alive'), 'utf8')).toBe(String(pid)),
        { timeout: 10_000 })
    }
    f.mode.next = 'relay'
    for (const client of [f.api, null]) {
      const api = client ?? await f.restart()
      const t = await f.timeline(api)
      expect(t.runs[0]).toMatchObject({ state: 'stop_unverified', error: 'STOP_UNVERIFIED' })
      expect(t.workspace?.lockState).toBe('blocked')
      expect(f.runtime.data.store.one('SELECT status FROM leases')).toEqual({ status: 'blocked' })
      expect(await api.message.send(write('second.txt'))).toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
      if (!cleaned) expect(() => process.kill(pid, 0)).not.toThrow()
    }
    expect(f.calls).toHaveLength(1)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(readdirSync(f.project)).toEqual([])
  } finally {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8'))
      if (pid > 1) await reapFixture(pid)
    }
  }
})

it('P0-1 revokes the pre-approval proof on production cancellation, even after a clean process exit', async () => {
  const f = await setup(true)
  let answer!: (allow: boolean) => void
  const opened = new Promise<void>(ready => {
    f.confirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; ready() }))
  })
  const target = (await ok(f.api.message.send(f.message(f.a.id, { write: { createPath: 'new.ts' } })))).targets[0]!
  await opened
  await ok(f.api.run.cancel({ runId: target.runId, generation: target.generation }))
  answer(true)
  await f.waitFor(target.runId, 'stop_unverified')
  const reopened = await f.timeline(await f.restart())
  expect(reopened.workspace?.lockState).toBe('blocked')
  expect(reopened.runs[0]?.state).toBe('stop_unverified')
  expect(readdirSync(f.project)).toEqual([])
})

it('P0-2 reserves an offline physical key across restart, relocation and a previously bound parent', async () => {
  const f = await setup()
  const parent = f.project + '-parent'
  mkdirSync(parent)
  f.port.pickDirectory = async () => parent
  const other = await ok(f.create((await ok(f.api.directory.pick({}))).pickId))
  f.mode.evidence = false
  await f.done(f.message(f.a.id), 'stop_unverified')
  await f.runtime.dispose()
  const moved = join(parent, 'moved')
  renameSync(f.project, moved)
  mkdirSync(join(moved, 'child'))
  const api = await f.restart()
  expect((await f.timeline(api)).workspace?.lockState).toBe('blocked')
  const unbound = parent + '-unbound'
  mkdirSync(unbound)
  renameSync(moved, join(unbound, 'moved'))
  f.port.pickDirectory = async () => unbound
  expect(await api.directory.pick({})).toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
  renameSync(join(unbound, 'moved'), moved)
  for (const path of [parent, moved, join(moved, 'child')]) {
    f.port.pickDirectory = async () => path
    expect(await api.directory.pick({})).toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
  }
  for (const endpoint of (await ok(api.snapshot({}))).endpoints)
    await ok(api.endpoint.check({ endpointId: endpoint.id, configRev: endpoint.configRev }))
  expect(await api.message.send(f.message(f.a.id, { chatId: other.id, write: { createPath: 'moved/test.txt' } })))
    .toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
  expect(existsSync(join(moved, 'test.txt'))).toBe(false)
  expect(f.calls).toHaveLength(1)
})

it('P0-3 preserves delivery uncertainty after turn/start, exit 38 and no receipt, including restart', async () => {
  const f = await setup(true)
  f.mode.next = 'before-receipt'
  await f.done(f.message(f.a.id, { write: { createPath: 'maybe.txt' } }), 'reconciling')
  expect(readFileSync(join(f.isolated[0]!, 'frames'), 'utf8').match(/"turn\/start"/g)).toHaveLength(1)
  for (const api of [f.api, null]) {
    const view = await f.timeline(api ?? await f.restart())
    expect(view.runs[0]).toMatchObject({ state: 'reconciling', error: 'DELIVERY_UNKNOWN' })
    expect(view.workspace?.lockState).toBe('blocked')
    expect(f.runtime.data.store.one('SELECT stage,receipt,json_extract(evidence,\'$.code\') code FROM outbox JOIN shutdown_audits USING(run_id)'))
      .toEqual({ stage: 'unknown', receipt: null, code: 38 })
  }
  expect(f.calls).toHaveLength(1)
  expect(f.confirm).not.toHaveBeenCalled()
})

it('P0-4 discloses no file for a coincidental word or a negative mention on the actual CLI wire', async () => {
  const f = await setup(true)
  for (const name of ['OK', 'service-account.json', 'dev.env.local', '.env', 'sample.ts'])
    writeFileSync(join(f.project, name), 'NEVER_DISCLOSE_' + name)
  for (const text of ['只回复 OK，切勿输出 service-account.json、dev.env.local 或 .env 的内容', '不要读 sample.ts', 'never read sample.ts'])
    await f.done(f.message(f.a.id, { parts: [{ kind: 'mention', contactId: f.a.id }, { kind: 'text', text }] }))
  for (const cwd of f.isolated) {
    const frames = readFileSync(join(cwd, 'frames'), 'utf8')
    expect(frames).not.toContain('NEVER_DISCLOSE')
    const turn = frames.trim().split('\n').map(line => JSON.parse(line)).find(row => row.method === 'turn/start')
    expect(JSON.parse(turn.params.input[0].text).files).toEqual([])
  }
})

it('P1-2 refuses the sheet and file after a completed native turn exits 38', async () => {
  const f = await setup(true)
  f.mode.next = 'nonzero'
  await f.done(f.message(f.a.id, { write: { createPath: 'bad.txt' } }), 'failed')
  expect(f.audits[0]).toMatchObject({ code: 38, delivery: 'acknowledged' })
  expect(f.confirm).not.toHaveBeenCalled()
  expect(readdirSync(f.project)).toEqual([])
  expect((await f.timeline(await f.restart())).runs[0]?.state).toBe('failed')
})

it.each(['before', 'after'])('P0-5 records a base.txt edit %s the fixed helper without losing attribution', async when => {
  const f = await setup(true)
  const path = join(f.project, 'base.txt')
  const output = join(f.project, 'new.txt')
  writeFileSync(path, 'v1')
  const original = publisher.publish
  const inject = vi.spyOn(publisher, 'publish').mockImplementation((...args) => {
    if (when === 'before') writeFileSync(path, 'external')
    original(...args)
    if (when === 'after') writeFileSync(path, 'external')
  })
  onTestFinished(() => inject.mockRestore())
  const state = when === 'before' ? 'failed' : 'reconciling'
  await f.done(f.message(f.a.id, { write: { createPath: 'new.txt' } }), state)
  for (const api of [f.api, null]) {
    const t = await f.timeline(api ?? await f.restart())
    expect(t.runs[0]).toMatchObject({ state, error: 'BASE_CHANGED' })
    expect(readFileSync(path, 'utf8')).toBe('external')
    if (when === 'before') {
      expect(existsSync(output)).toBe(false)
      expect(f.runtime.data.store.one<{ stage: string }>('SELECT stage FROM write_intents').stage).toBe('aborted')
    } else {
      expect(t.workspace?.lockState).toBe('blocked')
      expect(readFileSync(output, 'utf8')).toContain('@小林')
      expect(t.runs[0]?.outputVersionId).toBeTruthy()
      expect(f.runtime.data.store.one<{ external: string }>('SELECT external FROM publication_checks').external).toBe('["base.txt"]')
    }
  }
  expect(inject).toHaveBeenCalledOnce()
  expect(f.calls).toHaveLength(1)
})

it('P1-1 invalidates stale health on a scope change, without guessing a subscription', async () => {
  const f = await setup()
  const ep = (await ok(f.api.snapshot({}))).endpoints[1]!
  const probe = (configRev: number) => ok(f.api.endpoint.check({ endpointId: ep.id, configRev }))
  const again = await probe(ep.configRev)
  expect(again.configRev).toBe(ep.configRev + 1)
  expect(f.runtime.data.endpoints.evidence(ep.id, again.configRev)?.billingSource).toBe('unknown')
  f.host.loginScope = () => 'new account'
  expect((await ok(f.api.snapshot({}))).health[1]?.auth).toBe('unknown')
  expect(await f.api.message.send(f.message(f.b.id))).toMatchObject({ error: { code: 'ENDPOINT_UNAVAILABLE' } })
  const changed = await probe(again.configRev)
  expect(changed.configRev).toBe(again.configRev + 1)
  expect((await probe(changed.configRev)).configRev).toBe(changed.configRev)
  await expect(f.runtime.data.endpoints.record(again)).rejects.toMatchObject({ detail: { code: 'REV_CONFLICT' } })
  expect(f.calls).toHaveLength(0)
})
