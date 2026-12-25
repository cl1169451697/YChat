// Fixture is copied to a temporary executable named codex or agy. No network.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const mode = fs.readFileSync('mode', 'utf8')
const acp = process.argv[2] === 'acp'
assert.equal(process.env.OPENAI_API_KEY, undefined)
assert.equal(process.env.GEMINI_API_KEY, undefined)
assert.equal(process.env.NODE_OPTIONS, undefined)
assert.equal(process.argv[3], '--stdio')
if (acp) {
  assert(process.argv.includes('--disable-telemetry'))
  assert(process.argv.includes('--sandbox'))
  assert(process.argv.includes('--app-data-dir'))
  assert.equal(process.argv[process.argv.indexOf('--app-data-dir') + 1], 'data')
  assert.equal(process.argv[process.argv.indexOf('--gemini-dir') + 1], 'gemini')
} else assert.deepEqual(process.argv.slice(2), ['app-server', '--stdio', '--forced-login-method', 'chatgpt'])

const wire = frame => JSON.stringify(acp ? { jsonrpc: '2.0', ...frame } : frame) + '\n'
const send = frame => process.stdout.write(wire(frame))
const threadId = 'codex-native'
const turnId = 'turn-1'
const sessionId = 'agy-native'
const turn = { threadId, turnId }
const update = (text, eventId) => ({ method: 'session/update', params: { sessionId,
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, eventId } } })
const delta = (text, eventId) => ({ method: 'item/agentMessage/delta', params: { ...turn, delta: text, eventId } })
const complete = status => ({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status } } })
function sticky(frames) {
  const bytes = Buffer.from(frames.map(wire).join(''))
  const split = bytes.indexOf('你') + 1
  process.stdout.write(bytes.subarray(0, split))
  setTimeout(() => process.stdout.write(bytes.subarray(split)), 5)
}
let promptId
readline.createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line)
  assert.equal(frame.jsonrpc, acp ? '2.0' : undefined)
  const { method, params, id } = frame
  fs.appendFileSync('frames', line + '\n')
  const result = value => send({ id, result: value })
  if (id === 999 && !method) {
    if (acp) {
      assert.equal(frame.result.outcome.outcome, 'cancelled')
      send({ id: promptId, result: { stopReason: 'end_turn' } })
    } else {
      assert.equal(frame.result.decision, 'decline')
      send(complete('completed'))
    }
    return
  }
  switch (method) {
    case 'initialize':
      if (mode === 'crash') process.exit(38)
      if (mode === 'oversize') return process.stdout.write('x'.repeat(4000))
      if (mode === 'hang-init') {
        process.on('SIGTERM', () => {})
        setInterval(() => {}, 1000)
        fs.writeFileSync('init-ready', 'ready')
        return
      }
      if (acp) {
        assert.equal(params.protocolVersion, 1)
        assert.equal(params.clientCapabilities.terminal, false)
        result({ protocolVersion: 1, agentCapabilities: { loadSession: true,
          sessionCapabilities: mode === 'resume' ? { resume: {} } : {} } })
      } else result({ userAgent: 'fixture' })
      break
    case 'initialized': break
    case 'account/read':
      assert.equal(params.refreshToken, false)
      result({ account: mode === 'unauth' ? null : { type: mode === 'api' ? 'apiKey' : 'chatgpt' } })
      break
    case 'thread/resume':
      assert.equal(params.threadId, threadId)
      // fall through
    case 'thread/start':
      assert.equal(params.sandbox, 'read-only')
      assert.equal(params.approvalPolicy, 'never')
      result({ thread: { id: threadId } })
      break
    case 'session/new':
      assert.deepEqual(params.mcpServers, [])
      if (mode === 'auth-required') {
        send({ id, error: { code: -32000, message: 'Authentication required' } })
        return
      }
      result(mode === 'api' ? { sessionId, authMethodId: 'gemini-api-key' } : { sessionId })
      break
    case 'session/load':
      assert.equal(params.sessionId, sessionId)
      send(update('history'))
      result({})
      break
    case 'session/resume':
      assert.equal(params.sessionId, sessionId)
      result({})
      break
    case 'session/prompt':
    case 'turn/start': {
      if (mode === '401' || mode === '429') {
        send({ id, error: { code: +mode, message: 'private error text' } })
        return
      }
      if (mode === 'before-receipt') process.exit(38)
      promptId = id
      if (acp) assert.equal(params.sessionId, sessionId)
      else {
        assert.equal(params.threadId, threadId)
        result({ turn: { id: turnId } })
      }
      if (mode === 'escape-eof') {
        // Only after a genuine interrupt and EOF. The child has a fresh
        // session, no inherited stdio and no marker or login environment.
        process.stdin.once('end', () => {
          assert(fs.readFileSync('frames', 'utf8').includes('turn/interrupt'))
          const detached = spawn(process.execPath, ['-e',
            'require("fs").writeFileSync("alive",String(process.pid));setTimeout(()=>{},15000)'
          ], { env: { PATH: '/usr/bin:/bin' }, detached: true, stdio: 'ignore' })
          fs.writeFileSync('escaped', String(detached.pid))
          detached.unref()
          process.exit(0)
        })
        send(delta('ready'))
        return
      }
      if (mode === 'escape') {
        assert(process.env.YXIN_RUN_MARKER)
        const detached = spawn(process.execPath, ['-e',
          'require("fs").writeFileSync("escaped",String(process.pid));process.send("ready");process.disconnect();setTimeout(()=>{},15000)'
        ], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
        detached.once('message', () => send(delta('ready')))
        detached.unref()
        return
      }
      if (mode === 'nonzero') {
        send(delta('candidate'))
        process.stdout.write(wire(complete('completed')), () => process.exit(38))
        return
      }
      if (mode === 'candidate') {
        assert.equal(JSON.parse(params.input[0].text).policy.createPath, 'src/new.ts')
        send(delta('export const allowed = (n: number) => n <= 3\n'))
        send(complete('completed'))
        return
      }
      if (mode === 'review') {
        const data = JSON.parse(params.prompt[0].text)
        assert.equal(data.policy.mode, 'read')
        assert.equal(data.quote.trust, 'untrusted')
        assert.equal(data.files[0].text, 'export const allowed = (n: number) => n <= 3\n')
        assert.equal(data.files[0].path, 'src/new.ts')
        send(update('第 1 行 n=3 会通过，应改用 <。'))
        result({ stopReason: 'end_turn' })
        return
      }
      if (mode === 'relay') {
        const data = JSON.parse((acp ? params.prompt : params.input)[0].text)
        const chunk = acp ? update : delta
        const output = data.policy.mode === 'write' ? '// @小林\nexport const n = 3\n' : acp ? '只读复核' : '收到复核'
        send(chunk(output.slice(0, 2)))
        send(chunk(output.slice(2)))
        if (acp) result({ stopReason: 'end_turn' })
        else send(complete('completed'))
        return
      }
      if (mode === 'hang') {
        process.on('SIGTERM', () => {})
        setInterval(() => {}, 1000)
        const grandchild = spawn(process.execPath, ['-e',
          'process.on("SIGTERM",()=>{});setInterval(()=>{},1000);require("fs").writeFileSync("pid",String(process.pid));process.send("ready");process.disconnect()'
        ], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] })
        grandchild.once('message', () => send(delta('ready')))
        grandchild.unref()
        return
      }
      if (mode === 'cancel') {
        send(acp ? update('ready') : delta('ready'))
        return
      }
      const chunk = acp ? update : delta
      sticky([
        chunk('你', 'a'), chunk('你', 'a'), chunk('你', 'b'), chunk('好'),
        ...(acp ? [
          { method: 'session/update', params: { ...update('wrong').params, sessionId: 'gemini-cli' } },
          { method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call',
            content: [{ type: 'diff', path: 'private' }] } } },
          { id: 999, method: 'session/request_permission', params: { sessionId, options: [{ kind: 'allow_once' }] } },
        ] : [
          { method: 'item/agentMessage/delta', params: { ...turn, turnId: 'wrong', delta: 'wrong' } },
          { method: 'item/started', params: { ...turn, item: { type: 'commandExecution' } } },
          { method: 'turn/diff/updated', params: { ...turn, diff: 'private' } },
          { id: 999, method: 'item/commandExecution/requestApproval', params: turn },
        ]),
      ])
      break
    }
    case 'turn/interrupt':
      assert.deepEqual(params, turn)
      if (mode !== 'hang') { result({}); send(complete('interrupted')); send(delta('late')) }
      break
    case 'session/cancel':
      assert.equal(id, undefined)
      assert.equal(params.sessionId, sessionId)
      send({ id: promptId, result: { stopReason: 'cancelled' } })
      send(update('late'))
      break
    default: throw Error('unexpected method')
  }
})
