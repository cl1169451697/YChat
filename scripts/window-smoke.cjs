const { createServer } = require('node:http')
const { app, Menu, safeStorage, BrowserWindow, clipboard, dialog, nativeImage, session } = require('electron')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { dirname, join } = require('node:path')
const { homedir } = require('node:os')
const { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { focus, gesture: authorize, controls, until } = require('./window-input.cjs')
const phase = process.argv.at(-1)
assert.ok(['create', 'reopen'].includes(phase) && process.env.YXIN_DATA_DIR?.includes('/yxin-production-'))
let errors = 0
const base = dirname(process.env.YXIN_DATA_DIR)
const copy = join(base, 'exports', phase + '.png')
let assetHandler
app.whenReady().then(() => {
  // Observe the actual installed handler. Negative cases use it directly
  // to avoid intentional 404 subresource diagnostics in the renderer.
  const protocol = session.fromPartition('yxin-ui').protocol
  const handle = protocol.handle.bind(protocol)
  protocol.handle = (scheme, listener) => {
    if (scheme === 'yxin-asset') assetHandler = listener
    return handle(scheme, listener)
  }
  const image = join(base, 'fixture.png')
  writeFileSync(image, nativeImage.createFromBitmap(Buffer.alloc(320 * 80 * 4, 255), { width: 320, height: 80 }).toPNG())
  // Inject only native UI decisions. Never add a bridge accepting paths.
  dialog.showMessageBox = async (_, options) => {
    assert.equal(options.defaultId, 0)
    assert.equal(options.cancelId, 0)
    if (options.message === '确认移除 API 服务？') return { response: 1 }
    if (options.message === '确认本轮 API 发送？') {
      assert.match(options.detail, /本地模型/)
      assert.match(options.detail, /127\.0\.0\.1/)
      return { response: 1 }
    }
    if (options.message === '核实任务已停止') {
      assert.equal(options.checkboxChecked, false)
      assert.match(options.detail, /老张/)
      return { response: 1, checkboxChecked: true }
    }
    assert.equal(options.message, '确认撤回本次改动？')
    assert.match(options.detail, /移除本次新建的文件　window.md/)
    return { response: 1, checkboxChecked: false }
  }
  mkdirSync(dirname(copy), { recursive: true })
  dialog.showSaveDialog = async (_, options) => {
    assert.deepEqual(options.filters[0].extensions, ['png'])
    return { canceled: false, filePath: copy }
  }
  dialog.showOpenDialog = async (_, options) => ({
    canceled: false, filePaths: [options.properties.includes('openDirectory') ? join(base, 'project') : image],
  })
})

async function exercise(phase) {
  const api = window.yxin
  if (!api || location.href !== 'yxin-app://ui/index.html') throw Error('wrong preload or origin')
  const read = async task => {
    const result = await task
    if (!result.ok) throw Error(result.error.code)
    return result.data
  }
  const until = async test => {
    for (let i = 0; i < 100; i++) {
      if (test()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    throw Error('render timeout')
  }
  await until(() => document.querySelector('#root button'))
  if (document.querySelector('[aria-label="主导航栏"]')?.getBoundingClientRect().width !== 64)
    throw Error('unsafe navigation rail')
  let notifications = 0
  const stop = await read(api.subscribeChats((...args) => {
    if (args.length) throw Error('unexpected payload')
    notifications++
  }))
  const methods = Object.values(api).flatMap(value => typeof value === 'function' ? [value] : Object.values(value))
  if (methods.length !== 46 || methods.some(method => typeof method !== 'function')) throw Error('preload surface')
  const meta = await read(api.app.info())
  if (!meta.version || !['darwin', 'win32', 'linux'].includes(meta.platform) ||
    typeof meta.packaged !== 'boolean' || typeof meta.isMaximized !== 'boolean') throw Error('app info')
  const before = await read(api.snapshot({}))
  const rejected = await api.announcement.read({ chatId: before.endpoints[0].id, path: 'forbidden' })
  if (rejected.ok || rejected.error.code !== 'INVALID') throw Error('unexpected announcement schema')
  const ids = await read(api.avatar.presets())
  const portraits = new Set()
  for (const id of ids) {
    const img = new Image()
    img.src = 'yxin-asset://avatar/' + id
    await img.decode().catch(error => { throw Error('avatar: ' + error.message) })
    if (img.naturalWidth !== 256 || img.naturalHeight !== 256) throw Error('avatar dimensions')
    portraits.add(id)
  }
  if (portraits.size !== 6) throw Error('expected six presets')
  if (phase === 'create') {
    if (before.contacts.length || before.groups.length) throw Error('not empty')
    const group = await read(api.groups.apply({ op: 'create', expectedRev: 0, value: { name: '开发', sortKey: 1 } }))
    const c = await read(api.contacts.apply({ op: 'create', expectedRev: 0, value: {
      endpointId: before.endpoints[0].id, groupId: group.id, displayName: '老张',
      avatarAssetId: ids[5], sortKey: 1, instructions: '只读检查',
    } }))
    await read(api.contacts.writeMemory({ contactId: c.id, expectedRev: 1, memory: '独立记忆\n' }))
    await read(api.conversation.apply({ op: 'create', expectedRev: 0, value: { kind: 'dm', contactId: c.id } }))
    await until(() => notifications > 0)
  }
  const snap = await read(api.snapshot({}))
  const unsubscribe = await read(api.subscribe(snap.chats[0].chat.id, 0, result => {
    if (!result.ok) throw Error(result.error.code)
  }))
  unsubscribe()
  const memory = await read(api.contacts.readMemory({ contactId: snap.contacts[0].id }))
  await until(() => document.body.innerText.includes('老张') &&
    [...document.images].some(i => i.src.endsWith(ids[5]) && i.naturalWidth === 256))
  stop()
  stop()
  return { engines: snap.endpoints.filter(e => e.provider !== 'api').map(e => e.provider), auth: snap.health.map(h => h.auth),
    groups: snap.groups.map(g => g.name), member: snap.contacts[0].displayName, memory, presets: ids.length }
}

// The native helper retains raw pasteboard flavors and never prints them.
async function checkCopy(web) {
  await focus(web)
  const marker = 'Y信复制测试 ' + randomUUID()
  const { spawn } = require('node:child_process')
  const { once } = require('node:events')
  const child = spawn('/usr/bin/swift', [join(__dirname, 'clipboard-guard.swift'), marker],
    { stdio: ['pipe', 'pipe', 'inherit'] })
  const exit = once(child, 'close')
  try {
    await Promise.race([once(child.stdout, 'data'), exit.then(() => { throw Error('Pasteboard unavailable') })])
    await web.executeJavaScript('navigator.clipboard.writeText(' + JSON.stringify(marker) + ')', true)
    await until('renderer clipboard write', async () => await clipboard.readText() === marker)
  } finally {
    child.stdin.end()
    const [code] = await exit
    assert.equal(code, 0, code === 5 ? 'Concurrent clipboard change preserved' : 'Native clipboard verification failed')
    console.log('Clipboard restored byte-for-byte')
  }
}

// Trigger the actual React refresh path twice, with and without an unread dot.
async function openAnnouncements() {
  const waitFor = async test => {
    const deadline = performance.now() + 8000
    while (!test()) {
      if (performance.now() > deadline) throw Error('announcement timeout ' + test.toString())
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    return test()
  }
  const row = () => [...document.querySelectorAll('[aria-label="会话列表"] button')]
    .find(b => b.textContent.includes('生产群') && b.textContent.includes('[群公告]'))
  const dot = () => document.querySelector('[aria-label="有未读群公告"]')
  const dialog = () => document.querySelector('[role="dialog"][aria-label="群公告"]')
  const edit = () => dialog()?.textContent.includes('只读核对') &&
    [...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === '编辑')
  ;(await waitFor(row)).click()
  await waitFor(dot)
  for (let i = 0; i < 2; ++i) {
    document.querySelector('[aria-label="查看群公告"]').click()
    const button = await waitFor(() => !dot() && edit())
    for (let j = 0; j < 6; ++j) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (edit() !== button || dot()) throw Error('announcement reloaded')
    }
    dialog().querySelector('[aria-label="关闭群公告"]').click()
    await waitFor(() => !dialog())
  }
}

const announcementReads = []
function caller(web) {
  return async (method, input, gesture = false, expectedFailure = false) => {
    if (gesture) await authorize(web)
    const result = await web.executeJavaScript('window.yxin.' + method + '(' + (JSON.stringify(input) ?? '') + ')')
    if (expectedFailure) {
      assert.equal(result.ok, false, method)
      if (typeof expectedFailure === 'string') {
        assert.equal(result.error.code, expectedFailure, method)
        return result
      }
      assert.ok(['UNAUTHORIZED', 'NOT_FOUND', 'STOP_UNVERIFIED', 'APPROVAL_EXPIRED'].includes(result.error.code),
        method + ' ' + result.error.code)
      return
    }
    assert.ok(result.ok, method + ' ' + result.error?.code)
    return result.data
  }
}
async function phaseTwo(web, phase) {
  const invoke = caller(web)
  const snapshot = await invoke('snapshot', {})
  const claude = snapshot.endpoints.find(e => e.provider === 'claude-code')
  if (phase === 'reopen') {
    const cold = snapshot.health.find(h => h.endpointId === claude.id)
    assert.equal(cold.probeIssue, 'NOT_INSTALLED')
    assert.equal(cold.auth, 'unknown')
    assert.deepEqual(cold.capabilities, [])
  }
  // Refuse to run a real Claude binary, even for a version probe.
  for (const dir of [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])
    assert.equal(lstatSync(join(dir, 'claude'), { throwIfNoEntry: false }), undefined, 'Claude discovery must remain offline')
  const health = await invoke('endpoint.check', { endpointId: claude.id, configRev: claude.configRev }, true)
  assert.equal(health.probeIssue, 'NOT_INSTALLED')
  assert.equal(health.cli, 'missing')
  const contactId = snapshot.contacts[0].id
  assert.ok((await invoke('avatar.pick', undefined, true)).avatarAssetId)
  await invoke('directory.reveal', { workspaceId: randomUUID() }, true, true)
  await invoke('contacts.decideSuggestion', { contactId, suggestionId: randomUUID(), expectedRev: 1,
    expectedPersonaRev: 2, action: 'dismiss' }, true, true)
  const chat = phase === 'create' ? await invoke('conversation.apply', { op: 'create', expectedRev: 0, value: {
    kind: 'project', title: '生产群', memberIds: [contactId], pickId: (await invoke('directory.pick', {}, true)).pickId,
  } }) : snapshot.chats.find(c => c.chat.kind === 'project').chat
  const chatId = chat.id
  const timeline = async () => (await invoke('snapshot', { chatId })).timeline
  let view = await timeline()
  const root = { chatId, workspaceId: view.workspace.id, expectedBindingRev: view.workspace.bindingRev }
  if (phase === 'reopen') {
    assert.equal(view.workspace.lockState, 'blocked')
    const { click, button, see } = controls(web)
    await click('[aria-label="会话列表"] button', '生产群')
    await click('[aria-label="项目目录状态横幅"] button', '去核实')
    await click('[role="dialog"] input[type="checkbox"]')
    await button('确认恢复写入')
    await see(`document.querySelector('[aria-label="项目目录状态横幅"]')?.innerText.includes('只读就绪')`)
    view = await timeline()
    assert.ok(view.runs.some(r => r.manuallyReviewed && r.state === 'cancelled'))
    console.log('Stop review and workspace unlock passed')
  }
  assert.equal((await invoke('workspace.inspectBlock', { ...root, mode: 'inspect' })).reason, 'clear')
  let announcement = await invoke('announcement.read', { chatId })
  if (phase === 'create') {
    announcement = await invoke('announcement.update', { chatId, expectedRev: announcement.rev,
      expectedChatRev: announcement.chatRev, content: '只读核对' }, true)
    assert.equal((await invoke('snapshot', {})).chats.find(c => c.chat.id === chatId).hasUnreadAnnouncement, true)
    announcementReads.length = 0
    await web.executeJavaScript('(' + openAnnouncements.toString() + ')()')
    assert.deepEqual(announcementReads, ['content', 'receipt', 'content'])
    console.log('Announcement UI opens twice, content reads 2, receipts 1')
    const { label, click, see, fill } = controls(web)
    await label('查看群公告')
    await click('[role="dialog"] button', '编辑')
    await fill('[aria-label="群公告内容"]', '只读核对已保存')
    await click('[role="dialog"] button', '发布并同步')
    await see(`document.querySelector('[role="dialog"]')?.textContent.includes("只读核对已保存") &&
      !document.querySelector('[aria-label="群公告内容"]')`)
    await until('read-back and receipt after publication', () => announcementReads.length >= 6)
    assert.deepEqual(announcementReads.slice(3), ['content', 'content', 'receipt'])
    announcement = await invoke('announcement.read', { chatId })
    assert.equal(announcement.content, '只读核对已保存')
    await label('关闭群公告')
    const pick = await invoke('asset.pick', { chatId, kind: 'image' }, true)
    const result = await invoke('message.send', { chatId, expectedRev: announcement.chatRev, clientMsgId: randomUUID(),
      parts: [], attachments: [{ kind: 'picked', pickId: pick.pickId }] }, true)
    assert.deepEqual(result.targets, [])
  }
  assert.equal(announcement.content, '只读核对已保存')
  assert.equal((await invoke('snapshot', {})).chats.find(c => c.chat.id === chatId).hasUnreadAnnouncement, false)
  const listed = await invoke('groupFile.list', { chatId, filter: 'image' })
  assert.equal(listed.total, 1)
  const selection = { chatId, kind: 'group', groupFileId: listed.items[0].id, expectedRev: listed.items[0].rev }
  const saved = await invoke('groupFile.apply', { chatId, op: 'save', attachmentId: listed.items[0].attachmentId }, true)
  assert.equal(saved.id, selection.groupFileId)
  assert.equal((await invoke('asset.saveAs', selection, true)).saved, true)
  const urls = []
  for (const variant of ['thumb', 'full']) {
    const ticket = await invoke('asset.preview', { ...selection, variant })
    const url = 'yxin-asset://attachment' + (variant === 'thumb' ? '-thumb' : '') + '/' + ticket.previewId
    const width = await web.executeJavaScript('(async () => { const i = new Image(); i.src = ' +
      JSON.stringify(url) + '; await i.decode(); return i.naturalWidth })()')
    assert.equal(width, variant === 'thumb' ? 240 : 320)
    const response = await assetHandler(new Request(url))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const png = Buffer.from(await response.arrayBuffer())
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    if (variant === 'full') assert.deepEqual(png, readFileSync(copy))
    urls.push(url)
  }
  for (const url of ['yxin-asset://attachment/' + randomUUID(), urls[0].replace('-thumb', ''), urls[1] + '?path=forbidden'])
    assert.equal((await assetHandler(new Request(url))).status, 404)
  // Test expiration at the exact handler boundary without sleeping for a minute.
  const now = Date.now
  try {
    const future = now() + 61_000
    Date.now = () => future
    assert.equal(assetHandler(new Request(urls[1])).status, 404)
  } finally { Date.now = now }
  const key = { chatId, runId: randomUUID(), generation: 1 }
  await invoke('run.cancel', { runId: key.runId, generation: key.generation }, false, true)
  const diff = { ...key, diffId: randomUUID(), expectedRev: 1, expectedBindingRev: view.workspace.bindingRev }
  await invoke('run.getTrace', { ...key, expectedRev: 1, afterStep: 0 }, false, true)
  await invoke('diff.getDetail', { ...diff, index: 0, offset: 0 }, false, true)
  await invoke('diff.checkRollback', diff, true, true)
  await invoke('diff.rollback', { ...diff, checkId: randomUUID() }, true, true)
  await invoke('run.verifyStop', { ...key, ...root, reviewId: randomUUID() }, true, true)
  if (phase === 'reopen') {
    const reply = view.messages.find(m => m.diffSummary)
    const card = reply.diffSummary
    const target = { chatId, runId: card.runId, generation: card.generation }
    const ref = { ...target, diffId: card.id, expectedRev: card.rev, expectedBindingRev: card.bindingRev }
    assert.equal(card.canRollback, true)
    const trace = await invoke('run.getTrace', { ...target, expectedRev: reply.executionSummary.rev, afterStep: 0 })
    assert.ok(trace.steps.some(step => step.label === '核对改动' && step.status === 'done'))
    const detail = await invoke('diff.getDetail', { ...ref, index: 0, offset: 0 })
    assert.match(JSON.stringify(detail.hunks), /export const n = 3/)
    const { click, button, see } = controls(web)
    await see(`[...document.querySelectorAll('button[aria-expanded=false]')].some(b =>
      b.innerText.includes('展开过程') && b.offsetHeight === 24)`)
    await button('展开过程')
    await see(`document.querySelector('[aria-label="执行过程步骤"]')?.innerText.includes('核对改动')`)
    await button('收起 ▴')
    await button('查看改动')
    await see(`document.querySelector('[aria-label="改动详情"]')?.innerText.includes('export const n = 3')`)
    await click('[aria-label="改动详情"] button', '撤回本次改动')
    await click('[aria-label="确认撤回本次改动"] button', '确认撤回')
    await see(`document.body.innerText.includes('已撤回 1 个文件的改动')`)
    assert.equal((await timeline()).messages.find(m => m.id === reply.id).diffSummary.state, 'rolled_back')
    console.log('Persisted trace, diff and rollback passed')
    writeFileSync(join(process.env.YXIN_DATA_DIR, 'contacts', contactId, 'memory.md'), '外部版本')
    const pair = await invoke('contacts.readMemory', { contactId })
    assert.equal(pair.conflict.externalContent, '外部版本')
    await invoke('contacts.resolveMemoryConflict', { contactId, expectedRev: pair.rev,
      conflictId: pair.conflict.conflictId, choice: 'keep' }, true)
    assert.equal((await invoke('contacts.readMemory', { contactId })).conflict, null)
  }
  console.log('Phase 2 announcement, group files, PNG 200, forged/expired 404, trace/diff rejection, NOT_INSTALLED')
}

const called = new Set()
app.once('web-contents-created', (_, web) => {
  // Count only the kind of read, without retaining IPC payloads or replacing responses.
  const handle = web.ipc.handle.bind(web.ipc)
  web.ipc.handle = (channel, listener) => {
    return handle(channel, (event, ...args) => {
      if (channel !== 'yxin:unsubscribe') called.add(channel)
      if (channel === 'announcement.read') announcementReads.push(args[0]?.seenRev === undefined ? 'content' : 'receipt')
      return listener(event, ...args)
    })
  }
  web.on('console-message', detail => {
    if (detail.level === 'error') { errors++; console.error('renderer', detail.message) }
  })
  web.on('preload-error', (_, path, error) => { errors++; console.error('preload', error.message) })
  web.on('render-process-gone', () => { errors++ })
  web.once('did-finish-load', async () => {
    try {
      await until('ready-to-show', () => BrowserWindow.fromWebContents(web)?.isVisible())
      await focus(web)
      const { see, button } = controls(web)
      if (phase === 'create') {
        await see(`document.querySelector('[aria-label="首次启动引导"]')?.innerText.includes('欢迎使用 Y信')`)
        await until('static scan', async () => (await caller(web)('onboarding.read')).scan.status === 'done')
        const scan = await caller(web)('onboarding.detectCli', {}, true)
        assert.equal(scan.items.length, 3)
        await button('先进入主界面')
      }
      await see(`!!document.querySelector('[aria-label="主导航栏"]')`)
      assert.equal((await caller(web)('onboarding.read')).required, false)
      if (phase === 'create') await authorize(web)
      const result = await web.executeJavaScript('(' + exercise.toString() + ')(' + JSON.stringify(phase) + ')')
      assert.deepEqual(result, { engines: ['codex', 'antigravity', 'claude-code'], auth: ['unknown', 'unknown', 'unknown'],
        groups: ['开发'], member: '老张', memory: { rev: 2, conflict: null, memory: '独立记忆\n' }, presets: 6 })
      const win = BrowserWindow.fromWebContents(web)
      assert.deepEqual(win.getMinimumSize(), [820, 540])
      assert.deepEqual(win.getWindowButtonPosition(), { x: 6, y: 12 })
      await checkCopy(web)
      await phaseTwo(web, phase)
      await phaseThree(web)
      win.setSize(820, 540)
      const fits = await web.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const list = document.querySelector('[aria-label="会话列表"]')?.getBoundingClientRect()
          resolve(innerWidth === 820 && list?.left === 64 && innerWidth - list.right >= 520)
        })))`)
      assert.ok(fits, 'minimum window size must fit all three columns')
      assert.equal(errors, 0)
      console.log('Channels ' + JSON.stringify([...called]))
      console.log('Yxin production window passed', phase, 'PNG presets', result.presets, 'clipboard write passed, console errors', errors)
      app.quit()
    } catch (error) { console.error(error); app.exit(1) }
  })
})
process.on('unhandledRejection', error => { console.error(error); app.exit(1) })
require('../out/main/index.cjs')

async function phaseThree(web) {
  const invoke = caller(web)
  for (const control of ['minimize', 'toggleMaximize', 'close'])
    await invoke('window.' + control, undefined, true, true) // macOS uses system controls
  const renderer = controls(web)
  assert.ok(await renderer.js(`(async () => {
    window.menuEvents = []
    const sub = await window.yxin.app.onMenuAction(action => window.menuEvents.push(action))
    window.stopMenu = sub.data
    return sub.ok
  })()`))
  Menu.getApplicationMenu().getMenuItemById('recheck-services').click()
  await renderer.see("window.menuEvents.join() === 'recheck-services'")
  await renderer.js('window.stopMenu()')
  const remove = async (endpointId, disposition) => {
    const review = await invoke('endpoint.inspectDelete', { endpointId })
    assert.equal(review.disposition, disposition)
    assert.equal(review.affectedCount, disposition === 'archive' ? 1 : 0)
    const result = await invoke('endpoint.deleteApi', { endpointId, disposition,
      reviewId: review.reviewId, expectedRev: review.rev }, true)
    assert.equal(result.cleanup, 'done')
  }
  const contact = (endpointId, displayName, sortKey) => invoke('contacts.apply', {
    op: 'create', expectedRev: 0, value: { endpointId, displayName, groupId: null, sortKey,
      avatarAssetId: null, instructions: '只读问答' },
  }, true)
  const create = async value => (await invoke('endpoint.apply', { op: 'create', expectedRev: 0, value }, true)).endpoint
  const credentialDir = join(process.env.YXIN_DATA_DIR, 'credentials')
  assert.ok(await safeStorage.isAsyncEncryptionAvailable())
  const cipher = async () => {
    const names = readdirSync(credentialDir)
    assert.equal(names.length, 1)
    const bytes = readFileSync(join(credentialDir, names[0]))
    const { key } = JSON.parse((await safeStorage.decryptStringAsync(bytes)).result)
    assert.ok(!bytes.includes(key))
    return key
  }
  if (phase === 'create') {
    const value = { label: '加密示例', apiProtocol: 'openai-compatible', apiPreset: 'custom',
      apiBase: 'https://api.example.com/v1', model: 'fixture', access: 'https-key',
      secret: { op: 'replace', key: randomUUID() } }
    const first = await create(value)
    assert.ok(first.hasKey && (await cipher()) === value.secret.key && !JSON.stringify(first).includes(value.secret.key))
    const original = value.secret.key
    for (const fields of [{ label: original }, { label: 'note-' + original }, { model: original },
      { model: 'model-' + original }, { apiBase: value.apiBase + '/' + original }]) {
      const rejected = await invoke('endpoint.apply', { op: 'update', id: first.id, expectedRev: first.rev,
        value: { ...value, ...fields, secret: { op: 'keep' } } }, true, 'INVALID')
      const list = await invoke('endpoint.listApi')
      const snapshot = await invoke('snapshot', {})
      assert.ok(!JSON.stringify([rejected, list, snapshot]).includes(original))
      assert.deepEqual(list.find(e => e.id === first.id), first)
      assert.deepEqual(snapshot.endpoints.find(e => e.id === first.id), first)
    }
    const root = process.env.YXIN_DATA_DIR
    for (const name of ['yxin.sqlite', 'yxin.sqlite-wal'])
      assert.ok(!readFileSync(join(root, name)).includes(original))
    assert.ok((await cipher()) === original)
    console.log('Keychain keep rejected 5 metadata edits, SQLite/WAL and IPC clean')
    const key = randomUUID()
    const { endpoint } = await invoke('endpoint.apply', { op: 'update', id: first.id, expectedRev: first.rev,
      value: { ...value, secret: { op: 'replace', key } } }, true)
    assert.ok((await cipher()) === key && endpoint.secretPreview === '…' + key.slice(-4))
    const projection = JSON.stringify([endpoint, await invoke('endpoint.listApi'), await invoke('snapshot', {})])
    assert.ok(!projection.includes(key) && !projection.includes('credentialRef'))
    await contact(endpoint.id, '加密好友', 201)

    let gets = 0, posts = 0
    const server = createServer(async (req, res) => {
      assert.equal(req.headers.authorization, undefined)
      if (req.method === 'GET' && req.url === '/v1/models') {
        gets++
        return res.end('{"data":[{"id":"fixture"}]}')
      }
      assert.equal(req.url, '/v1/chat/completions')
      assert.equal(req.method, 'POST')
      let body = ''
      for await (const bytes of req) body += bytes
      assert.equal(JSON.parse(body).stream, true)
      posts++
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"离线"}}]}\n\n')
      res.end('data: {"choices":[{"delta":{"content":"回复"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const base = { ...value, access: 'loopback-none', secret: { op: 'none' },
        apiBase: 'http://127.0.0.1:' + server.address().port + '/v1' }
      await remove((await create({ ...base, label: '未绑定' })).id, 'delete')
      const local = await create({ ...base, label: '回环测试' })
      const check = await invoke('endpoint.testApi', { endpointId: local.id, configRev: local.configRev }, true)
      assert.equal(check.status, 'metadata_ok')
      assert.deepEqual([gets, posts], [1, 0])
      const role = await contact(local.id, '本机好友', 202)
      const chat = await invoke('conversation.apply', { op: 'create', expectedRev: 0,
        value: { kind: 'dm', contactId: role.id } })
      const chatId = chat.id
      const accepted = await invoke('message.send', { chatId, expectedRev: chat.rev, clientMsgId: randomUUID(),
        parts: [{ kind: 'text', text: '只读' }] }, true)
      await until('stream response', async () => {
        const timeline = (await invoke('snapshot', { chatId })).timeline
        const reply = timeline.messages.find(m => m.id === accepted.targets[0].replyId)
        assert.notEqual(reply?.state, 'failed')
        return reply?.state === 'complete' && reply.parts[0].text === '离线回复'
      })
      assert.equal(posts, 1)
      const last = (await invoke('snapshot', { chatId, limit: 1 })).timeline
      assert.equal((await invoke('messages.listBefore', { chatId, beforeMsgSeq: last.oldestLoadedMsgSeq })).messages.length, 1)
      const denied = await renderer.js('window.yxin.messages.loadAround(' + JSON.stringify({ chatId, targetMsgSeq: 1 }) + ')')
      assert.equal(denied.error.code, 'QUOTE_UNAVAILABLE')
      await remove(local.id, 'archive')
      console.log('Loopback GET 1 POST 1 streamed, unbound delete and linked archive passed')
    } finally { server.closeAllConnections(); server.close() }
  } else {
    const [remote] = await invoke('endpoint.listApi')
    const key = await cipher()
    assert.ok(remote.secretPreview === '…' + key.slice(-4) && !JSON.stringify(remote).includes(key))
    await remove(remote.id, 'archive')
    assert.deepEqual(readdirSync(credentialDir), [])
    assert.equal((await invoke('snapshot', {})).contacts.filter(c => c.endpointRemoved).length, 2)
  }
  console.log('Keychain verified', phase)
}
