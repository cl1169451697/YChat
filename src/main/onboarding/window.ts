import { ErrorCode } from '@shared/contracts'
import { authorized, check, fail } from '../storage/errors'
import type { YxinStore } from '../storage/store'

// One capability per trusted document. Navigation, revocation and disposal
// abort the signal even if the BrowserWindow itself survives.
export interface DataWindow {
  localUser: string
  epoch: () => number
  live: () => boolean
  gesture: () => boolean
  signal: AbortSignal
}

export function windowGuard(s: YxinStore, win: DataWindow) {
  const epoch = win.epoch()
  return (gesture = false) => {
    authorized(win.localUser === s.localUser && win.live() && win.epoch() === epoch && !win.signal.aborted)
    if (gesture) authorized(win.gesture())
  }
}

export async function bounded<T>(parent: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>) {
  authorized(!parent.aborted)
  const controller = new AbortController()
  const abort = () => controller.abort()
  parent.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, ms)
  const { signal } = controller
  try {
    const cancelled = new Promise<never>((_, reject) => signal.addEventListener('abort', () => {
      try {
        authorized(!parent.aborted)
        fail(ErrorCode.PROBE_TIMEOUT, '请求超时。')
      } catch (e) { reject(e) }
    }, { once: true }))
    const data = await Promise.race([work(signal), cancelled])
    check(!signal.aborted, ErrorCode.PROBE_TIMEOUT)
    return data
  } finally {
    clearTimeout(timer)
    parent.removeEventListener('abort', abort)
    abort()
  }
}
