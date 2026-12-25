import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { nativeWindow } from '@main/ipc/native'

vi.mock('electron', () => ({}))

function windowFixture() {
  const web = new EventEmitter()
  const win = Object.assign(new EventEmitter(), {
    webContents: web, isDestroyed: () => false, isFocused: vi.fn(() => true),
  })
  const { gesture } = nativeWindow(win as unknown as BrowserWindow)
  const key = (key: string, type = 'keyDown', isAutoRepeat = false) =>
    web.emit('before-input-event', {}, { key, type, isAutoRepeat })
  const mouse = (button = 'left') => web.emit('before-mouse-event', {}, { type: 'mouseUp', button })
  return { web, win, key, mouse, gesture }
}

it('accepts a single focused primary click or Enter, never replay after blur or navigation', () => {
  const { web, win, mouse, key, gesture } = windowFixture()
  mouse('right')
  expect(gesture()).toBe(false)
  mouse()
  expect(gesture()).toBe(true)
  expect(gesture()).toBe(false)
  key('Enter')
  expect(gesture()).toBe(true)
  key('Enter', 'keyDown', true)
  expect(gesture()).toBe(false)
  mouse()
  win.emit('blur')
  expect(gesture()).toBe(false)
  mouse()
  web.emit('did-start-navigation')
  expect(gesture()).toBe(false)
  win.isFocused.mockReturnValue(false)
  mouse()
  win.isFocused.mockReturnValue(true)
  expect(gesture()).toBe(false)
  mouse()
  win.isFocused.mockReturnValue(false)
  expect(gesture()).toBe(false)
})

it('starts the 1500 ms budget on paired Space release, including a long press', () => {
  vi.useFakeTimers()
  try {
    const { win, key, gesture } = windowFixture()
    key(' ', 'keyUp')
    expect(gesture()).toBe(false)
    key(' ')
    expect(gesture()).toBe(false)
    vi.advanceTimersByTime(3000)
    key(' ', 'keyUp')
    expect(gesture()).toBe(true)
    expect(gesture()).toBe(false)
    key(' ')
    win.emit('blur')
    key(' ', 'keyUp')
    expect(gesture()).toBe(false)
    key('Enter')
    vi.advanceTimersByTime(1500)
    expect(gesture()).toBe(false)
  } finally { vi.useRealTimers() }
})

it('allows only three distinct probes per click and no mixed action', () => {
  const { mouse, gesture } = windowFixture()
  mouse()
  expect(['a', 'b', 'c', 'd'].map(gesture)).toEqual([true, true, true, false])
  mouse()
  expect(gesture('a')).toBe(true)
  expect(gesture('a')).toBe(false)
  mouse()
  expect(gesture('a')).toBe(true)
  expect(gesture()).toBe(false)
})
