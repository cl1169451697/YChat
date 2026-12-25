import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { BackgroundTracker, marker } from '@main/runner/background'
import { existsSync, readFileSync, watch } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { disabledDriver, StructuredDriverRegistry } from '@main/drivers'
import { ManagedRunSupervisor } from '@main/runner'
import { executable } from '@main/drivers/process'
import { fixture, key, scratch } from './fixtures'

it('uses HOME-relative agy 1.6.4 flags and never prompts after ACP -32000', async () => {
  const run = fixture('antigravity', 'auth-required', '1.6.4')
  await expect(run.driver.open(run.session)).rejects.toMatchObject({ status: 'AUTH_REQUIRED' })
  expect(run.frames().map(f => f.method)).toEqual(['initialize', 'session/new'])
})

describe.each(['codex', 'antigravity'] as const)('%s stdio', engine => {
  it('uses a fresh session, streams distinct deltas, denies tools and drains before settlement', async () => {
    const run = fixture(engine)
    await run.driver.open(run.session)
    await run.driver.send(run.pack)
    await run.waitForState('succeeded')
    expect(run.supervisor.state).toBe('succeeded')
    expect(run.states).toEqual(['starting', 'running', 'succeeded'])
    expect(run.events.map(event => event.kind)).toEqual([
      'session', 'accepted', 'delta', 'delta', 'delta', 'tool', 'diff', 'finished',
    ])
    expect(run.events.filter(e => e.kind === 'delta').map(e => e.text).join('')).toBe('你你好')
    expect(run.events.at(-1)).toMatchObject({ ...key, outcome: 'succeeded' })
    expect(JSON.stringify(run.events)).not.toContain('private')
    const frames = run.frames()
    expect(frames.map(frame => frame.method)).toEqual(engine === 'codex'
      ? ['initialize', 'initialized', 'account/read', 'thread/start', 'turn/start', undefined]
      : ['initialize', 'session/new', 'session/prompt', undefined])
    const text = JSON.stringify(frames)
    expect(text).toContain('$(echo injected)')
    for (const secret of [run.session.id, run.pack.inputId, run.session.contactId, key.runId])
      expect(text).not.toContain(secret)
    expect(run.supervisor.exitAudit).toMatchObject({ drained: true, code: 0 })
    await expect(run.driver.send(run.pack)).rejects.toMatchObject({ status: 'STALE_GENERATION' })
  })

  it('seals before interrupt and suppresses late deltas', async () => {
    const run = fixture(engine, 'cancel')
    await run.driver.open(run.session)
    await run.driver.send(run.pack)
    await run.waitForEvent('delta')
    await expect(run.driver.cancel(key.runId, 99)).rejects.toMatchObject({ status: 'STALE_GENERATION' })
    await Promise.all([run.driver.cancel(key.runId, key.generation), run.driver.cancel(key.runId, key.generation)])
    expect(run.lifecycle).toEqual(['starting', 'running', 'seal', 'stopping', 'cancelled'])
    expect(run.frames().filter(f => f.method === (engine === 'codex' ? 'turn/interrupt' : 'session/cancel'))).toHaveLength(1)
    expect(run.events.at(-1)).toMatchObject({ kind: 'finished', outcome: 'cancelled' })
    expect(run.supervisor.exitAudit.signals).toEqual([])
  })

  it.each(['401', '429'])('classifies %s without leaking provider errors or retrying', async mode => {
    const run = fixture(engine, mode)
    await run.driver.open(run.session)
    await run.driver.send(run.pack).catch(() => {})
    await run.waitForState('failed')
    expect(run.supervisor.state).toBe('failed')
    expect(run.events.at(-1)).toMatchObject({ outcome: 'failed', status: mode === '401' ? 'AUTH_REQUIRED' : 'RATE_LIMITED' })
    expect(JSON.stringify(run.events)).not.toContain('private error')
    expect(run.frames().filter(f => ['turn/start', 'session/prompt'].includes(f.method))).toHaveLength(1)
  })

  it('resumes only with matching full coverage and provider', async () => {
    const run = fixture(engine, 'resume')
    await run.driver.resume!({ ...run.session, nativeId: run.config.resume!.nativeId, coverage: 'full' })
    expect(run.frames().at(-1).method).toBe(engine === 'codex' ? 'thread/resume' : 'session/resume')
    const bad = fixture(engine)
    bad.config.resume!.engine = engine === 'codex' ? 'antigravity' : 'codex'
    await expect(bad.driver.resume!({ ...bad.session, nativeId: bad.config.resume!.nativeId, coverage: 'full' }))
      .rejects.toMatchObject({ status: 'STALE_GENERATION' })
    expect(bad.frames()).toEqual([])
  })
})

