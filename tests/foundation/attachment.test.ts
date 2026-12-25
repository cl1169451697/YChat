import { expect, it, vi } from 'vitest'
import type { Session, WebContents } from 'electron'
import { attachmentUrl, parseAttachmentUrl, type AttachmentTicket } from '@shared/contracts'
import { attachmentResponse, installProtocols, UI_URL } from '@main/ipc/protocols'

const id = '9b7d1000-bffa-4000-8000-abcdef123456'
const full = 'yxin-asset://attachment/'
const thumb = 'yxin-asset://attachment-thumb/'
const bytes = Uint8Array.from(Buffer.from('89504e470d0a1a0a01', 'hex'))

it('round trips only raw UUIDs on separate full and thumbnail hosts', () => {
  for (const [variant, prefix] of [['thumb', thumb], ['full', full]] as const) {
    expect(attachmentUrl(id, variant)).toBe(prefix + id)
    expect(parseAttachmentUrl(prefix + id)).toEqual({ previewId: id, variant })
  }
  // @ts-expect-error text has no asset URL
  expect(() => attachmentUrl(id, 'text')).toThrow()
  for (const input of [undefined, null, {}, 1, new URL(full + id), 'file:///tmp/x', '/tmp/x']) {
    expect(parseAttachmentUrl(input)).toBeNull()
  }
})

it.each(['', '.', '..', '..%2f', '%2e%2e/' + id, '../' + id, id + '/..', 'x/../' + id, '/tmp/file',
  'C:\\a', id.toUpperCase(), id.slice(1), id + '/', id + '\n', id + '\0', id + '?q',
  id + '#x', id + ' ', ' ' + id, '%39' + id.slice(1), id + '%2F', id + '\\', id.replace('b', 'g'),
  id.replace('-', '－'), 'file:///tmp/file'])('rejects invalid tickets %j for both hosts', raw => {
  for (const variant of ['thumb', 'full'] as const) {
    expect(() => attachmentUrl(raw, variant)).toThrow()
    expect(parseAttachmentUrl((variant === 'thumb' ? thumb : full) + raw)).toBeNull()
  }
})

it('rejects noncanonical hosts, scheme, credentials, ports and pre-normalization variants', () => {
  for (const host of ['attachment', 'attachment-thumb']) {
    for (const prefix of ['https://' + host + '/', 'file://' + host + '/', 'YXIN-ASSET://' + host + '/',
      'yxin-asset:/' + host + '/', 'yxin-asset://' + host.toUpperCase() + '/', 'yxin-asset://' + host + ':443/',
      'yxin-asset://user@' + host + '/', 'yxin-asset://' + host + '@evil/', 'yxin-asset://' + host + '.evil/',
      'yxin-asset://' + host + '//', 'yxin-asset://' + host + '/a/../', 'yxin-asset://avatar/']) {
      expect(parseAttachmentUrl(prefix + id)).toBeNull()
    }
  }
})

it('fails closed for expired, wrong-variant, absent or mismatched credentials and resolver errors', async () => {
  const request = { method: 'GET', url: full + id }
  expect(attachmentResponse(request).status).toBe(404)
  const valid = { previewId: id, variant: 'full' as const, bytes, expiresAt: Date.now() + 30000 }
  for (const value of [null, { ...valid, variant: 'thumb' as const }, { ...valid, expiresAt: Date.now() - 1 },
    { ...valid, previewId: 'wrong' }, { ...valid, bytes: new Uint8Array(12) }, { ...valid, expiresAt: Infinity }]) {
    expect(attachmentResponse(request, { resolveAttachment: () => value }).status).toBe(404)
  }
  const resolver = vi.fn(() => valid)
  const page = { resolveAttachment: resolver }
  expect(attachmentResponse({ ...request, method: 'POST' }, page).status).toBe(404)
  expect(attachmentResponse({ ...request, url: full + '../' + id }, page).status).toBe(404)
  expect(resolver).not.toHaveBeenCalled()
  const response = attachmentResponse(request, page)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  resolver.mockImplementation(() => { throw Error('private path') })
  expect(attachmentResponse(request, page).status).toBe(404)
})

it('gates both Electron entry points on the main frame and dispatches without avatar fallback', () => {
  let gate!: (details: unknown, done: (result: { cancel: boolean }) => void) => void
  let handler!: (request: { url: string; method: string }) => Response
  const session = {
    webRequest: { onBeforeRequest: (check: typeof gate) => { gate = check } },
    protocol: { handle: (scheme: string, fn: typeof handler) => { if (scheme === 'yxin-asset') handler = fn } },
  } as unknown as Session
  const frame = { url: UI_URL, origin: 'yxin-app://ui', detached: false }
  const web = { mainFrame: frame, isDestroyed: () => false, id: 1 } as unknown as WebContents
  const resolveAvatar = vi.fn(() => ({ bytes }))
  const resolveAttachment = vi.fn((ticket: AttachmentTicket) => ({ ...ticket, bytes, expiresAt: Date.now() + 1000 }))
  installProtocols(session, () => ({ web, url: UI_URL, resolveAvatar, resolveAttachment }))
  const request = { url: thumb + id, method: 'GET' }
  const details = { ...request, frame, webContentsId: 1, resourceType: 'image' }
  const done = vi.fn()
  gate(details, done)
  expect(done).toHaveBeenLastCalledWith({ cancel: false })
  for (const extra of [{ method: 'POST' }, { frame: { ...frame } }, { webContentsId: 2 }, { url: thumb + '../' + id },
    { resourceType: 'xhr' }, { resourceType: 'mainFrame' }]) {
    gate({ ...details, ...extra }, done)
    expect(done).toHaveBeenLastCalledWith({ cancel: true })
  }
  expect(handler(request).status).toBe(200)
  expect(resolveAttachment).toHaveBeenCalledWith({ variant: 'thumb', previewId: id })
  frame.detached = true
  expect(handler(request).status).toBe(404)
  expect(resolveAvatar).not.toHaveBeenCalled()
})
