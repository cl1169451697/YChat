// Manual only. A normal run uses at most ONE new read-only turn per
// available engine. No login, API keys, retries, fallback provider or writes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'vite'

if (process.argv[2] !== '--live') throw Error('Manual verification only: node scripts/verify-live-dual-engine.mjs --live')
const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom', optimizeDeps: { noDiscovery: true }, resolve: { alias: { '@shared': resolve('src/shared') } } })
const scratch = realpathSync.native(mkdtempSync('/tmp/yxin-live-'))
const project = join(scratch, 'sample')
const root = join(scratch, 'data')
mkdirSync(project, { mode: 0o700 })
let runtime
const native = { gesture: () => true, pickDirectory: async () => project, pickImage: async () => null,
  reveal() { throw Error('unexpected reveal') }, approval: () => ({ confirm: async () => false }) }
const unwrap = async promise => {
  const res = await promise
  if (!res.ok) throw Error(res.error.code)
  return res.data
}
const calls = []
const events = []
const homes = new Set()
const images = new Set()
const audits = []
const receipts = new Set()
function audit(engine, outcome, proof) {
  let gone = false
  if (proof.pid) {
    try { process.kill(-proof.pid, 0) } catch (e) { gone = e.code === 'ESRCH' }
  }
  console.log('exit', engine, outcome, { code: proof.code, signal: proof.signal, drained: proof.drained, gone,
    delivery: proof.delivery, backgroundStopped: proof.backgroundStopped })
  audits.push({ engine, outcome, proof, gone })
}
try {
  const { AppRuntime } = await server.ssrLoadModule('/src/main/app-runtime.ts')
  const { LocalEngines } = await server.ssrLoadModule('/src/main/drivers/local.ts')
  class Observed extends LocalEngines {
    isolate(...args) {
      const box = super.isolate(...args)
      homes.add(box.permit.home)
      if (box.permit.image?.copyDirectory) images.add(box.permit.image.copyDirectory)
      return box
    }
    create(options) {
      const driver = super.create({ ...options, emit(event) {
        if (event.kind === 'accepted') receipts.add(event.runId)
        if (event.kind === 'finished') console.log('native', options.endpoint.provider, event.outcome, event.status ?? '')
        options.emit(event)
      } })
      const send = driver.sendV2.bind(driver)
      driver.sendV2 = async pack => {
        assert.equal(pack.policy.mode, 'read')
        calls.push({ engine: options.endpoint.provider, quote: pack.quote?.sourceMessageId ?? null })
        await send(pack)
      }
      return driver
    }
  }
  const open = () => new AppRuntime(root, {
    host: new Observed(root, audit),
    report: (_, state, proof) => {
      if (['succeeded', 'failed', 'cancelled', 'stop_unverified'].includes(state)) audit('turn', state, proof)
    },
  })
  runtime = open()
  const { api } = runtime.window(native)
  const snapshot = await unwrap(api.snapshot({}))
  const endpoints = snapshot.endpoints.filter(e => e.provider === 'codex' || e.provider === 'antigravity')
  assert.deepEqual(endpoints.map(e => e.provider), ['codex', 'antigravity'])
  const checks = await Promise.all(endpoints.map(async ep => {
    const h = await unwrap(api.endpoint.check({ endpointId: ep.id, configRev: ep.configRev }))
    const evidence = runtime.data.endpoints.evidence(ep.id, h.configRev)
    console.log('probe', ep.provider, h.version, h.cli, h.auth, h.protocol, 'billing', evidence?.billingSource)
    assert.equal(evidence?.billingSource, 'unknown')
    return h.auth === 'verified' && h.protocol === 'ok'
  }))
  const contact = (displayName, i) => unwrap(api.contacts.apply({ op: 'create', expectedRev: 0, value: {
    displayName, instructions: '只回答指定的短语，不使用任何工具。', sortKey: i + 1, groupId: null,
    avatarAssetId: null, endpointId: endpoints[i].id,
  } }))
  const a = await contact('老张', 0)
  const b = await contact('小林', 1)
  const { pickId } = await unwrap(api.directory.pick({}))
  const chat = await unwrap(api.conversation.apply({ op: 'create', expectedRev: 0,
    value: { kind: 'project', title: '只读样例', memberIds: [a.id, b.id], pickId } }))
  const { id: chatId, rev: expectedRev } = chat
  const off = await unwrap(api.subscribe(chatId, 0, item => { if (item.ok) events.push(item.data) }))
  const send = (parts, extra = {}) => unwrap(api.message.send({ chatId, clientMsgId: randomUUID(), expectedRev, parts, ...extra }))
  const timeline = async client => (await unwrap(client.snapshot({ chatId }))).timeline
  const turn = async (who, text, quote) => {
    const result = await send([{ kind: 'mention', contactId: who.id }, { kind: 'text', text }],
      quote ? { replyToMessageId: quote.id } : {})
    assert.equal(result.targets.length, 1)
    const { runId, replyId } = result.targets[0]
    const event = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(timer); reject(Error('timeout')) }, 135000)
      const timer = setInterval(() => {
        const end = events.find(e => e.runId === runId && (e.kind === 'run.finished' || ['stop_unverified', 'reconciling'].includes(e.payload.state)))
        if (end) { clearTimeout(timeout); clearInterval(timer); resolve(end) }
      }, 100)
    })
    const message = (await timeline(api)).messages.find(m => m.id === replyId)
    const chunks = events.filter(e => e.runId === runId && e.kind === 'reply.delta')
    const output = message.parts.map(p => p.text).join('')
    assert.equal(chunks.map(e => e.payload.append).join(''), output)
    console.log(who.displayName, event.payload.state, event.payload.error, 'chunks', chunks.length, 'chars', output.length,
      'quotedMention', output.includes('@小林'))
    assert.equal(event.payload.state, 'succeeded')
    assert.ok(chunks.length && output.trim(), 'missing streamed reply')
    assert.ok(receipts.has(runId), 'missing native acknowledgement')
    assert.deepEqual(runtime.data.store.one('SELECT stage,receipt FROM outbox WHERE run_id=?', runId),
      { stage: 'closed', receipt: 'acknowledged' })
    const audit = audits.find(a => a.proof.runId === runId)
    assert.equal(audit?.proof.delivery, 'acknowledged')
    return message
  }
  const first = checks[0] && await turn(a, '请逐字回复以下两个词，不加标点或其他说明：@小林 OK')
  const count = calls.length
  assert.deepEqual((await send([{ kind: 'text', text: '只记一条普通消息' }])).targets, [])
  assert.equal(calls.length, count)
  const second = checks[1] && await turn(b, first ? '只读核对引文是否有 OK，有则仅回复 OK。' : '只回复 OK。', first)
  off()
  assert.deepEqual(readdirSync(project), [])
  const before = await timeline(api)
  assert.equal(events.length, before.throughEventSeq)
  const prior = calls.length
  await runtime.dispose()
  runtime = open()
  const reopened = runtime.window(native).api
  assert.deepEqual(await timeline(reopened), before)
  const replay = []
  const close = await unwrap(reopened.subscribe(chatId, 0, item => { if (item.ok) replay.push(item.data) }))
  close()
  assert.deepEqual(replay, events)
  assert.equal(calls.length, prior)
  console.log({ messages: before.messages.length, events: events.length, unchanged: true, restartCalls: 0,
    plainCalls: 0, turns: calls.map(c => c.engine), audits: audits.length, receipts: receipts.size })
  assert.ok(first && second, 'Both authenticated replies are required')
  assert.ok(first.parts.some(p => p.text.includes('@小林')))
  assert.deepEqual(calls, [{ engine: 'codex', quote: null }, { engine: 'antigravity', quote: first.id }])
  assert.equal(audits.length, 4)
  assert.equal(receipts.size, 2)
  for (const { engine, outcome, proof, gone } of audits) {
    assert.equal(outcome, engine === 'turn' ? 'succeeded' : 'verified')
    assert.equal(proof.code, 0)
    assert.equal(proof.signal, null)
    assert.deepEqual(proof.signals, [])
    assert.equal(proof.delivery, engine === 'turn' ? 'acknowledged' : 'none')
    assert.ok(proof.drained && proof.backgroundStopped && gone && !proof.timedOut, 'shutdown not verified')
  }
  // Only compare our unique temporary directory markers. Never print process arguments.
  const running = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  assert.equal(homes.size, 4)
  assert.ok([...homes].every(home => !running.includes(home)), 'background process remains')
  assert.ok([...homes, ...images].every(home => !existsSync(home)), 'isolation directory remains')
  console.log('PASS. Both read-only turns, no residual CLI process, durable relay and replay.')
} finally {
  await runtime?.dispose()
  await server.close()
  rmSync(scratch, { force: true, recursive: true })
}
