import { EventEmitter, once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { it, expect, vi, onTestFinished } from 'vitest'
import { ENGINE_COMMAND, type Engine, type PackV2, type Session } from '@shared/contracts'
import { DriverError, EndpointHealthProbe, StructuredDriverRegistry, driverPrompt,
  type DriverEvent, type Permit } from '@main/drivers'
import { ManagedRunSupervisor } from '@main/runner'
import { sha256 } from '@main/workspace'
import { endpoint, scratch } from '../drivers-safety/fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const text = Buffer.from('const n = 42\r\n')
const help = '--input-format --output-format stream-json --resume acp app-server --stdio'

async function agent(mode = 'normal', engine: Engine = 'claude-code') {
  const cwd = scratch(), copyDirectory = scratch()
  const file = join(cwd, ENGINE_COMMAND[engine])
  writeFileSync(file, '#!' + process.execPath + '\n' + readFileSync(new URL('./agent.cjs', import.meta.url)), { mode: 0o700 })
  writeFileSync(join(cwd, 'mode'), mode)
  const ep = { ...endpoint(engine, file), model: 'vision' }
  const permit: Permit = { isolated: true, billing: 'membership', home: cwd, cwd,
    grant: ['stream', 'cancel', 'read', 'image', 'resume'], image: { model: 'vision', tokensPerImage: 2048, copyDirectory } }
  const health = new EndpointHealthProbe(() => ({ auth: 'verified', protocol: 'ok', capabilities: [...permit.grant] }),
    async (_, args) => args[0] === '--version' ? '2.1.90' : help)
  await health.probe(ep)
  const key = { runId: randomUUID(), generation: 1 }
  const events: DriverEvent[] = []
  const emitter = new EventEmitter()
  const supervisor = new ManagedRunSupervisor(key, { commit: (_, state) => emitter.emit(state), seal() {},
    reconcile: () => 'clean', ...(mode === 'hang' ? {} : { backgroundStopped: () => true }) },
  { interruptMs: 250, termMs: 150, killMs: 1500, runMs: 10000 })
  const driver = new StructuredDriverRegistry().create({ endpoint: ep, supervisor, health,
    maxFrameBytes: 4096, authorize: () => permit, readAttachment: (_, i) => i === 0 ? text : png,
    emit: e => { events.push(e); emitter.emit(e.kind) } })
  const session: Session = { id: randomUUID(), localUser: randomUUID(), chatId: randomUUID(), contactId: randomUUID(),
    endpointId: ep.id, configRev: 1, joinedSeq: 1, nativeId: null, coverage: 'none', generation: 1, lastCoveredSeq: 0, rev: 1 }
  const pin = { docId: randomUUID(), version: 1, sha256: sha256('project') }
  const pack: PackV2 = { ...key, v: 1, chatId: session.chatId, contactId: session.contactId, configRev: 1, endpointId: ep.id,
    persona: { contactId: session.contactId, profile: pin, memory: pin, rev: 1 }, profile: { instructions: 'test' },
    inputId: randomUUID(), quote: null, history: [], input: [{ kind: 'text', text: 'hello' }], memory: '', code: null,
    policy: { mode: 'read', createPath: null, quoteTrust: 'untrusted', tools: 'deny' }, cutSeq: 2,
    p2: { announcement: { chatId: session.chatId, rev: 1, text: 'project', pin }, attachments: [] } }
  const attach = () => {
    pack.p2.attachments = [text, png].map((data, index) => ({ index, name: index ? 'x.png' : 'y.ts',
      bytes: data.length, sha256: sha256(data), id: randomUUID(), attachmentId: randomUUID(),
      mime: index ? 'image/png' : 'text/plain' }))
  }
  const frames = () => existsSync(join(cwd, 'frames')) ? readFileSync(join(cwd, 'frames'), 'utf8').trim()
    .split('\n').map(line => JSON.parse(line)) : []
  const wait = async (name: string) => {
    if (!events.some(e => e.kind === name) && supervisor.state !== name) await once(emitter, name)
  }
  onTestFinished(async () => { await supervisor.dispose() })
  return { driver, ep, cwd, permit, pack, session, supervisor, wait, events, frames, attach, key, copyDirectory }
}

// Reduced from stablyai/orca@391e4c9, claude-lifecycle-capture-{auth-failed,cancel-async}.
// Rebind session IDs, use our requested dontAsk isolation and omit provider metadata.
// In particular the real failed result has subtype "success" with is_error=true.
const init = { type: 'system', subtype: 'init', tools: [], mcp_servers: [], permissionMode: 'dontAsk', apiKeySource: 'none' }
const lifecycle = (command_uuid: string, state: string) => ({ type: 'command_lifecycle', command_uuid, state })
const command = randomUUID()
const prelude = [{ type: 'system', subtype: 'session_state_changed', state: 'running' },
  lifecycle(command, 'queued'), lifecycle(command, 'started'), init,
  { type: 'system', subtype: 'status', status: 'requesting' },
  { type: 'user', uuid: command, message: { role: 'user', content: [{ type: 'text', text: 'test' }] } }]
const notice = 'Not logged in · Please run /login'
const assistant = { type: 'assistant', error: 'authentication_failed',
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: notice }] } }
const denied = { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error',
  api_error_status: null, result: notice }