it('ACP load reconciles pinned history without sending or emitting a bubble', async () => {
  const run = fixture('antigravity')
  await run.driver.resume!({ ...run.session, nativeId: 'agy-native', coverage: 'full' })
  expect(run.frames().map(f => f.method)).toEqual(['initialize', 'session/load'])
  expect(run.events.map(e => e.kind)).toEqual(['session'])
  await run.driver.send(run.pack)
  await run.waitForState('succeeded')
  expect(run.supervisor.state).toBe('succeeded')
  expect(JSON.stringify(run.events)).not.toContain('history')
})

it('fails closed on divergent ACP history', async () => {
  const run = fixture('antigravity')
  run.config.resume!.replaySha256 = '0'.repeat(64)
  await expect(run.driver.resume!({ ...run.session, nativeId: 'agy-native', coverage: 'full' }))
    .rejects.toMatchObject({ status: 'STALE_GENERATION' })
  expect(run.events.some(e => e.kind === 'delta')).toBe(false)
})

it('rejects old agy before spawn', async () => {
  const run = fixture('antigravity', 'normal', '1.5.4')
  await expect(run.driver.open(run.session)).rejects.toMatchObject({ status: 'UNSUPPORTED_VERSION' })
  expect(run.supervisor.exitAudit.pid).toBeUndefined()
})

it.each([['api', 'BILLING_DENIED'], ['unauth', 'AUTH_REQUIRED'], ['oversize', 'FRAME_LIMIT']])(
  'rejects Codex %s before thread creation', async (mode, status) => {
    const run = fixture('codex', mode)
    await expect(run.driver.open(run.session)).rejects.toMatchObject({ status })
    expect(run.frames().some(f => f.method === 'thread/start')).toBe(false)
  })

it('enforces registry capabilities and refuses disabled and reserved providers', async () => {
  const registry = new StructuredDriverRegistry()
  expect(registry.capabilities('codex', ['stream', 'read'], ['read', 'write'])).toEqual(['read'])
  registry.disable('codex')
  expect(() => registry.capabilities('codex', [], [])).toThrow()
  expect(registry.capabilities('claude-code', ['image', 'read'], ['read'])).toEqual(['read'])
  expect(registry.capabilities('claude-code', ['read'], ['image'])).toEqual([])
  expect(registry.capabilities('claude-code', ['image'], ['image'])).toEqual(['image'])
  registry.disable('claude-code')
  expect(() => registry.capabilities('claude-code', ['image'], ['image'])).toThrow()
  for (const provider of ['gemini-cli', 'api'] as const) {
    expect(() => registry.capabilities(provider, [], [])).toThrow()
    await expect(disabledDriver(provider).probe()).rejects.toMatchObject({ status: 'DRIVER_UNAVAILABLE' })
  }
})

it('withdraws a queued run without spawning', async () => {
  const run = fixture()
  await run.driver.cancel(key.runId, key.generation)
  expect(run.states).toEqual(['cancelled'])
  expect(run.supervisor.exitAudit.pid).toBeUndefined()
})

it('audits unexpected exits', async () => {
  const run = fixture('codex', 'crash')
  await expect(run.driver.open(run.session)).rejects.toThrow()
  await run.waitForState('failed')
  expect(run.supervisor.state).toBe('failed')
  expect(run.supervisor.exitAudit).toMatchObject({ code: 38, drained: true })
})

it('times out and kills the detached group including a SIGTERM-resistant grandchild', async () => {
  const run = fixture('codex', 'hang', '1.6.1', { runMs: 3000, interruptMs: 100 })
  // Advance only the run alarm once both real processes are ready. Leave
  // the interrupt, TERM, KILL, actual pipe drain and ps checks on real time.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let pid: number
  try {
    await run.driver.open(run.session)
    await run.driver.send(run.pack)
    await run.waitForEvent('delta')
    pid = Number(readFileSync(join(run.cwd, 'pid'), 'utf8'))
    expect(() => process.kill(pid, 0)).not.toThrow()
    vi.advanceTimersByTime(3000)
  } finally { vi.useRealTimers() }
  await run.waitForState('cancelled')
  expect(run.supervisor.state).toBe('cancelled')
  expect(run.supervisor.exitAudit).toMatchObject({
    timedOut: true, signals: ['SIGTERM', 'SIGKILL'], signal: 'SIGKILL', drained: true,
  })
  expect(() => process.kill(pid, 0)).toThrow()
})

