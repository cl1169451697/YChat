import type { ApiV2 } from '@shared/contracts'
import { MockYxinClient, type MockScenario } from './mock-yxin-client'

export type YxinClient = ApiV2

let cachedMockClient: MockYxinClient | null = null
let cachedScenario: MockScenario | null = null

function parseMockQuery(): { forced: boolean; scenario: MockScenario } {
  if (typeof window === 'undefined' || !window.location?.search) {
    return { forced: false, scenario: 'default' }
  }
  const params = new URLSearchParams(window.location.search)
  const mockParam = params.get('mock')
  const forced = mockParam === '1'
  const rawScenario = params.get('scenario')
  const scenario: MockScenario =
    rawScenario === 'unlogged' || rawScenario === 'empty' ? rawScenario : 'default'
  return { forced, scenario }
}

export function getOrCreateMockClient(scenario?: MockScenario): MockYxinClient {
  const targetScenario = scenario ?? parseMockQuery().scenario
  if (!cachedMockClient || cachedScenario !== targetScenario) {
    cachedMockClient = new MockYxinClient({ scenario: targetScenario })
    cachedScenario = targetScenario
  }
  return cachedMockClient
}

/**
 * Resolves the active Yxin client:
 * - Injected fixture takes priority (used in tests and custom mounts).
 * - Live Electron preload (`window.yxin`) is used whenever present unless `?mock=1` is explicitly requested.
 * - Browser fixtures require an explicit ?mock=1.
 */
export function getYxinClient(injected?: YxinClient): YxinClient {
  if (injected) return injected
  if (typeof window === 'undefined') throw new Error('Y信连接不可用')
  const { forced, scenario } = parseMockQuery()
  if (!forced && window.yxin) {
    return window.yxin
  }
  if (!forced) throw new Error('Y信连接不可用')
  return getOrCreateMockClient(scenario)
}

export function asMockYxinClient(client: YxinClient): MockYxinClient | null {
  return client instanceof MockYxinClient ? client : null
}
