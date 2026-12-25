import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { AVATAR_SCHEME, parseAttachmentUrl, parseAvatarUrl, type AttachmentTicket } from '@shared/contracts'
import type { Session, WebContents } from 'electron'

export const APP_SCHEME = 'yxin-app'
export const UI_URL = 'yxin-app://ui/index.html'

const csp = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' yxin-asset:",
].join('; ')
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2',
}
const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }
const missing = () => new Response(null, { status: 404, headers })

async function uiResponse(request: Request): Promise<Response> {
  if (request.method !== 'GET') return missing()
  const asset = /^yxin-app:\/\/ui\/(assets\/[\w-]+\.(?:js|css|png|woff2))$/.exec(request.url)
  const file = request.url === UI_URL ? 'index.html' : asset?.[1]
  if (!file) return missing()
  const contentType = mime[extname(file)]
  if (!contentType) return missing()
  try {
    const body = await readFile(join(__dirname, '../renderer', file))
    return new Response(body, { headers: {
      ...headers, 'Content-Security-Policy': csp, 'Content-Type': contentType,
    } })
  } catch {
    return missing()
  }
}

type Image = { bytes: Uint8Array }
type TrustedPage = {
  web: WebContents
  url: string
  resolveAvatar(id: string): Image | null
  // Bound to this window's live store. Recheck session, epoch, chat, origin,
  // revocation and digest on every lookup. Never resolve a URL to a path.
  resolveAttachment(ticket: AttachmentTicket): (Image & AttachmentTicket & { expiresAt: number }) | null
}

function live(page: TrustedPage | undefined): page is TrustedPage {
  if (!page || page.web.isDestroyed()) return false
  const frame = page.web.mainFrame
  return !frame.detached && frame.url === page.url &&
    (page.url === UI_URL ? frame.origin === 'yxin-app://ui'
      : /^http:\/\/127\.0\.0\.1:\d+\/$/.test(page.url) && frame.origin === page.url.slice(0, -1))
}

export function attachmentResponse(request: Pick<Request, 'method' | 'url'>, page?: Pick<TrustedPage, 'resolveAttachment'>) {
  const ticket = parseAttachmentUrl(request.url)
  if (!ticket || request.method !== 'GET') return missing()
  try {
    const image = page?.resolveAttachment(ticket)
    const now = Date.now()
    if (!image || image.variant !== ticket.variant || image.previewId !== ticket.previewId ||
        !Number.isSafeInteger(image.expiresAt) || image.expiresAt <= now || image.expiresAt > now + 60_000 ||
        image.bytes.length > 524288 || image.bytes.length < 9 ||
        !Buffer.from(image.bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return missing()
    return new Response(new Uint8Array(image.bytes), { headers: { ...headers, 'Content-Type': 'image/png' } })
  } catch { return missing() }
}

export function avatarResponse(request: Pick<Request, 'method' | 'url'>, page?: Pick<TrustedPage, 'resolveAvatar'>) {
  const id = parseAvatarUrl(request.url)
  if (!id || request.method !== 'GET') return new Response(null, { status: 400, headers })
  const image = page?.resolveAvatar(id)
  return image ? new Response(new Uint8Array(image.bytes), { headers: { ...headers, 'Content-Type': 'image/png' } })
    : missing()
}

export function installProtocols(session: Session, current: () => TrustedPage | undefined): void {
  session.protocol.handle(APP_SCHEME, uiResponse)
  // Electron's protocol handler alone lacks a frame ID. Check the initiator
  // before dispatch in this window's private, non-persistent session.
  session.webRequest.onBeforeRequest((details, done) => {
    if (!details.url.toLowerCase().startsWith(AVATAR_SCHEME + ':')) return done({})
    const page = current()
    done({ cancel: !live(page) || page.web.id !== details.webContentsId ||
      details.frame !== page.web.mainFrame || details.resourceType !== 'image' || details.method !== 'GET' ||
      !(parseAvatarUrl(details.url) || parseAttachmentUrl(details.url)) })
  })
  session.protocol.handle(AVATAR_SCHEME, request => {
    const page = current()
    if (!live(page)) return missing()
    if (parseAvatarUrl(request.url)) return avatarResponse(request, page)
    return attachmentResponse(request, page)
  })
}