async function capture(frames: object[]) {
  const a = await agent('capture')
  writeFileSync(join(a.cwd, 'capture.json'), JSON.stringify(frames))
  await a.driver.open(a.session)
  await a.driver.sendV2(a.pack)
  await a.wait('finished')
  expect(a.frames().filter(f => f.type === 'user')).toHaveLength(1)
  return a
}

it.each([
  ['pre-init lifecycle', [...prelude, assistant, denied, lifecycle(command, 'cancelled')]],
  ['assistant then result', [init, assistant, denied]],
  ['single result', [init, denied]],
  ['revoked', [init, { ...assistant, api_error: 'token_revoked', api_error_status: 403 }]],
] as const)('classifies recorded Claude login failure once without leaking diagnostics (%s)', async (_, frames) => {
  const a = await capture([...frames])
  expect(a.events.map(e => e.kind)).toEqual(['session', 'finished'])
  expect(a.events.at(-1)).toMatchObject({ status: 'AUTH_REQUIRED', outcome: 'failed' })
  expect(a.supervisor.exitAudit.delivery).toBe('rejected')
  expect(JSON.stringify(a.events)).not.toContain(notice)
})

it('ignores a cancelled queued sibling without acknowledging or cancelling the running Claude turn', async () => {
  const sibling = randomUUID()
  const a = await capture([
    { type: 'system', subtype: 'hook_started' }, { type: 'system', subtype: 'hook_response' }, ...prelude,
    lifecycle(sibling, 'queued'), lifecycle(sibling, 'cancelled'),
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'one\ntwo' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'one\ntwo' },
    lifecycle(command, 'completed'), { type: 'system', subtype: 'session_state_changed', state: 'idle' },
  ])
  await a.wait('succeeded')
  expect(a.events.map(e => e.kind)).toEqual(['session', 'accepted', 'delta', 'finished'])
  expect(a.events[2]).toMatchObject({ text: 'one\ntwo' })
  expect(a.events.at(-1)).toMatchObject({ outcome: 'succeeded' })
})

it.each([
  ['wrong session', [{ ...lifecycle(command, 'started'), session_id: randomUUID() }], 'PROTOCOL_ERROR'],
  ['missing init', [lifecycle(command, 'started'), assistant], 'PROTOCOL_ERROR'],
  ['unsafe init', [...prelude.slice(0, 3), { ...init, permissionMode: 'default' }], 'ISOLATION_REQUIRED'],
  ['provider failure', [init, { ...assistant, api_error_status: 503 }], 'RUN_FAILED'],
] as const)('retains Claude failure boundaries (%s)', async (_, frames, status) => {
  const a = await capture([...frames])
  expect(a.events.at(-1)).toMatchObject({ status, outcome: 'failed' })
  expect(a.events.some(e => e.kind === 'accepted')).toBe(false)
})

