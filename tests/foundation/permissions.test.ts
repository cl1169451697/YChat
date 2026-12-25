import { expect, it } from 'vitest'
import { allowClipboardWrite } from '@main/ipc/permissions'
import { UI_URL } from '@main/ipc/protocols'

it.each([[UI_URL, 'yxin-app://ui'], ['http://127.0.0.1:5173/', 'http://127.0.0.1:5173']] as const)(
  'only grants clipboard writes to the current top-level %s document', (url, origin) => {
    const web = { mainFrame: { url, origin, detached: false }, isDestroyed: () => false }
    const page = { url, web }
    const details = { isMainFrame: true, requestingUrl: url }
    for (const permission of ['clipboard-write', 'clipboard-sanitized-write']) {
      expect(allowClipboardWrite(page, web, permission, details)).toBe(true)
      expect(allowClipboardWrite(page, web, permission, details, origin)).toBe(true)
      for (const imposter of ['yxin-app://ui.attacker', 'yxin-app://ui@attacker', 'http://127.0.0.1:5174',
        'https://example.org', 'null', 'file://', '']) {
        expect(allowClipboardWrite(page, web, permission, details, imposter)).toBe(false)
        expect(allowClipboardWrite(page, web, permission, { ...details, requestingUrl: imposter })).toBe(false)
        expect(allowClipboardWrite(page, web, permission, { ...details, securityOrigin: imposter }, origin)).toBe(false)
      }
      expect(allowClipboardWrite(page, web, permission, { ...details, isMainFrame: false }, origin)).toBe(false)
      expect(allowClipboardWrite(page, web, permission, { ...details, embeddingOrigin: origin })).toBe(false)
      expect(allowClipboardWrite(page, { ...web }, permission, details)).toBe(false)
      expect(allowClipboardWrite(page, null, permission, details)).toBe(false)
      expect(allowClipboardWrite(undefined, web, permission, details)).toBe(false)
    }
    for (const permission of ['clipboard-read', 'deprecated-sync-clipboard-read', 'camera', 'microphone',
      'media', 'notifications', 'geolocation', 'unknown']) {
      expect(allowClipboardWrite(page, web, permission, details)).toBe(false)
      expect(allowClipboardWrite(page, web, permission, details, origin)).toBe(false)
    }
    web.mainFrame.detached = true
    expect(allowClipboardWrite(page, web, 'clipboard-write', details, origin)).toBe(false)
  })
