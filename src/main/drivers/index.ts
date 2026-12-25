import type { Engine, Provider } from '@shared/contracts'
import { AntigravityDriver } from './antigravity'
import { intersection, type AgentDriver, type Capability, type DriverOptions } from './base'
import { ClaudeCodeDriver } from './claude'
import { CodexDriver } from './codex'
import { DriverError } from './errors'

export * from './base'
export * from './errors'
export * from './health'
export * from './transport'
export * from './codex'
export * from './claude'
export * from './attachments'
export * from './antigravity'
export * from './stubs'

export class StructuredDriverRegistry {
  private readonly enabled = new Map<Engine, readonly Capability[]>()
  constructor() {
    // Declared ceilings only. A handshake and a matching per-run grant are
    // both required, and create() still rejects an unmounted transport.
    for (const engine of ['codex', 'antigravity', 'claude-code'] as const)
      this.enabled.set(engine, ['stream', 'cancel', 'read', 'write', 'resume', 'image'])
  }

  disable(engine: Engine) { this.enabled.delete(engine) }

  capabilities(engine: Provider, handshake: readonly Capability[], grant: readonly Capability[]) {
    const declared = this.enabled.get(engine as Engine)
    if (!declared) throw new DriverError('DRIVER_UNAVAILABLE')
    return intersection(declared, handshake, grant)
  }

  create(options: DriverOptions): AgentDriver {
    const { provider } = options.endpoint
    const declared = this.enabled.get(provider as Engine)
    if (!declared) throw new DriverError('DRIVER_UNAVAILABLE')
    const config = { ...options, authorize: (...args: Parameters<DriverOptions['authorize']>) =>
      this.enabled.has(provider as Engine) ? options.authorize(...args) : null }
    if (provider === 'claude-code') return new ClaudeCodeDriver(config, declared)
    if (provider === 'codex') return new CodexDriver(config, declared)
    if (provider === 'antigravity') return new AntigravityDriver(config, declared)
    throw new DriverError('DRIVER_UNAVAILABLE')
  }
}
