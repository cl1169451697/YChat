import { lstatSync } from 'node:fs'
import { ENGINE_COMMAND, ErrorCode, type EndpointHealth, type Engine, type ModelEndpoint, type Result, type Scan } from '@shared/contracts'
import { probeCandidate } from '../drivers/health'
import { executable } from '../drivers/process'
import { windowsCandidates, windowsExecutable } from './cli'

export { selectDataRoot } from './roots'
export { privateAcl } from './windows'

// Onboarding must not run a CLI, invoke interactive login or refresh credentials.
// Bind the actual rows (including migrated IDs) at composition time.
export function createDetectCli(read: () => readonly ModelEndpoint[]) {
  return async function detectCli(signal: AbortSignal): Promise<Result<Scan>> {
    const items: EndpointHealth[] = []
    try {
      const rows = read()
      for (const engine of Object.keys(ENGINE_COMMAND) as Engine[]) {
        signal.throwIfAborted()
        const row = rows.find(e => e.provider === engine && e.model === 'default')
        if (!row) throw Error()
        const item: EndpointHealth = { endpointId:row.id, configRev:row.configRev, checkedAt:Date.now(),
          cli:'missing', version:null, auth:'unknown', protocol:'unknown', capabilities:[] }
        const paths = process.platform === 'win32' ? windowsCandidates(engine) : [probeCandidate(engine)]
        for (const path of paths) {
          if (!path) continue
          try {
            if (!lstatSync(path,{throwIfNoEntry:false})) continue
            if (process.platform === 'win32') windowsExecutable(path,engine,false)
            else executable(path,engine)
            item.cli = 'present'
            delete item.probeIssue
            break
          } catch { item.cli = 'unknown'; item.probeIssue = 'unsafe_executable' }
        }
        if (item.cli === 'missing') item.probeIssue = 'NOT_INSTALLED'
        items.push(item)
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      signal.throwIfAborted()
      return { ok:true, data:{ status:'done', items } }
    } catch {
      return { ok:false, error:{ code:signal.aborted ? ErrorCode.STALE_GENERATION : ErrorCode.ENDPOINT_UNAVAILABLE,
        message:'未完成本机检测。', retryable:false } }
    }
  }
}
