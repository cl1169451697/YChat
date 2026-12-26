import type { ApiV3, Platform } from '@shared/contracts'
import { MockYxinClient, type MockScenario } from './mock-yxin-client'

export type YxinClient = ApiV3

let cachedMockClient: MockYxinClient | null = null
let cachedKey: string | null = null

export function parseMockQuery(): {
  forced: boolean
  scenario: MockScenario
  platform: Platform
} {
  if (typeof window === 'undefined' || !window.location?.search) {
    return { forced: false, scenario: 'default', platform: 'darwin' }
  }
  const params = new URLSearchParams(window.location.search)
  const forced = params.get('mock') === '1'
  const rawScenario = params.get('scenario')
  const scenario: MockScenario =
    rawScenario === 'unlogged' ||
    rawScenario === 'empty' ||
    rawScenario === 'onboarding' ||
    rawScenario === 'onboarding-empty' ||
    rawScenario === 'long'
      ? rawScenario
      : 'default'
  const rawPlatform = params.get('platform')
  const platform: Platform =
    rawPlatform === 'win32' || rawPlatform === 'linux' || rawPlatform === 'darwin'
      ? rawPlatform
      : 'darwin'
  return { forced, scenario, platform }
}

export function getOrCreateMockClient(
  scenario?: MockScenario,
  platform?: Platform,
): MockYxinClient {
  const parsed = parseMockQuery()
  const targetScenario = scenario ?? parsed.scenario
  const targetPlatform = platform ?? parsed.platform
  const key = `${targetScenario}:${targetPlatform}`
  if (!cachedMockClient || cachedKey !== key) {
    cachedMockClient = new MockYxinClient({
      scenario: targetScenario,
      platform: targetPlatform,
    })
    cachedKey = key
  }
  return cachedMockClient
}

/**
 * Resolves the active Yxin client:
 * - Injected fixture takes priority (used in tests and custom mounts).
 * - Live Electron preload (`window.yxin`) is used whenever present unless `?mock=1` is explicitly requested.
 * - MockYxinClient activates only on `?mock=1` or in a browser environment without `window.yxin`.
 */
export function getYxinClient(injected?: YxinClient): YxinClient {
  if (injected) return injected
  if (typeof window === 'undefined') throw new Error('Y信连接不可用')
  const { forced, scenario, platform } = parseMockQuery()
  if (!forced && window.yxin) {
    return window.yxin
  }
  return getOrCreateMockClient(scenario, platform)
}

export function asMockYxinClient(client: YxinClient): MockYxinClient | null {
  return client instanceof MockYxinClient ? client : null
}
