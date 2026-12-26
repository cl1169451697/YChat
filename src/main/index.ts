import { desktopPlatform, windowChrome, windowServices } from './window/chrome'
import { join } from 'node:path'
import { app, BrowserWindow, protocol, safeStorage, session } from 'electron'
import { AVATAR_SCHEME } from '@shared/contracts'
import { registerIpc } from './ipc/register-ipc'
import { AppRuntime } from './app-runtime'
import { nativeWindow } from './ipc/native'
import { allowClipboardWrite } from './ipc/permissions'
import { APP_SCHEME, UI_URL, installProtocols } from './ipc/protocols'

import { systemCredentials } from './credentials'
import { selectDataRoot, privateAcl } from './platform'
import { WindowsInspectionError } from './platform/windows'
import { installMenu } from './window/menu'

app.enableSandbox()
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: AVATAR_SCHEME, privileges: { secure: true } },
])

function rendererUrl(): string {
  const dev = process.env.ELECTRON_RENDERER_URL
  if (app.isPackaged || !import.meta.env.DEV || !dev) return UI_URL
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(dev)) throw new Error('Invalid local renderer URL')
  return new URL(dev).href
}

let runtime: AppRuntime | undefined
let page: ReturnType<Parameters<typeof installProtocols>[1]>
let quitting = false

function createWindow(host: AppRuntime): void {
  const url = rendererUrl()
  const win = new BrowserWindow({
    width: 1040,
    height: 720,
    minWidth: 820,
    minHeight: 540,
    title: 'Y信',
    ...windowChrome(process.platform),
    backgroundColor: '#FBFBFB',
    show: false,
    webPreferences: {
      partition: 'yxin-ui',
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
    },
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-redirect', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
  const port = nativeWindow(win)
  let scope = host.window(port)
  page = { web: contents, url, resolveAvatar: id => scope.resolveAvatar(id),
    resolveAttachment: ticket => scope.resolveAttachment(ticket) }
  const services = () => windowServices(scope.api, win, () => port.gesture(), {
    platform: desktopPlatform(process.platform), version: app.getVersion(), packaged: app.isPackaged,
  })
  registerIpc(contents, url, services(), () => {
    scope.dispose()
    scope = host.window(port)
    return services()
  })
  installMenu(win, action => scope.menu(action))
  contents.on('did-finish-load', () => {
    if (contents.getURL() === url) void scope.onReady()
  })
  contents.once('destroyed', () => { scope.dispose(); page = undefined })
  win.once('ready-to-show', () => win.show())
  void win.loadURL(url).catch(() => {
    console.error('Could not load Y信')
    if (!win.isDestroyed()) win.destroy()
  })
}

async function start() {
  const paths = selectDataRoot(app.getPath('appData'), process.env.YXIN_DATA_DIR)
  // Preserve an explicit isolated Chromium profile (including packaged smoke tests).
  app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir') || paths.userData)
  if (!app.requestSingleInstanceLock()) return app.quit()
  await app.whenReady()
  runtime = new AppRuntime(paths.root, { vault: store => systemCredentials(store, safeStorage, privateAcl) })
  await runtime.vault.reconcile()
  if (quitting) return
  const ui = session.fromPartition('yxin-ui')
  ui.setPermissionRequestHandler((web, permission, callback, details) =>
    callback(allowClipboardWrite(page, web, permission, details)))
  ui.setPermissionCheckHandler((web, permission, origin, details) =>
    allowClipboardWrite(page, web, permission, details, origin))
  ui.on('will-download', event => event.preventDefault())
  installProtocols(ui, () => page)
  createWindow(runtime)
}
void start().catch(error => {
  if (error instanceof WindowsInspectionError) console.error(error.message)
  console.error('无法打开 Y信私有数据目录或窗口。')
  app.quit()
})
app.on('window-all-closed', () => app.quit())
app.on('before-quit', event => {
  if (!runtime) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  void runtime.dispose().catch(() => console.error('未能完成退出核实。')).finally(() => {
    runtime = undefined
    app.quit()
  })
})
