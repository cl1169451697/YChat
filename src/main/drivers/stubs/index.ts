import type { Engine, Provider } from '@shared/contracts'
import type { AgentDriver } from '../base'
import { DriverError } from '../errors'

const unavailable = async (): Promise<never> => { throw new DriverError('DRIVER_UNAVAILABLE') }

export function disabledDriver(provider: Exclude<Provider, Engine>): AgentDriver & { provider: string } {
  return { provider, billingSource: 'unknown', capabilities: [], inspect: unavailable, probe: unavailable, open: unavailable, send: unavailable, sendV2: unavailable,
    cancel: unavailable, close: unavailable }
}
