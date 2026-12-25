import { EventEmitter, once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { ContextPack, Engine, ModelEndpoint, RunState, Session } from '@shared/contracts'
import { EndpointHealthProbe, StructuredDriverRegistry, type DriverEvent, type Permit } from '@main/drivers'
import { ManagedRunSupervisor, type Supervision, type Timeouts } from '@main/runner'

export function scratch() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'yxin-b-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export const key = { runId: randomUUID(), generation: 3 }

export function endpoint(provider: Engine, cliPath: string | null): ModelEndpoint {
  return { id: randomUUID(), provider, cliPath, model: 'default', apiBase: null, credentialRef: null,
    configRev: 1, rev: 1 }
}

export const replayHash = createHash('sha256').update(JSON.stringify({
  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'history' },
}) + '\n').digest('hex')

export function fixture(provider: Engine = 'codex', mode = 'normal', version = '1.6.1',
                        limits: Timeouts = {}, port: Partial<Supervision> = {}, runKey = key) {
  const cwd = scratch()
  const cliPath = join(cwd, provider === 'codex' ? 'codex' : 'agy')
  writeFileSync(cliPath, '#!' + process.execPath + '\n' +
    readFileSync(new URL('./agent.cjs', import.meta.url), 'utf8'), { mode: 0o700 })
  writeFileSync(join(cwd, 'mode'), mode)
  const ep = endpoint(provider, cliPath)
  const health = new EndpointHealthProbe(() => ({ auth: 'verified', protocol: 'ok' }),
    async (_, args) => args[0] === '--version' ? version : 'app-server acp --stdio')
  // Explicit endpoint.check equivalent, with no real subprocess.
  void health.probe(ep)
  const events: DriverEvent[] = []
  const states: RunState[] = []
  const lifecycle: string[] = []
  // Listen to the actual transition, including one delivered synchronously
  // while driver.send() or a previous observer was still resolving.
  const updates = new EventEmitter()
  const waitForState = async (state: RunState) => {
    if (!states.includes(state)) await once(updates, state)
  }
  const waitForEvent = async (kind: DriverEvent['kind']) => {
    if (!events.some(e => e.kind === kind)) await once(updates, kind)
  }
  const supervisor = new ManagedRunSupervisor(runKey, {
    commit: (_, state) => { states.push(state); lifecycle.push(state); updates.emit(state) },
    seal: () => { lifecycle.push('seal') }, reconcile: () => 'clean', backgroundStopped: async () => true, ...port,
  }, { interruptMs: 3000, termMs: 150, killMs: 2000, runMs: 20_000, ...limits })
  const config: Permit = { isolated: true, cwd, home: cwd, billing: 'membership',
    grant: ['stream', 'cancel', 'read', 'write', 'resume'],
    agyData: { appDataDir: join(cwd, 'data'), geminiDir: join(cwd, 'gemini') },
    resume: { engine: provider, nativeId: provider === 'codex' ? 'codex-native' : 'agy-native',
      replaySha256: replayHash } }
  const driver = new StructuredDriverRegistry().create({
    endpoint: ep, health, supervisor, authorize: () => config, emit: event => { events.push(event); updates.emit(event.kind) },
    maxFrameBytes: 2048,
  })
  onTestFinished(async () => { await driver.close() })
  const session: Session = { generation: runKey.generation, id: randomUUID(), localUser: randomUUID(), chatId: randomUUID(),
    contactId: randomUUID(), joinedSeq: 1, endpointId: ep.id, configRev: 1, nativeId: null,
    lastCoveredSeq: 0, coverage: 'none', rev: 1 }
  const pin = { docId: randomUUID(), version: 1, sha256: '0'.repeat(64) }
  const pack: ContextPack = { ...runKey, v: 1, chatId: session.chatId, contactId: session.contactId,
    endpointId: ep.id, configRev: 1, cutSeq: 2, inputId: randomUUID(), history: [], quote: null,
    code: null, memory: 'private for this contact', profile: { instructions: 'review' },
    persona: { contactId: session.contactId, rev: 1, memory: pin, profile: pin },
    input: [{ kind: 'text', text: '你好\n$(echo injected) \u0000' }],
    policy: { mode: 'read', createPath: null, quoteTrust: 'untrusted', tools: 'deny' } }
  const frames = () => existsSync(join(cwd, 'frames')) ?
    readFileSync(join(cwd, 'frames'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  return { waitForState, waitForEvent, cwd, cliPath, config, session, pack, events, states, lifecycle, driver, supervisor, frames }
}