it('handshakes without a prompt, pins --resume, handles split UTF8/glued frames and emits one sanitized step', async () => {
  const a = await agent()
  const nativeId = randomUUID()
  a.permit.resume = { engine: 'claude-code', nativeId }
  await a.driver.resume!({ ...a.session, nativeId, coverage: 'full' })
  expect(a.frames()).toHaveLength(1)
  expect(a.frames()[0].request.subtype).toBe('initialize')
  const launch = JSON.parse(readFileSync(join(a.cwd, 'launch'), 'utf8'))
  expect(launch.args.slice(0, 6)).toEqual(['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'])
  expect(launch.args).toContain('dontAsk')
  expect(launch.args.slice(-2)).toEqual(['--resume', nativeId])
  expect(launch.env).not.toContain('ANTHROPIC_API_KEY')
  await a.driver.sendV2(a.pack)
  await a.wait('succeeded')
  expect(a.events.map(e => e.kind)).toEqual(['session', 'accepted', 'delta', 'delta', 'tool', 'tool', 'finished'])
  expect(a.events.filter(e => e.kind === 'delta').map(e => e.text).join('')).toBe('你好')
  const steps = a.events.filter(e => e.kind === 'tool')
  expect(steps).toMatchObject([{ action: 'inspect', state: 'running' }, { action: 'inspect', state: 'done' }])
  expect(JSON.stringify(a.events)).not.toContain('private')
  expect(a.supervisor.exitAudit).toMatchObject({ delivery: 'acknowledged', code: 0, drained: true })
})
it.each([['free','BILLING_DENIED'], ['api','BILLING_DENIED'], ['unsigned','AUTH_REQUIRED']])(
  'refuses %s before any user input', async (mode, status) => {
    const a = await agent(mode)
    await expect(a.driver.open(a.session)).rejects.toMatchObject({ status })
    expect(a.frames().map(f => f.type)).toEqual(['control_request'])
  })
it.each([['401','AUTH_REQUIRED'], ['429','RATE_LIMITED'], ['oversize','FRAME_LIMIT'],
  ['denied','ISOLATION_REQUIRED'], ['permission','ISOLATION_REQUIRED']])(
  'rejects %s without leaking diagnostics, granting tools or retrying', async (mode, status) => {
    const a = await agent(mode)
    await a.driver.open(a.session)
    await a.driver.sendV2(a.pack)
    await a.wait('finished')
    expect(a.events.at(-1)).toMatchObject({ outcome: 'failed', status })
    expect(JSON.stringify(a.events)).not.toContain('private')
    expect(a.frames().filter(f => f.type === 'user')).toHaveLength(1)
    if (mode === 'permission') expect(a.frames().at(-1).response.response.behavior).toBe('deny')
  })
