import { decodeCli, encodeCli, pathKey } from '../platform/paths'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { ErrorCode, isId, type EndpointHealth, type EndpointView, type ModelEndpoint } from '@shared/contracts'
import { invalidate } from '../conversations/run-state'
import { check, parse, revision, sha256 } from './errors'
import type { YxinStore } from './store'

const health = z.strictObject({
  endpointId: z.string().refine(isId), configRev: z.int().positive(),
  checkedAt: z.int().nonnegative(), version: z.string().max(128).nullable(),
  cli: z.enum(['unknown', 'missing', 'present', 'unsupported']),
  auth: z.enum(['unknown', 'required', 'verified']), protocol: z.enum(['unknown', 'ok', 'failed']),
  capabilities: z.array(z.enum(['stream', 'cancel', 'resume', 'read', 'write', 'image'])),
  probeIssue: z.enum(['timeout', 'unsafe_executable', 'handshake_failed', 'NOT_INSTALLED', 'AUTH_REQUIRED']).exactOptional(),
})

/** Only trusted, explicit user checks may supply a resolved CLI path and probe evidence. */
export class EndpointStore {
  constructor(private readonly s: YxinStore) {}

  endpoint(id: string) {
    const row = this.s.one<ModelEndpoint>("SELECT * FROM endpoints WHERE id=? AND provider IN ('codex','antigravity','claude-code')", id)
    if (process.platform === 'win32' && row.cliPath) {
      try { row.cliPath = decodeCli(row.cliPath) } catch { row.cliPath = null }
    }
    return row
  }

  evidence(id: string, configRev: number) {
    return this.s.get<{ scopeHash: string | null; billingSource: 'unknown' }>(
      'SELECT scope_hash,billing_source FROM endpoint_evidence WHERE endpoint_id=? AND config_rev=?', id, configRev)
  }

  matchesScope(id: string, configRev: number, scope: string | null) {
    return this.evidence(id, configRev)?.scopeHash === (scope === null ? null : sha256(scope))
  }

  configure(id: string, expectedConfigRev: number, path: string | null, accountChanged = false, scope?: string | null) {
    return this.s.write(() => {
      const old = this.endpoint(id)
      revision(expectedConfigRev, old.configRev)
      check(path === null || (process.platform === 'win32' ? path.length > 0 : isAbsolute(path)))
      let stored = path
      if (path && process.platform === 'win32') {
        try { stored = encodeCli(path) } catch { check(false, ErrorCode.UNSAFE_PATH) }
      }
      const rotated = scope !== undefined && path !== null &&
        (scope === null || !this.matchesScope(id, old.configRev, scope))
      const same = path && old.cliPath ? pathKey(path) === pathKey(old.cliPath) : path === old.cliPath
      if (!same || accountChanged || rotated) {
        this.s.run('UPDATE endpoints SET cli_path=?,config_rev=config_rev+1,rev=rev+1 WHERE id=? AND rev=?', stored, id, old.rev)
        for (const { contactId } of this.s.all<{ contactId: string }>(
          'SELECT id contact_id FROM contacts WHERE endpoint_id=? AND archived_at IS NULL', id)) {
          invalidate(this.s, { contactId })
        }
        this.s.effects.directory = true
      }
      const current = this.endpoint(id)
      if (scope !== undefined) this.s.run(`INSERT INTO endpoint_evidence(endpoint_id,config_rev,scope_hash)
        VALUES(?,?,?) ON CONFLICT DO NOTHING`, id, current.configRev, scope === null ? null : sha256(scope))
      return current
    })
  }

  cached(endpoint: EndpointView): EndpointHealth {
    const row = this.s.get<Omit<EndpointHealth, 'capabilities'> & { capabilities: string }>(
      'SELECT * FROM endpoint_health WHERE endpoint_id=? AND config_rev=?', endpoint.id, endpoint.configRev)
    const issue = row && this.s.get<{ probeIssue: string | null }>(
      'SELECT probe_issue FROM endpoint_evidence WHERE endpoint_id=? AND config_rev=?', endpoint.id, endpoint.configRev)?.probeIssue
    const extra = issue ? { probeIssue: issue === 'PROBE_TIMEOUT' ? 'timeout' : issue } : {}
    return row ? parse(health, { ...row, ...extra, capabilities: JSON.parse(row.capabilities) }) :
      { endpointId: endpoint.id, configRev: endpoint.configRev, checkedAt: null, version: null,
        cli: 'unknown', auth: 'unknown', protocol: 'unknown', capabilities: [] }
  }

  record(input: EndpointHealth) {
    return this.s.write(() => {
      const h = parse(health, input)
      const endpoint = this.endpoint(h.endpointId)
      revision(h.configRev, endpoint.configRev)
      check(endpoint.cliPath || h.cli !== 'present', ErrorCode.ENDPOINT_UNAVAILABLE)
      const stored = this.s.run(`INSERT INTO endpoint_health VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(endpoint_id,config_rev) DO UPDATE SET checked_at=excluded.checked_at,version=excluded.version,
        cli=excluded.cli,auth=excluded.auth,protocol=excluded.protocol,capabilities=excluded.capabilities
        WHERE excluded.checked_at>endpoint_health.checked_at`,
      h.endpointId, h.configRev, h.checkedAt, h.version, h.cli, h.auth, h.protocol, JSON.stringify(h.capabilities))
      if (stored) {
        // Only the winning health update may replace or clear the diagnosis.
        const issue = h.probeIssue === 'timeout' ? ErrorCode.PROBE_TIMEOUT :
          h.probeIssue ?? (h.auth === 'required' ? 'AUTH_REQUIRED' : null)
        this.s.run(`INSERT INTO endpoint_evidence(endpoint_id,config_rev,probe_issue) VALUES(?,?,?)
          ON CONFLICT(endpoint_id,config_rev) DO UPDATE SET probe_issue=excluded.probe_issue`,
        h.endpointId, h.configRev, issue)
        this.s.effects.directory = true
      }
      return this.cached(endpoint)
    })
  }
}