it('keeps missing descendant or workspace evidence blocked until a later reconciliation', async () => {
  let checked = false
  const run = fixture('codex', 'cancel', '1.6.1', { recheckMs: 30_000 }, {
    reconcile: () => checked ? 'clean' : 'unknown',
  })
  await run.driver.open(run.session)
  await run.driver.send(run.pack)
  await run.driver.cancel(key.runId, key.generation)
  expect(run.supervisor.state).toBe('stop_unverified')
  expect(run.supervisor.allowsEffects).toBe(false)
  await run.supervisor.recheck()
  expect(run.supervisor.state).toBe('stop_unverified')
  checked = true
  expect(await run.supervisor.recheck()).toBe('cancelled')
  expect(run.states.slice(-3)).toEqual(['stop_unverified', 'reconciling', 'cancelled'])
})

it('never reports cancelled after an already published write', async () => {
  const run = fixture('codex', 'cancel', '1.6.1', {}, { reconcile: () => 'applied' })
  await run.driver.open(run.session)
  await run.driver.send(run.pack)
  await run.driver.cancel(key.runId, key.generation)
  expect(run.states.slice(-2)).toEqual(['reconciling', 'succeeded'])
})

it('rejects cross-project evidence before a prompt and does not silently upgrade to write', async () => {
  const run = fixture()
  run.config.grant = ['read', 'stream', 'cancel']
  await run.driver.open(run.session)
  expect(run.driver.capabilities).not.toContain('write')
  run.pack.code = { workspaceId: 'unrelated', id: 'different', bindingRev: 1, files: [] }
  await expect(run.driver.send(run.pack)).rejects.toMatchObject({ status: 'ISOLATION_REQUIRED' })
  expect(run.frames().some(frame => frame.method === 'turn/start')).toBe(false)
})

it('rejects an ACP data directory outside the private runtime', async () => {
  const run = fixture('antigravity')
  run.config.agyData!.appDataDir = '/tmp'
  await expect(run.driver.open(run.session)).rejects.toMatchObject({ status: 'ISOLATION_REQUIRED' })
  expect(run.supervisor.exitAudit.pid).toBeUndefined()
})

it('terminates a hung initialization and settles open even before any receipt', async () => {
  const run = fixture('codex', 'hang-init', '1.6.1', { runMs: 700, interruptMs: 50 })
  const watcher = watch(run.cwd)
  const ready = new Promise<void>(resolve => watcher.on('change', () => {
    if (existsSync(join(run.cwd, 'init-ready'))) resolve()
  }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let opening: Promise<void>
  try {
    opening = run.driver.open(run.session)
    await Promise.race([ready, opening])
    vi.advanceTimersByTime(700)
  } finally {
    watcher.close()
    vi.useRealTimers()
  }
  await expect(opening).rejects.toMatchObject({ status: 'TIMEOUT' })
  await run.driver.close()
  expect(run.supervisor.state).toBe('cancelled')
  expect(run.supervisor.exitAudit.delivery).toBe('none')
  expect(run.supervisor.exitAudit.signals).toContain('SIGKILL')
})

it('blocks when process group disappearance cannot be established, then checks without resending', async () => {
  const run = fixture('codex', 'cancel', '1.6.1', { killMs: 50, termMs: 50, recheckMs: 30_000 })
  await run.driver.open(run.session)
  await run.driver.send(run.pack)
  const group = -run.supervisor.exitAudit.pid!
  const realKill = process.kill.bind(process)
  const check = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === group && signal === 0) return true
    if (pid === group && run.supervisor.exitAudit.drained) throw Error("unknown group")
    return realKill(pid, signal)
  })
  try {
    await run.driver.cancel(key.runId, key.generation)
    expect(run.supervisor.state).toBe('stop_unverified')
    expect(run.supervisor.allowsEffects).toBe(false)
  } finally { check.mockRestore() }
  expect(await run.supervisor.recheck()).toBe('cancelled')
  expect(run.frames().filter(frame => frame.method === 'turn/start')).toHaveLength(1)
})