it.each(['cancel', 'hang'])('interrupts once and seals before shutdown (%s)', async mode => {
  const a = await agent(mode)
  await a.driver.open(a.session)
  await a.driver.sendV2(a.pack)
  await a.wait('delta')
  await a.driver.cancel(a.key.runId, 1)
  expect(a.frames().filter(f => f.request?.subtype === 'interrupt')).toHaveLength(1)
  expect(a.supervisor.state).toBe(mode === 'cancel' ? 'cancelled' : 'stop_unverified')
  if (mode === 'hang') expect(a.supervisor.exitAudit.signals).toEqual(['SIGTERM', 'SIGKILL'])
})
it.each(['codex', 'antigravity', 'claude-code'] as const)('sends full selected text and image to %s only', async engine => {
  const a = await agent('normal', engine)
  a.attach()
  await a.driver.open(a.session)
  await a.driver.sendV2(a.pack)
  await a.wait('succeeded')
  const request = a.frames().find(f => f.type === 'user' || ['turn/start', 'session/prompt'].includes(f.method))
  const [prompt, image] = request.message?.content ?? request.params.input ?? request.params.prompt
  expect(JSON.parse(prompt.text)).toMatchObject({ announcement: 'project', attachments: [
    { index: 0, text: text.toString(), trust: 'untrusted' }, { index: 1, mime: 'image/png' }] })
  expect(prompt.text).not.toContain(a.pack.p2.attachments[0]!.id)
  expect(prompt.text).not.toContain(a.cwd)
  if (engine === 'codex') {
    expect(image.type).toBe('localImage')
    expect(image.path.startsWith(a.copyDirectory + sep)).toBe(true)
    expect(readFileSync(image.path)).toEqual(png)
  } else expect(image.source?.data ?? image.data).toBe(png.toString('base64'))
})
it('refuses an unsupported image before sending any part of the message', async () => {
  const a = await agent('no-image', 'antigravity')
  a.attach()
  await a.driver.open(a.session)
  await expect(a.driver.sendV2(a.pack)).rejects.toMatchObject({ status: 'ATTACHMENT_UNSUPPORTED' })
  expect(a.frames().some(f => f.method === 'session/prompt')).toBe(false)
  expect(a.supervisor.exitAudit.delivery).toBe('none')
})
it('rejects credential text, spoofed digests, invalid PNG and missing authorization', async () => {
  const a = await agent()
  a.attach()
  expect(() => driverPrompt(a.pack)).toThrow()
  expect(() => driverPrompt(a.pack, () => Buffer.from('bad'))).toThrow()
  const secret = Buffer.from('api_key=private')
  Object.assign(a.pack.p2.attachments[0]!, { sha256: sha256(secret), bytes: secret.length })
  expect(() => driverPrompt(a.pack, (_, i) => i ? png : secret)).toThrow()
  a.attach()
  const bad = Buffer.alloc(png.length)
  a.pack.p2.attachments[1]!.sha256 = sha256(bad)
  expect(() => driverPrompt(a.pack, (_, i) => i ? bad : text)).toThrow()
})
it('distinguishes absent Claude, a 2.5s cold start and a bounded timeout retry with simulated time', async () => {
  const a = await agent()
  const probe = new EndpointHealthProbe()
  expect(await probe.probe(endpoint('claude-code', null))).toMatchObject({ cli: 'missing', probeIssue: 'NOT_INSTALLED' })
  vi.useFakeTimers()
  try {
    const check = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 10000))
      throw new DriverError('TIMEOUT')
    })
    const health = new EndpointHealthProbe(undefined, check)
    const result = Promise.all([health.probe(a.ep), health.probe(a.ep)])
    await vi.advanceTimersByTimeAsync(20300)
    for (const item of await result) expect(item).toMatchObject({
      cli: 'present', auth: 'unknown', protocol: 'unknown', probeIssue: 'timeout', capabilities: [] })
    expect(check).toHaveBeenCalledTimes(2)
    const cold = new EndpointHealthProbe(undefined, async (_, args) => {
      await new Promise(resolve => setTimeout(resolve, 2500))
      return args[0] === '--version' ? '2.1.90 (Claude Code)' : help
    })
    const pending = cold.probe(a.ep)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await pending).toMatchObject({ cli: 'present', version: '2.1.90' })
  } finally { vi.useRealTimers() }
})

it('allows a slow agy startup and never starts another child for an unresolved version check', async () => {
  const a = await agent('normal', 'antigravity')
  vi.useFakeTimers()
  try {
    const cold = new EndpointHealthProbe(undefined, async (_, args) => {
      if (args[0] !== '--version') return help
      await new Promise(resolve => setTimeout(resolve, 2500))
      return 'agy 1.6.4'
    })
    const first = cold.probe(a.ep)
    await vi.advanceTimersByTimeAsync(2500)
    expect(await first).toMatchObject({ cli: 'present', version: '1.6.4' })
    const check = vi.fn(() => new Promise<string>(() => {}))
    const stuck = new EndpointHealthProbe(undefined, check).probe(a.ep)
    await vi.advanceTimersByTimeAsync(10000)
    expect(await stuck).toMatchObject({ cli: 'present', probeIssue: 'timeout', protocol: 'unknown' })
    expect(check).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})
it('checks the Claude control protocol and clean exit without a user turn', async () => {
  const a = await agent()
  const { executable } = await import('@main/drivers/process')
  await a.driver.inspect(executable(a.ep.cliPath!, 'claude-code'), a.permit, '2.1.90')
  expect(a.frames().map(f => f.type)).toEqual(['control_request'])
  expect(a.supervisor.exitAudit).toMatchObject({ code: 0, delivery: 'none', drained: true, backgroundStopped: true })
})
