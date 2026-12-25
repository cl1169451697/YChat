import { UI_URL } from './protocols'

type WindowSource = {
  readonly mainFrame: { url: string; origin: string; detached: boolean }
  isDestroyed(): boolean
}

type FrameDetails = { isMainFrame: boolean; requestingUrl?: string; embeddingOrigin?: string; securityOrigin?: string }

// Electron separates preflight from the actual request. Bind both to the
// same current top-level document as IPC, including its exact dev port.
export function allowClipboardWrite(
  page: { web: WindowSource; url: string } | undefined,
  web: WindowSource | null, permission: string, details: FrameDetails, requestingOrigin?: string,
) {
  if (permission !== 'clipboard-sanitized-write' && permission !== 'clipboard-write') return false
  if (!page || web !== page.web || web.isDestroyed() || !details.isMainFrame || details.embeddingOrigin) return false
  if (page.url !== UI_URL && !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(page.url)) return false
  const frame = web.mainFrame
  const origin = page.url === UI_URL ? 'yxin-app://ui' : page.url.slice(0, -1)
  if (frame.detached || frame.url !== page.url || frame.origin !== origin) return false
  const trusted = (value: string) => value === origin || value === origin + '/'
  return (requestingOrigin === undefined || trusted(requestingOrigin)) &&
    (details.securityOrigin === undefined || trusted(details.securityOrigin)) &&
    (details.requestingUrl === page.url || details.requestingUrl === undefined && requestingOrigin !== undefined)
}
