import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import { ErrorCode, type ApiV3, type AppInfo, type Platform, type Result } from '@shared/contracts'
import { failure } from '../ipc/services'

export function windowChrome(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 6, y: 12 } }
  if (platform === 'win32') return { frame: false, autoHideMenuBar: true }
  return {}
}

type Controls = Pick<BrowserWindow, 'isDestroyed' | 'isMaximized' | 'minimize' | 'maximize' | 'unmaximize' | 'close'> & {
  on(event: 'maximize' | 'unmaximize', listener: () => void): void
  removeListener(event: 'maximize' | 'unmaximize', listener: () => void): void
}

export function desktopPlatform(platform: NodeJS.Platform): Platform {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux') return platform
  throw new Error('Unsupported platform')
}

// The calling frame is checked by registerIpc. Never accept a target window ID.
export function windowServices(api: ApiV3, win: Controls, gesture: () => boolean,
  meta: Omit<AppInfo, 'isMaximized'>): ApiV3 {
  const denied = failure(ErrorCode.UNAUTHORIZED, '未获得窗口操作授权。')
  const control = (action: () => void) => async (): Promise<Result<void>> => {
    if (meta.platform !== 'win32' || win.isDestroyed() || !gesture()) return denied
    action()
    return { ok: true, data: undefined }
  }
  return {
    ...api,
    app: {
      ...api.app,
      info: async () => win.isDestroyed() ? denied : { ok: true, data: {
        platform: meta.platform, version: meta.version, packaged: meta.packaged, isMaximized: win.isMaximized(),
      } },
    },
    window: {
      minimize: control(() => win.minimize()),
      toggleMaximize: control(() => win.isMaximized() ? win.unmaximize() : win.maximize()),
      close: control(() => win.close()),
      async onStateChanged(listener) {
        if (win.isDestroyed()) return denied
        const update = () => { if (!win.isDestroyed()) listener({ isMaximized: win.isMaximized() }) }
        win.on('maximize', update)
        win.on('unmaximize', update)
        return { ok: true, data: () => {
          win.removeListener('maximize', update)
          win.removeListener('unmaximize', update)
        } }
      },
    },
  }
}
