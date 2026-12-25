import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { ConfirmationSheet } from '@main/ipc/native'
import type { ApprovalToken } from '@main/security'

const mock = vi.hoisted(() => ({ show: vi.fn(), load: vi.fn() }))
vi.mock('electron', () => ({
  dialog: { showMessageBox: mock.show },
  BrowserWindow: class {
    webContents = { setWindowOpenHandler() {}, on() {} }
    closed?: () => void
    once(_event: string, close: () => void) { this.closed = close }
    isDestroyed() { return false }
    loadURL = mock.load
    show() { this.closed?.() }
    destroy() {}
  },
}))

it('P1-4 distinguishes the member and triggering message, and closing full text never approves', async () => {
  mock.show.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 })
  const sheet = new ConfirmationSheet({ isDestroyed: () => false } as BrowserWindow, '老张', '/sample',
    { title: '开发群', msgSeq: 7, text: '写单元测试', contactId: '3edb999a-user', inputId: 'fed312ab-message' })
  const token = { providerCode: 'codex', relativePath: 'new.ts', expiresAt: Date.now() + 2000 } as ApprovalToken
  const content = 'x'.repeat(700) + '<script>alert(1)</script>末尾'
  expect(await sheet.confirm(token, '', content)).toBe(false)
  const request = mock.show.mock.calls[0]![1]
  for (const term of ['老张', 'Codex', '3edb999a', '开发群', '第 7 条', 'fed312ab', '写单元测试', '/sample', 'new.ts', '查看全文'])
    expect(request.detail).toContain(term)
  expect(request.buttons[2]).toBe('查看全文')
  expect(mock.show).toHaveBeenCalledTimes(2)
  const viewer = decodeURIComponent(mock.load.mock.calls[0]![0])
  expect(viewer).toContain('&lt;script&gt;alert(1)&lt;/script&gt;末尾')
  expect(viewer).not.toContain('<script>')
})
