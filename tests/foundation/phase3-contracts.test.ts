import { extendServices } from '@main/ipc/phase3'
import { fixture, ok } from '../main/data-router/fixture'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { expect, expectTypeOf, it, vi } from 'vitest'
import {
  API_PRESETS, ENGINE_COMMAND, HISTORY_PAGE_SIZE, type ApiV3, type ApiView, type BillingKind, type Platform,
} from '@shared/contracts'
import { request } from '@main/ipc/requests'
import { createStubServices } from '@main/ipc/services'
import { desktopPlatform, windowChrome, windowServices } from '@main/window/chrome'

const id = randomUUID()
const draft = {
  label: '测试', model: 'vendor/model', access: 'https-key', apiPreset: 'custom',
  apiProtocol: 'openai-compatible', apiBase: 'https://api.example.org/v1',
  secret: { op: 'replace', key: randomUUID() },
}
const keep = { ...draft, secret: { op: 'keep' } }
const local = {
  ...draft, ...API_PRESETS.ollama, access: 'loopback-none', apiPreset: 'ollama', secret: { op: 'none' },
}

it('freezes the three CLI providers, seven presets, billing labels and single-direction secret type', () => {
  expect(Object.keys(ENGINE_COMMAND)).toEqual(['codex', 'antigravity', 'claude-code'])
  expect(Object.keys(API_PRESETS)).toHaveLength(7)
  expectTypeOf<BillingKind>().toEqualTypeOf<'local_subscription' | 'api_payg' | 'local_model'>()
  expectTypeOf<ApiView>().not.toHaveProperty('secret')
  expectTypeOf<ApiView>().not.toHaveProperty('credentialRef')
  expectTypeOf<ApiV3>().not.toHaveProperty('invoke')
  expectTypeOf<ApiV3['window']>().not.toHaveProperty('send')
  for (const [apiPreset, defaults] of Object.entries(API_PRESETS)) {
    const value = apiPreset === 'ollama' ? local : apiPreset === 'custom' ? draft : { ...draft, ...defaults, apiPreset }
    expect(request.applyApi.safeParse({ op: 'create', expectedRev: 0, value }).success).toBe(true)
  }
})

it('distinguishes create, saved, edit and custom native Gemini drafts', () => {
  expect(request.testApi.safeParse({ draft }).success).toBe(true)
  expect(request.testApi.safeParse({ draft: keep, existingEndpointId: id, configRev: 1 }).success).toBe(true)
  expect(request.testApi.safeParse({ endpointId: id, configRev: 1 }).success).toBe(true)
  expect(request.testApi.safeParse({ draft: { ...draft, apiProtocol: 'gemini', model: 'mock' } }).success).toBe(true)
  expect(request.applyApi.safeParse({ op: 'update', expectedRev: 1, id, value: keep }).success).toBe(true)
})

it.each([
  keep, { ...local, secret: draft.secret }, { ...draft, secret: local.secret },
  { ...draft, secret: { op: 'replace', key: 'tiny' } }, { ...draft, label: draft.secret.key },
  { ...draft, apiPreset: 'openai' }, { ...draft, apiProtocol: 'gemini' },
  { ...draft, label: 'a'.repeat(65) }, { ...draft, model: 'a'.repeat(129) },
  { ...draft, apiBase: 'http://example.org' }, { ...draft, apiBase: 'https://example.org/../v1' },
  { ...draft, apiBase: 'https://127.0.0.1' }, { ...local, apiBase: 'http://localhost' },
  { ...local, apiBase: 'http://127.1:1234' }, { ...draft, apiBase: 'https://example.org/v1?q=x' },
  { ...draft, apiBase: 'https://user@example.org/v1' }, { ...draft, headers: {} },
])('rejects an invalid create or test draft (%#)', value => {
  expect(request.applyApi.safeParse({ op: 'create', expectedRev: 0, value }).success).toBe(false)
  expect(request.testApi.safeParse({ draft: value }).success).toBe(false)
})

it('never accepts paid probing, implicit deletion, arbitrary CLI commands or mixed test modes', () => {
  for (const other of [{ prompt: 'x' }, { fallback: 'generate' }, { draft }, { method: 'POST' }])
    expect(request.testApi.safeParse({ endpointId: id, configRev: 1, ...other }).success).toBe(false)
  expect(request.testApi.safeParse({ draft: keep, existingEndpointId: id }).success).toBe(false)
  expect(request.applyApi.safeParse({ op: 'delete', id, expectedRev: 1 }).success).toBe(false)
  expect(request.deleteApi.safeParse({ endpointId: id, expectedRev: 1, disposition: 'archive' }).success).toBe(false)
  expect(request.detectCli.safeParse({ command: 'anything' }).success).toBe(false)
  expect(request.complete.safeParse({ mode: 'enter', completedAt: 1 }).success).toBe(false)
})

