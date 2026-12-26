// Run after npm run build. Start two independent Electron processes against
// one disposable profile. Never load a dev server, preview or mock client.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createServer } from 'vite'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'yxin-production-')))
const data = join(dir, 'data')
// Produce one real, persisted card BETWEEN launches. Only this Node fixture
// uses an offline protocol process. Both windows run unmodified production
// bundles and never probe a real installed provider.
async function prepareHistory() {
  const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom', optimizeDeps: { noDiscovery: true }, resolve: { alias: { '@shared': resolve('src/shared') } } })
  let runtime
  try {
    const { AppRuntime } = await server.ssrLoadModule('/src/main/app-runtime.ts')
    const { EndpointHealthProbe, StructuredDriverRegistry } = await server.ssrLoadModule('/src/main/drivers/index.ts')
    const registry = new StructuredDriverRegistry()
    const home = mkdtempSync(join(dir, 'offline-')), exe = join(home, 'codex')
    writeFileSync(exe, '#!' + process.execPath + '\n' + readFileSync('tests/main/drivers-safety/agent.cjs'), { mode: 0o700 })
    writeFileSync(join(home, 'mode'), 'relay')
    const grant = ['read', 'write', 'stream', 'cancel']
    runtime = new AppRuntime(data, { host: {
      resolve: engine => engine === 'codex' ? exe : null,
      health: new EndpointHealthProbe(() => ({ auth: 'verified', protocol: 'ok', capabilities: grant }),
        async (_, args) => args[0] === '--version' ? '1.6.4' : 'app-server --stdio'),
      create: opts => registry.create(opts), async dispose() {},
      isolate: () => ({ permit: { grant, isolated: true, billing: 'membership', cwd: home, home }, dispose() {} }),
    } })
    const { api } = runtime.window({ gesture: () => true, disclose: async () => true,
      approval: () => ({ review: async ({ files }) => files.length === 1 && files[0].op === 'create' &&
        files[0].path === 'window.md', confirm: async () => false }) })
    const { data: snap } = await api.snapshot({})
    const endpoint = snap.endpoints.find(e => e.provider === 'codex')
    const chat = snap.chats.find(c => c.chat.kind === 'project').chat
    assert.ok((await api.endpoint.check({ endpointId: endpoint.id, configRev: endpoint.configRev })).ok)
    const sent = await api.message.send({ chatId: chat.id, expectedRev: chat.rev, clientMsgId: randomUUID(),
      parts: [{ kind: 'mention', contactId: snap.contacts[0].id }, { kind: 'text', text: '新建样例' }],
      write: { createPath: 'window.md' } })
    assert.ok(sent.ok)
    const waitForRun = async (runId, expected) => {
      for (let i = 0; i < 600; i++) {
        const { state } = runtime.data.store.one('SELECT state FROM runs WHERE id=?', runId)
        if (state === expected) return
        assert.ok(['queued', 'starting', 'running', 'stopping'].includes(state), 'offline run ' + state)
        await wait(50)
      }
      throw Error('Offline history timed out')
    }
    await waitForRun(sent.data.targets[0].runId, 'succeeded')
    // A second offline run is interrupted after acknowledgement. On restart
    // the UI must obtain fresh evidence and consent before a rollback.
    writeFileSync(join(home, 'mode'), 'cancel')
    const next = await api.message.send({ chatId: chat.id, expectedRev: chat.rev, clientMsgId: randomUUID(),
      parts: [{ kind: 'mention', contactId: snap.contacts[0].id }, { kind: 'text', text: '取消样例' }] })
    assert.ok(next.ok)
    const { runId, generation } = next.data.targets[0]
    await waitForRun(runId, 'running')
    assert.ok((await api.run.cancel({ runId, generation })).ok)
    await waitForRun(runId, 'stop_unverified')
  } finally {
    await runtime?.dispose()
    await server.close()
  }
}

try {
  mkdirSync(join(dir, 'project'))
  const called = new Set()
  for (const phase of ['create', 'reopen']) {
    if (phase === 'reopen') {
      await prepareHistory()
      assert.deepEqual(readdirSync(join(dir, 'project')), ['window.md'])
    }
    const env = { ...process.env, YXIN_DATA_DIR: data }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    // Each OS process gets a distinct Chromium lock and cache. Y信 data
    // alone must survive; a stale singleton cannot absorb the second launch.
    console.log('Launching production window', phase)
    const result = spawnSync(electron, ['--user-data-dir=' + join(dir, 'profile-' + phase),
      resolve('scripts/window-smoke.cjs'), phase], { env, timeout: 120000, encoding: 'utf8' })
    if (result.stderr) process.stderr.write(result.stderr)
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.error) throw result.error
    assert.equal(result.status, 0, phase + ' exit ' + result.status + ', signal ' + result.signal)
    assert.match(result.stdout, /Clipboard restored byte-for-byte/)
    for (const channel of JSON.parse(/^Channels (.+)$/m.exec(result.stdout)[1])) called.add(channel)
    assert.match(result.stdout, /Yxin production window passed (create|reopen) PNG presets 6 clipboard write passed, console errors 0/)
    assert.match(result.stdout, /Phase 2.*PNG 200.*404.*NOT_INSTALLED/)
    assert.match(result.stdout, /Keychain verified/)
    if (phase === 'create') {
      assert.match(result.stdout, /Keychain keep rejected 5 metadata edits, SQLite\/WAL and IPC clean/)
      assert.match(result.stdout, /Loopback GET 1 POST 1 streamed/)
    }
    if (phase === 'reopen') {
      assert.match(result.stdout, /Stop review and workspace unlock passed/)
      assert.match(result.stdout, /trace, diff and rollback passed/)
    }
    assert.deepEqual(readdirSync(join(dir, 'project')), [])
    assert.doesNotMatch(result.stderr, /Uncaught|UnhandledPromiseRejection|CONSOLE.*ERROR/i)
    assert.ok(existsSync(join(data, 'yxin.sqlite')))
    const memories = readdirSync(join(data, 'contacts')).map(id =>
      readFileSync(join(data, 'contacts', id, 'memory.md'), 'utf8'))
    assert.equal(memories.filter(m => m === '独立记忆\n').length, 1)
  }
  assert.equal(called.size, 46)
  console.log('46 IPC calls observed across two production launches')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
