import { AVATAR_SCHEME, isId } from './avatar'
import type { Id, PreviewVariant } from './domain'

export type AttachmentTicket = { variant: PreviewVariant; previewId: Id }
const full = `${AVATAR_SCHEME}://attachment/`
const thumb = `${AVATAR_SCHEME}://attachment-thumb/`

export function attachmentUrl(previewId: Id, variant: PreviewVariant): string {
  if (!isId(previewId) || (variant !== 'full' && variant !== 'thumb')) throw new TypeError('Invalid preview')
  return (variant === 'thumb' ? thumb : full) + previewId
}

// Never decode, trim or normalize. This parses the envelope only, not the grant.
export function parseAttachmentUrl(raw: unknown): AttachmentTicket | null {
  if (typeof raw !== 'string') return null
  const prefix = raw.startsWith(full) ? full : raw.startsWith(thumb) ? thumb : null
  if (!prefix) return null
  const previewId = raw.slice(prefix.length)
  return isId(previewId) ? { previewId, variant: prefix === full ? 'full' : 'thumb' } : null
}
