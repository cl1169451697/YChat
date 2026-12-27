import { Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { MenuAction } from '@shared/contracts'

export function installMenu(win: BrowserWindow, dispatch: (action: MenuAction) => void) {
  const action = (label: string, id: MenuAction, accelerator?: string): MenuItemConstructorOptions => ({
    id, label, ...(accelerator && { accelerator }),
    click: () => { if (!win.isDestroyed() && win.isFocused()) dispatch(id) },
  })
  const mac = process.platform === 'darwin'
  const repository = 'https://github.com/coderwhy/YChat'
  const template: MenuItemConstructorOptions[] = [
    { label: 'Y信', submenu: [
      action('关于 Y信', 'open-about'),
      { type: 'separator' },
      action('服务设置', 'open-services', 'CmdOrCtrl+,'),
      action('添加 API 服务', 'open-add-api', 'CmdOrCtrl+Shift+A'),
      ...(mac ? [action('检测全部本机工具', 'recheck-services')] : []),
      { type: 'separator' },
      ...(mac ? [{ role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const }] : []),
      { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'togglefullscreen' }, { role: 'close' }] },
    { role: 'help', submenu: [
      { label: '项目主页', click: () => { void shell.openExternal(repository) } },
      { label: '反馈问题', click: () => { void shell.openExternal(repository + '/issues') } },
    ] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
