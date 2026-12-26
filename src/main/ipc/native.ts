import { localVolume } from '../platform/windows'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statfsSync } from 'node:fs'
import { extname } from 'node:path'
import { dialog, shell, BrowserWindow } from 'electron'
import type { NativeWindow } from '../app-runtime'
import type { Trigger } from '../runner/dispatch'
import { extensions } from '../attachments/import'
import type { ApprovalToken, BatchReview, NativeApprovalPrompter } from '../security'
import { check, type PickedImage } from '../storage'

export function readImage(path: string): PickedImage {
  const ext = extname(path).toLowerCase()
  check(['.jpg', '.jpeg', '.png'].includes(ext) && realpathSync.native(path) === path)
  check(process.platform === 'win32' ? localVolume(path) : [26, 17].includes(statfsSync(path).type))
  const before = lstatSync(path, { bigint: true })
  check(before.isFile() && before.nlink === 1n && before.size > 0n && before.size <= 8n * 1024n * 1024n)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const same = () => {
      const file = fstatSync(fd, { bigint: true })
      check(file.isFile() && file.dev === before.dev && file.ino === before.ino && file.ctimeNs === before.ctimeNs)
    }
    same()
    const bytes = Buffer.alloc(Number(before.size))
    for (let n = 0; n < bytes.length;) {
      const count = readSync(fd, bytes, n, bytes.length - n, n)
      check(count)
      n += count
    }
    same()
    return { bytes, mime: ext === '.png' ? 'image/png' : 'image/jpeg' }
  } finally { closeSync(fd) }
}