it('bounds first page, exclusive cursors and reference radii', () => {
  expect(HISTORY_PAGE_SIZE).toBe(50)
  expect(request.snapshot.safeParse({ limit: 50 }).success).toBe(false)
  for (const limit of [1, 50, 100]) expect(request.snapshot.safeParse({ chatId: id, limit }).success).toBe(true)
  for (const limit of [0, 101, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(request.snapshot.safeParse({ chatId: id, limit }).success).toBe(false)
    expect(request.listBefore.safeParse({ chatId: id, beforeMsgSeq: 2, limit }).success).toBe(false)
  }
  expect(request.listBefore.safeParse({ chatId: id, beforeMsgSeq: 0 }).success).toBe(false)
  expect(request.loadAround.safeParse({ chatId: id, targetMsgSeq: 1, radius: 50 }).success).toBe(true)
  expect(request.loadAround.safeParse({ chatId: id, targetMsgSeq: 1, radius: 51 }).success).toBe(false)
})

it('limits macOS traffic lights and the custom frame to their respective platforms', () => {
  expect(windowChrome('darwin')).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 6, y: 12 } })
  expect(windowChrome('win32')).toEqual({ frame: false, autoHideMenuBar: true })
  expect(windowChrome('linux')).toEqual({})
  expect(() => desktopPlatform('freebsd')).toThrow()
})

function setup(platform: Platform) {
  let maximized = false
  const gesture = vi.fn(() => true)
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: vi.fn(() => false), isMaximized: () => maximized, minimize: vi.fn(), close: vi.fn(),
    maximize() { maximized = true; win.emit('maximize') },
    unmaximize() { maximized = false; win.emit('unmaximize') },
  })
  const api = windowServices(createStubServices(), win, gesture, { platform, packaged: true, version: '1' })
  return { api, win, gesture }
}

it('binds controls to the live Windows window and observes external state changes', async () => {
  const { api, win, gesture } = setup('win32')
  const listener = vi.fn()
  const sub = await api.window.onStateChanged(listener)
  if (!sub.ok) throw Error()
  await api.window.toggleMaximize()
  expect(await api.app.info()).toEqual({ ok: true, data: { isMaximized: true, packaged: true, version: '1', platform: 'win32' } })
  await api.window.toggleMaximize()
  win.maximize()
  expect(listener.mock.calls).toEqual([[{ isMaximized: true }], [{ isMaximized: false }], [{ isMaximized: true }]])
  sub.data()
  expect(win.eventNames()).toEqual([])
  gesture.mockReturnValueOnce(false)
  expect((await api.window.close()).ok).toBe(false)
  expect(win.close).not.toHaveBeenCalled()
  await api.window.minimize()
  await api.window.close()
  expect(win.minimize).toHaveBeenCalledOnce()
  expect(win.close).toHaveBeenCalledOnce()
  win.isDestroyed.mockReturnValue(true)
  expect((await api.app.info()).ok).toBe(false)
  expect((await api.window.close()).ok).toBe(false)
  expect((await setup('darwin').api.window.close()).ok).toBe(false)
})

it('projects the latest 50 of 501 messages without truncating the V2 data service', async () => {
  const f = fixture()
  const api = extendServices({ ...createStubServices(), snapshot: f.api.snapshot }, f.s)
  const empty = await ok(api.snapshot({}))
  expect(empty.onboarding.required).toBe(true)
  expect(empty.endpoints.map(e => e.billingKind)).toEqual(Array(3).fill('local_subscription'))
  const chatId = (await f.dm((await f.contact()).id)).id
  f.s.tx(() => {
    f.s.run(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<501)
      INSERT INTO messages SELECT 'm'||n,?,n,'client'||n,'h',NULL,'我',1,'complete',1,NULL FROM nums`, chatId)
    f.s.run('UPDATE conversations SET next_msg_seq=502 WHERE id=?', chatId)
  })
  const current = await ok(api.snapshot({ chatId }))
  expect(current.onboarding.required).toBe(false)
  expect(current.timeline).toMatchObject({
    hasMoreBefore: true, hasMoreAfter: false, oldestLoadedMsgSeq: 452, newestLoadedMsgSeq: 501,
  })
  expect(current.timeline?.messages).toHaveLength(50)
  expect((await ok(api.snapshot({ chatId, limit: 1 }))).timeline?.messages.map(m => m.msgSeq)).toEqual([501])
  expect((await ok(f.api.snapshot({ chatId }))).timeline?.messages).toHaveLength(501)
})
