// Explicit manual check. --prepare exercises the UI without probing or sending.
// --live allows one read-only reply per engine. No retries or credentials in logs.
const assert = require('node:assert/strict')
const { spawnSync, execFileSync } = require('node:child_process')
const { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { homedir } = require('node:os')
const { DatabaseSync } = require('node:sqlite')

const mode = process.argv.at(-1)
const cache = join(homedir(), 'Library/Caches')
const boxes = () => readdirSync(cache).filter(name => /^yxin-(run|images)-/.test(name)).sort()

function launch() {
  assert.ok(['--live', '--prepare'].includes(mode), 'Use --prepare or --live')
  const base = realpathSync(mkdtempSync('/tmp/yxin-live-ui-'))
  const before = boxes()
  const env = { ...process.env, YXIN_DATA_DIR: join(base, 'data') }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  try {
    mkdirSync(join(base, 'sample'), { mode: 0o700 })
    let prior
    for (const phase of mode === '--live' ? ['--live', '--reopen'] : [mode]) {
      const child = spawnSync(require('electron'), ['--user-data-dir=' + join(base, phase.slice(2)), __filename, phase],
        { env, stdio: 'inherit', timeout: 360000 })
      if (child.error) throw child.error
      assert.equal(child.status, 0, phase + ' failed')
      assert.ok(existsSync(join(base, phase + '.passed')), phase + ' incomplete')
      assert.deepEqual(readdirSync(join(base, 'sample')), [])
      assert.deepEqual(boxes(), before)
      if (mode === '--prepare') continue
      const db = new DatabaseSync(join(env.YXIN_DATA_DIR, 'yxin.sqlite'), { readOnly: true })
      try {
        const all = sql => db.prepare(sql).all()
        const runs = all('SELECT state,stage,receipt FROM runs JOIN outbox ON runs.id=outbox.run_id')
        assert.equal(runs.length, 2)
        assert.ok(runs.every(r => r.state === 'succeeded' && r.stage === 'closed' && r.receipt === 'acknowledged'))
        assert.deepEqual(all('SELECT mode FROM dispatches').map(d => d.mode), ['read', 'read'])
        const chunks = all("SELECT COUNT(*) AS n FROM events WHERE kind='reply.delta' GROUP BY run_id")
        assert.equal(chunks.length, 2)
        const messages = all('SELECT * FROM messages ORDER BY msg_seq')
        assert.equal(messages.length, 5)
        assert.ok(messages.every(m => m.state === 'complete'))
        const quotes = all('SELECT * FROM quote_snapshots')
        assert.equal(quotes.length, 1)
        assert.equal(quotes[0].source_message_id, messages[1].id)
        assert.equal(quotes[0].message_id, messages[3].id)
        const events = all('SELECT * FROM events ORDER BY event_seq')
        const state = { messages, quotes, events, parts: all('SELECT * FROM message_parts ORDER BY message_id,pos') }
        if (prior) assert.deepEqual(state, prior)
        prior = state
        console.log(phase, 'receipts 2, messages 5, events', events.length, 'chunks', chunks.map(c => c.n),
          'billing', all('SELECT DISTINCT billing_source FROM endpoint_evidence').map(e => e.billing_source))
      } finally { db.close() }
    }
    console.log('PASS', mode, 'no new isolation directories, project empty')
  } finally { rmSync(base, { recursive: true, force: true }) }
}

async function exercise(web) {
  const { controls } = require('./window-input.cjs')
  const { js, see, label, button, click, fill } = controls(web)
  const memory = '[aria-label="独立记忆编辑区"]'
  const input = '[aria-label="聊天输入框"]'
  const rows = 'document.getElementsByClassName("group/msg")'
  const verifyReplies = async n => {
    await see(`${rows}.length === ${n === 1 ? 2 : 5} &&
      !document.body.innerText.match(/正在思考|停止生成|正在处理/) &&
      !document.querySelector('.wx-stream-caret') &&
      ${rows}[${n === 1 ? 1 : 4}].querySelector('[aria-label="引用消息"]') !== null`, 135000)
    // Pure text with no tool steps must not invent an execution trace.
    assert.ok(await js(`!document.body.innerText.includes('展开过程')`))
    assert.ok(await js(`${rows}[1].innerText.includes('@小林 OK')`))
    if (n === 2) assert.ok(await js(`${rows}[4].innerText.includes('OK')`))
  }
  if (mode === '--reopen') {
    await click('[aria-label="会话列表"] button', '只读样例')
    await verifyReplies(2)
    await label('通讯录')
    await button('老张')
    await see(`document.querySelector('${memory}')?.value.trim() === '只回答指定短语。'`)
    console.log('Restart: both replies and memory visible')
    return
  }
  await label('通讯录')
  await button('新建分组')
  await fill('[aria-label="新分组名称"]', '开发')
  await button('确定')
  await see('document.body.innerText.includes("开发")')
  for (const [name, engine] of [['老张', 'Codex'], ['小林', 'Antigravity']]) {
    await label('新建联系人或分组')
    await button('添加新 AI 联系人')
    await fill('#new-contact-name', name)
    for (const [id, value] of [['endpoint', engine], ['group', '开发']]) {
      await js(`{
        const select = document.querySelector('#new-contact-${id}')
        select.value = [...select.options].find(o => o.text.startsWith('${value}')).value
        select.dispatchEvent(new Event('change', {bubbles:true}))
      }`)
    }
    await fill('#new-contact-instructions', '只回答指定的短语，不使用任何工具。')
    await button('完成添加')
    await see(`!document.querySelector('#new-contact-name') && document.querySelector('[aria-label="联系人名片"]')?.innerText.includes('${engine}')`)
    if (name === '老张') {
      await fill(memory, '只回答指定短语。')
      await button('保存记忆')
      await see('document.body.innerText.includes("已保存独立记忆")')
    }
  }
  console.log('Group, two contacts, edited memory')
  await label('聊天')
  await label('发起群聊或添加联系人')
  await button('发起项目群聊')
  for (const name of ['老张', '小林']) await click('[role="dialog"] button', name)
  await fill('#group-title-input', '只读样例')
  await button('选择项目目录')
  await see('document.body.innerText.includes("重新选择")')
  await button('创建项目群')
  await label('聊天设置')
  await button('暂未设置群公告')
  await fill('[aria-label="群公告内容"]', '只读核对，不使用工具。')
  await button('发布并同步')
  await see(`document.querySelector('[role="dialog"]')?.innerText.includes('只读核对，不使用工具。') &&
    !document.querySelector('[aria-label="群公告内容"]')`)
  await label('关闭群公告')
  console.log('Bound project and published announcement')
  await label('本机 AI 服务与设置')
  await see('document.body.innerText.includes("全部检测")')
  if (mode === '--live') {
    for (const dir of [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])
      assert.equal(lstatSync(join(dir, 'claude'), { throwIfNoEntry: false }), undefined)
    await button('全部检测')
    await see(`document.querySelector('[role="dialog"]')?.innerText.match(/已就绪/g)?.length === 2 &&
      document.body.innerText.includes('尚未安装 Claude Code') && !document.body.innerText.includes('检测中…')`, 60000)
    const probe = await js('window.yxin.snapshot({})')
    assert.ok(probe.ok)
    for (const ep of probe.data.endpoints) {
      const h = probe.data.health.find(h => h.endpointId === ep.id)
      console.log(ep.provider, h.version, h.auth, h.protocol, h.probeIssue ?? '')
      if (ep.provider === 'claude-code') assert.equal(h.probeIssue, 'NOT_INSTALLED')
      else assert.ok(h.auth === 'verified' && h.protocol === 'ok')
    }
  }
  await label('本机 AI 服务与设置')
  const compose = async (who, text) => {
    await label('提及群成员')
    await click('[role=option]', who)
    await see(`!!document.querySelector('[aria-label="移除提及 ${who}"]')`)
    await fill(input, text)
  }
  const submit = () => click('[aria-label="聊天工作区"] button', '发送')
  await compose('老张', '请逐字回复以下两个词，不加标点或其他说明：@小林 OK')
  if (mode === '--prepare') return
  await js(`{
    window.streams = new Set()
    new MutationObserver(() => [...${rows}].forEach((row, i) => {
      if (row.querySelector('.wx-stream-caret')) window.streams.add(i)
    })).observe(document.body, { subtree: true, childList: true, characterData: true })
  }`)
  await submit()
  await verifyReplies(1)
  console.log('Codex replied')
  await fill(input, '只记一条普通消息')
  await submit()
  await see(`${rows}.length === 3`)
  await click('[class~="group/msg"].justify-start [aria-label="引用消息"]')
  await see(`!!document.querySelector('[aria-label="取消引用"]')`)
  await compose('小林', '只读核对引文是否有 OK，有则仅回复 OK。')
  await submit()
  await verifyReplies(2)
  console.log('Relay complete. Rows rendered while streaming:', await js('[...window.streams]'))
}

function runElectron() {
  const { app, dialog, BrowserWindow } = require('electron')
  const { until } = require('./window-input.cjs')
  const base = dirname(process.env.YXIN_DATA_DIR)
  assert.match(base, /^\/private\/tmp\/yxin-live-ui-\w+$/)
  assert.ok(['--live', '--reopen', '--prepare'].includes(mode))
  const exits = []
  const cp = require('node:child_process')
  const spawn = cp.spawn
  cp.spawn = (file, args, opts) => {
    if (!opts?.env?.YXIN_RUN_MARKER) return spawn(file, args, opts)
    assert.ok(mode === '--live' && exits.length < 4)
    assert.equal(file, '/usr/bin/sandbox-exec')
    const child = spawn(file, args, opts)
    const record = { pid: child.pid, home: dirname(opts.cwd) }
    exits.push(record)
    child.once('close', (code, signal) => Object.assign(record, { code, signal }))
    return child
  }
  dialog.showOpenDialog = async (_, options) => {
    assert.deepEqual(options.properties, ['openDirectory'])
    return { canceled: false, filePaths: [join(base, 'sample')] }
  }
  dialog.showMessageBox = async () => { throw Error('Unexpected native confirmation') }
  let errors = 0
  app.once('web-contents-created', (_, web) => {
    web.on('console-message', detail => { if (detail.level === 'error') errors++ })
    web.on('preload-error', () => { errors++ })
    web.once('did-finish-load', async () => {
      try {
        await until('visible', () => BrowserWindow.fromWebContents(web)?.isVisible())
        await exercise(web)
        assert.equal(errors, 0)
        assert.equal(exits.length, mode === '--live' ? 4 : 0)
        const running = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
        for (const { pid, code, signal, home } of exits) {
          console.log('Process closed', { code, signal })
          assert.ok(Number.isInteger(pid) && pid > 0)
          assert.equal(code, 0)
          assert.equal(signal, null)
          assert.throws(() => process.kill(-pid, 0), { code: 'ESRCH' })
          assert.ok(!existsSync(home) && !running.includes(home))
        }
        writeFileSync(join(base, mode + '.passed'), '')
        console.log(mode, 'console errors', errors, 'managed processes', exits.length)
      } catch (error) {
        console.error(error.message)
        console.error('Window verification failed during', mode)
        process.exitCode = 1
      } finally { app.quit() }
    })
  })
  require('../out/main/index.cjs')
}

if (process.versions.electron) runElectron()
else launch()