function plain(text: string) {
  return text.replace(/[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/gu, '�')
}

export class ConfirmationSheet implements NativeApprovalPrompter {
  constructor(private readonly win: BrowserWindow, private readonly name: string, private readonly path: string,
    private readonly trigger: Trigger) {}

  private async view(content: string, file: string) {
    // No preload, JavaScript, remote resources, navigation or confirmation
    // controls. Closing this local text viewer returns to the native sheet.
    const viewer = new BrowserWindow({
      parent: this.win, modal: true, show: false, width: 680, height: 560, title: '核对全文 · ' + plain(file),
      webPreferences: { sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false },
    })
    viewer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    viewer.webContents.on('will-navigate', event => event.preventDefault())
    const closed = new Promise<void>(resolve => viewer.once('closed', () => resolve()))
    const escaped = content.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'">
      <style>body{margin:24px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.65 monospace}</style>
      <pre>${escaped.replaceAll('\n', '&#10;')}</pre>`
    try {
      await viewer.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      if (!viewer.isDestroyed()) viewer.show()
      await closed
    } finally { if (!viewer.isDestroyed()) viewer.destroy() }
  }

  async review(request: Readonly<BatchReview>) {
    return this.confirmPatch(request)
  }

  private async confirmPatch({ files, expiresAt, purpose }: Readonly<BatchReview>) {
    if (purpose !== 'publish' || !files.length || files.length > 8 ||
      files.some(f => f.op !== 'create' && f.op !== 'modify')) return false
    const { title, msgSeq, text } = this.trigger
    const context = [
      plain(this.name) + ' · ' + plain(title) + ' · 第 ' + msgSeq + ' 条消息',
      '你的消息　' + plain(text.slice(0, 100)), '项目目录　' + plain(this.path),
    ]
    const current = () => !this.win.isDestroyed() && Date.now() < expiresAt
    for (const [i, file] of files.entries()) {
      const preview = file.after.slice(0, 400).split('\n').slice(0, 8).map(plain).join('\n')
      while (current()) {
        const { response } = await dialog.showMessageBox(this.win, {
          type: 'question', message: '核对' + (file.op === 'create' ? '新增' : '修改') +
            '的文件（' + (i + 1) + '/' + files.length + '）',
          detail: [...context, plain(file.path), '', '更改后（共 ' + Buffer.byteLength(file.after) + ' 字节）',
            preview + (preview !== file.after ? '\n…' : ''), '', '全部核对后再决定是否写入。'].join('\n'),
          buttons: ['取消', '已核对，继续', '查看全文', ...(file.before === null ? [] : ['查看原文'])],
          defaultId: 0, cancelId: 0, noLink: true,
        })
        if (!current() || response === 0) return false
        if (response === 1) break
        if (response === 2) await this.view(file.after, file.path)
        else if (response === 3 && file.before !== null) await this.view(file.before, '原文 · ' + file.path)
        else return false
      }
    }
    return current() && await decide(this.win, '写入这 ' + files.length + ' 个文件？',
      [...context, '', ...files.map(f => (f.op === 'create' ? '新增　' : '修改　') + plain(f.path)),
        '只允许本次改动，不会删除已有文件。'], '确认写入') && current()
  }

  async confirm(request: ApprovalToken, _displayPath: string, content: string) {
    const service = { codex: 'Codex', antigravity: 'Antigravity', 'claude-code': 'Claude Code' }[request.providerCode]
    const { title, contactId, inputId, msgSeq, text } = this.trigger
    const brief = (value: string, limit: number) => plain(value.slice(0, limit)) + (value.length > limit ? '…' : '')
    const preview = content.slice(0, 400).split('\n').slice(0, 8).map(plain).join('\n')
    while (!this.win.isDestroyed() && Date.now() < request.expiresAt) {
      const { response } = await dialog.showMessageBox(this.win, {
        type: 'question', message: '允许创建 1 个新文件？',
        detail: [
          '执行成员　' + brief(this.name, 40) + ' · ' + contactId.slice(0, 8) + '（' + service + ' 本机服务）',
          '来自　' + brief(title, 40) + ' · 第 ' + msgSeq + ' 条消息 · ' + inputId.slice(0, 8),
          '你的消息　' + (brief(text, 100) || '仅点名该成员'),
          '项目目录　' + plain(this.path), '新建文件　' + plain(request.relativePath),
          '仅本次新建这 1 个文本文件，不会修改或删除已有文件。',
          '', '内容预览（共 ' + Buffer.byteLength(content) + ' 字节）',
          preview + (preview !== content ? '\n… 请点击「查看全文」核对' : ''),
        ].join('\n'),
        buttons: ['取消', '确认允许', '查看全文'], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (this.win.isDestroyed() || response !== 2) return !this.win.isDestroyed() && response === 1
      await this.view(content, request.relativePath)
    }
    return false
  }
}

async function decide(win: BrowserWindow, message: string, lines: string[], action: string) {
  if (win.isDestroyed()) return false
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', message, detail: lines.join('\n'),
    buttons: ['取消', action], defaultId: 0, cancelId: 0, noLink: true,
  })
  return !win.isDestroyed() && response === 1
}

export function nativeWindow(win: BrowserWindow): NativeWindow {
  const web = win.webContents
  let until = 0
  const probes = new Set<string>()
  let spaceDown = false
  const focused = () => !win.isDestroyed() && win.isFocused()
  const reset = () => { until = 0; spaceDown = false; probes.clear() }
  const mark = () => {
    reset()
    if (focused()) until = performance.now() + 1500
  }
  web.on('before-mouse-event', (_, event) => { if (event.type === 'mouseUp' && event.button === 'left') mark() })
  web.on('before-input-event', (_, event) => {
    // HTML buttons activate on Enter down but Space up. A held Space
    // must neither expire before activation nor grant two operations.
    if (event.isAutoRepeat || event.isComposing) return
    if (event.type === 'keyDown' && event.key === 'Enter') mark()
    if (event.key !== ' ') return
    if (event.type === 'keyDown') spaceDown = focused()
    else if (event.type === 'keyUp' && spaceDown) mark()
  })
  win.on('blur', reset)
  web.on('did-start-navigation', reset)
  return {
    gesture(endpointId) {
      const allowed = focused() && performance.now() < until
      if (endpointId && allowed && !probes.has(endpointId) && probes.size < 3) {
        probes.add(endpointId)
        return true
      }
      until = 0
      return allowed && !probes.size
    },
    confirmApi({ chat, targets, services, files, quoteId, announcementRev, parts }) {
      return decide(win, '确认本轮 API 发送？', [
        plain(chat.title) + ' · 共 ' + services.length + ' 次 API 请求，可能按量计费。取消不保证停止计费。',
        ...targets.map(t => {
          const e = services.find(v => v.id === t.endpointId)
          return plain(t.displayName) + ' · ' + (e ? [
            e.billingKind === 'api_payg' ? 'API · 按量' : '本地模型', plain(e.label), e.apiProtocol,
            plain(e.model), plain(e.apiBase),
          ].join(' · ') : '本机订阅')
        }),
        '只读发送本轮内容、对应人设和记忆、可见历史摘要' +
          (quoteId ? '、引用' : '') + (announcementRev ? '、群公告' : '') + '。项目文件另行确认。',
        ...files.map(f => plain(f.name) + ' · ' + f.bytes + ' 字节 · ' + f.sha256),
        plain(parts.map(p => p.kind === 'mention' ? '' : p.text).join(' ')).slice(0, 240),
      ], '确认发送')
    },
    confirmEvidence(name, base, files) {
      return decide(win, '允许向 API 发送以下只读文件内容？',
        [plain(name), plain(base), ...files.map(f => plain(f.path) + ' · ' + f.sha256)], '发送本次内容')
    },
    confirmService(from, to) {
      return decide(win, '确认更换好友服务？', [
        plain(from?.label ?? '服务已移除') + ' → ' + plain(to.label),
        to.provider === 'api' ? plain(to.apiBase) + ' · ' + plain(to.model) +
          (to.billingKind === 'api_payg' ? ' · API 按量计费' : ' · 本地模型') : '本机订阅',
        '后续发送将使用新服务，可能包含已有对话和记忆。',
      ], '确认更换')
    },
    confirmDelete(review, label) {
      return decide(win, '确认移除 API 服务？', [plain(label),
        review.disposition === 'archive' ? '服务将归档，保留联系人和历史。' : '服务将删除。',
        '影响 ' + review.affectedCount + ' 位好友。', ...review.affectedContacts.map(c => plain(c.displayName)),
      ], '确认移除')
    },
    async pickDirectory() {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
      return picked.canceled ? null : picked.filePaths[0] ?? null
    },
    async pickImage() {
      const picked = await dialog.showOpenDialog(win, { properties: ['openFile', 'noResolveAliases'],
        filters: [{ name: '头像', extensions: ['png', 'jpg', 'jpeg'] }] })
      const path = picked.filePaths[0]
      return picked.canceled || !path ? null : readImage(path)
    },
    async pickAttachment(kind) {
      const filter = kind === 'image' ? { name: '图片', extensions: ['png', 'jpg', 'jpeg'] }
        : { name: '文本或代码', extensions: [...extensions] }
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile', 'noResolveAliases'], filters: [filter],
      })
      return picked.canceled ? null : picked.filePaths[0] ?? null
    },
    async saveAttachment(name) {
      const result = await dialog.showSaveDialog(win, {
        title: '另存副本', defaultPath: name,
        filters: [{ name: '保留原格式', extensions: [extname(name).slice(1)] }],
        message: '请选择项目目录以外的位置，使用新的文件名。',
      })
      return result.canceled ? null : result.filePath || null
    },
    confirmAttachments({ targets, files, services }) {
      return decide(win, '将这些附件发送给以下成员？', [
        ...targets.map((t, i) => plain(t.displayName) + ' · ' + services[i]), '',
        ...files.map(f => plain(f.name) + '（' + f.bytes + ' 字节）'), '',
        '请先核对附件中是否含有隐私信息。取消后可移除图片或更换成员，再重新发送。',
      ], '确认发送')
    },
    disclose({ name, title, msgSeq, displayPath, provider, files, dirty }) {
      const engine = { codex: 'Codex', antigravity: 'Antigravity', 'claude-code': 'Claude Code' }[provider]
      return decide(win, '允许本次读取和拟定改动？', [
        plain(name) + ' · ' + engine, plain(title) + ' · 第 ' + msgSeq + ' 条消息', plain(displayPath), '',
        ...files.map(f => (f.op === 'create' ? '拟新增　' : '发送原文并拟修改　') + plain(f.path) +
          (dirty.includes(f.path) ? '（含未提交的改动）' : '')), '',
        '已有文件可能包含尚未提交的工作。写入前还会请你逐项核对。',
      ], '允许本次生成')
    },
    async confirmRollback({ displayPath, files, expiresAt }) {
      return Date.now() < expiresAt && await decide(win, '确认撤回本次改动？', [
        plain(displayPath), '', ...files.map(f => (f.op === 'create' ? '移除本次新建的文件　' : '恢复原文件　') +
          plain(f.path)), '', '如果文件已变化，将停止撤回。',
      ], '确认撤回') && Date.now() < expiresAt
    },
    async confirmStop(review) {
      if (Date.now() >= review.expiresAt) return false
      const { response, checkboxChecked } = await dialog.showMessageBox(win, {
        type: 'warning', message: '核实任务已停止',
        detail: [plain(review.name), review.displayPath ? plain(review.displayPath) : '私聊',
          review.interruptedAt ? new Date(review.interruptedAt).toLocaleString() : '',
          review.warning, review.otherBlocks ? '只处理这一次任务，其他任务仍需核实。' : ''].filter(Boolean).join('\n'),
        checkboxLabel: '我已查看并确认没有残留任务', checkboxChecked: false,
        buttons: ['暂不恢复', review.button], defaultId: 0, cancelId: 0, noLink: true,
      })
      return !win.isDestroyed() && response === 1 && checkboxChecked && Date.now() < review.expiresAt
    },
    reveal: path => shell.showItemInFolder(path),
    approval: (name, path, trigger) => new ConfirmationSheet(win, name, path, trigger),
  }
}