it('cancellation seals a pending publication and recovery never prompts a second time', async () => {
  let opened!: () => void
  const sheet = new Promise<void>(resolve => { opened = resolve })
  const publish = vi.fn(() => { opened(); return new Promise<void>(() => {}) })
  let known = false
  const run = fixture('codex', 'normal', '1.6.1', { recheckMs: 30_000 }, {
    publish, reconcile: () => known ? 'clean' : 'unknown',
  })
  await run.driver.open(run.session)
  await run.driver.send(run.pack)
  await sheet
  await run.driver.cancel(key.runId, key.generation)
  expect(run.supervisor.state).toBe('stop_unverified')
  known = true
  expect(await run.supervisor.recheck()).toBe('cancelled')
  expect(publish).toHaveBeenCalledTimes(1)
})

it('P1-1 ACP readiness leaves billing unknown and refuses an explicitly selected API backend', async () => {
  const run = fixture('antigravity')
  await run.driver.open(run.session)
  expect(run.driver.billingSource).toBe('unknown')
  const other = fixture('antigravity', 'api', '1.6.4', {}, {}, { ...key, generation: key.generation + 1 })
  await expect(other.driver.open(other.session)).rejects.toMatchObject({ status: 'BILLING_DENIED' })
  expect(other.frames().some(frame => frame.method === 'session/prompt')).toBe(false)
})

it('P0-1 detects an independent process by the inherited marker alone', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], {
    env: { YXIN_RUN_MARKER: marker(key) }, detached: true, stdio: 'ignore',
  })
  const closed = once(child, 'close')
  try {
    await once(child, 'spawn')
    const tracker = new BackgroundTracker(key)
    // A deliberately absent root eliminates group and ancestry matches.
    expect(tracker.scan(2147483000, true)).toBe(false)
    expect(new BackgroundTracker({ ...key, generation: key.generation + 1 }).scan(2147483000, true)).toBe(true)
  } finally {
    child.kill('SIGKILL')
    await closed
  }
})

it('P0-1 an unresolved driver job forbids publication after a clean CLI exit', async () => {
  const publish = vi.fn(async () => {})
  const run = fixture('codex', 'relay', '1.6.4', { recheckMs: 30_000 }, { publish })
  await run.driver.open(run.session)
  run.supervisor.backgroundJob('fixture-task', true)
  await run.driver.send(run.pack)
  await run.waitForState('stop_unverified')
  expect(run.supervisor.state).toBe('stop_unverified')
  expect(run.supervisor.exitAudit).toMatchObject({ code: 0, drained: true, pendingJobs: 1, backgroundStopped: false })
  run.supervisor.backgroundJob('fixture-task', false)
  expect(await run.supervisor.recheck()).toBe('failed')
  expect(publish).not.toHaveBeenCalled()
})

it('P1-2 an inconsistent applied report cannot turn an abnormal exit into success', async () => {
  const publish = vi.fn(async () => {})
  const run = fixture('codex', 'nonzero', '1.6.4', { recheckMs: 30_000 }, { publish, reconcile: () => 'applied' })
  await run.driver.open(run.session)
  await run.driver.send(run.pack)
  await run.waitForState('stop_unverified')
  expect(run.supervisor.state).toBe('stop_unverified')
  expect(run.supervisor.exitAudit.code).toBe(38)
  expect(publish).not.toHaveBeenCalled()
  await run.supervisor.dispose()
})

it('P0-1 only releases a production timeout if the process never started', async () => {
  const publish = vi.fn(async () => {})
  const port = { commit() {}, seal() {}, reconcile: () => 'clean' as const, publish }
  const queued = new ManagedRunSupervisor(key, port)
  expect(await queued.cancelRun(key.runId, key.generation)).toBe('cancelled')
  expect(queued.exitAudit.pid).toBeUndefined()

  const cwd = scratch()
  let blocked!: () => void
  const settled = new Promise<void>(resolve => { blocked = resolve })
  const run = new ManagedRunSupervisor(key, {
    ...port, commit: (_, state) => { if (state === 'stop_unverified') blocked() },
  }, { runMs: 100, interruptMs: 50 })
  try {
    run.start({ file: executable('/bin/cat'), args: [], cwd, home: cwd }, async () => {})
    await settled
    expect(run.exitAudit).toMatchObject({ timedOut: true, stopRequested: true, backgroundStopped: false })
    expect(await run.recheck()).toBe('stop_unverified')
    expect(publish).not.toHaveBeenCalled()
  } finally { await run.dispose() }
})
