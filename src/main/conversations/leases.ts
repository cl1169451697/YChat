import { ErrorCode, type CodeVersion, type Dispatch, type Mode, type Session } from '@shared/contracts'
import { binding, validateCode } from '../router/context'
import { authorized, check, fail, sha256 } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { currentRun, progress } from './run-state'

export interface RunKey { runId: string; generation: number }
export interface Ticket extends RunKey {
  workspaceId: string | null
  mode: Mode
  fence: number | null
}

export type ApiLease = (runId: string, session: Readonly<Session>) => boolean

function ready(s: YxinStore, runId: string, session: Session, mode: Mode, api?: ApiLease) {
  const { endpointId } = session
  if (s.get("SELECT 1 FROM endpoints WHERE id=? AND provider='api'", endpointId)) {
    check(mode === 'read' && session.nativeId === null && s.get(
      'SELECT 1 FROM api_endpoint_settings WHERE endpoint_id=? AND archived_at IS NULL', endpointId),
    ErrorCode.ENDPOINT_UNAVAILABLE)
    authorized(api?.(runId, Object.freeze({ ...session })) === true)
    return
  }
  check(s.get(`SELECT 1 FROM endpoints e JOIN endpoint_health h ON e.id=h.endpoint_id AND h.config_rev=e.config_rev
    WHERE e.id=? AND e.cli_path IS NOT NULL AND h.cli='present' AND h.auth='verified' AND h.protocol='ok'
    AND EXISTS(SELECT 1 FROM json_each(h.capabilities) WHERE value=?)`, endpointId, mode),
  ErrorCode.ENDPOINT_UNAVAILABLE, '请先确认当前端点已就绪并具有本轮权限。')
}

export function guard(s: YxinStore, ticket: Ticket, state: 'starting' | 'running', api?: ApiLease) {
  const r = currentRun(s, ticket.runId, ticket.generation)
  authorized(r.state === state && r.fence === ticket.fence && r.workspaceId === ticket.workspaceId)
  const link = binding(s, r.id, state === 'starting')
  authorized(link.d.mode === ticket.mode)
  ready(s, r.id, link.session, ticket.mode, api)
  if (r.workspaceId) authorized(s.get(`SELECT 1 FROM leases WHERE run_id=? AND status='held'
    AND workspace_id=? AND fence=? AND mode=?`, r.id, r.workspaceId, r.fence, ticket.mode))
  return link
}

export function claim(s: YxinStore, inputId: string, api?: ApiLease) {
  const runs = s.all<RunKey>(`SELECT r.id run_id,r.generation FROM runs r JOIN dispatches d ON r.dispatch_id=d.id
    JOIN outbox o ON o.run_id=r.id WHERE d.input_id=? AND r.state='queued' AND o.stage='ready' ORDER BY d.rowid`, inputId)
  return runs.map(({ runId, generation }): Ticket => {
    const { d, session } = binding(s, runId)
    const { mode, workspaceId } = d
    ready(s, runId, session, mode, api)
    let fence: number | null = null
    if (workspaceId) {
      fence = s.one<{ fence: number }>(`UPDATE workspaces SET next_fence=next_fence+1
        WHERE id=? RETURNING next_fence-1 fence`, workspaceId).fence
      s.run('UPDATE runs SET fence=? WHERE id=?', fence, runId)
      try {
        s.changeLock(workspaceId, () => {
          check(s.run("UPDATE leases SET status='held',fence=?,rev=rev+1 WHERE run_id=? AND status='waiting'", fence, runId))
        })
      } catch (err) {
        if (err instanceof Error && err.message.includes('LOCK_CONFLICT')) {
          fail(ErrorCode.LOCK_CONFLICT, '目录正被占用或有更早的写请求。')
        }
        throw err
      }
    }
    progress(s, currentRun(s, runId, generation), 'starting')
    return { runId, generation, workspaceId, mode, fence }
  })
}

export function freezeCode(s: YxinStore, d: Dispatch, code: CodeVersion) {
  const version = validateCode(code, d)
  const files = JSON.stringify(version.files)
  s.run('INSERT INTO code_versions VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',
    version.id, version.workspaceId, version.bindingRev, files)
  check(s.get('SELECT 1 FROM code_versions WHERE id=? AND workspace_id=? AND binding_rev=? AND files=?',
    version.id, version.workspaceId, version.bindingRev, files), ErrorCode.BASE_CHANGED, '代码版本已变化。')
}

export type WriteTicket = Ticket & { mode: 'write'; workspaceId: string; fence: number }
export type Intent = { path: string; candidateSha256: string; baseVersionId: string }
export type WriteOutcome = 'unknown' | 'aborted' | CodeVersion

function intent(s: YxinStore, key: RunKey) {
  return s.get<Intent & { stage: string }>('SELECT path,candidate_sha256,base_version_id,stage FROM write_intents WHERE run_id=?',
    key.runId)
}

export function recordOutcome(s: YxinStore, key: RunKey, outcome: WriteOutcome) {
  const prior = intent(s, key)
  authorized(prior && ['prepared', 'unknown'].includes(prior.stage))
  const r = currentRun(s, key.runId, key.generation)
  if (typeof outcome !== 'string') {
    const d = s.one<Dispatch>('SELECT * FROM dispatches WHERE id=?', r.dispatchId)
    check(outcome.files.length === 1 && outcome.files[0]?.path === prior.path &&
      outcome.files[0].sha256 === prior.candidateSha256, ErrorCode.BASE_CHANGED, '写入结果待核实。')
    freezeCode(s, d, outcome)
    s.run('UPDATE runs SET output_version_id=?,rev=rev+1 WHERE id=?', outcome.id, key.runId)
  }
  s.run('UPDATE write_intents SET stage=?,rev=rev+1 WHERE run_id=?',
    typeof outcome === 'string' ? outcome : 'applied', key.runId)
  if (outcome === 'unknown' && r.state === 'running') progress(s, r, 'reconciling', ErrorCode.BASE_CHANGED)
}

/** The supervisor supplies verified physical identity, permission, baseline
 * and before-absence evidence. No file paths here are resolved into the project. */
export class WriteIntents {
  constructor(private readonly s: YxinStore) {}

  prepare(ticket: WriteTicket, candidate: string) {
    return this.s.write(() => this.prepareInTransaction(ticket, candidate))
  }

  prepareInTransaction(ticket: WriteTicket, candidate: string, baseline?: CodeVersion) {
    const s = this.s
    const { d } = guard(s, ticket, 'running')
    authorized(d.mode === 'write' && d.createPath && !intent(s, ticket))
    // A quote can pin older source material. The write preimage always
    // belongs to the current physical snapshot under this writer's fence.
    if (baseline) freezeCode(s, d, baseline)
    const base = baseline ? { versionId: baseline.id, files: JSON.stringify(baseline.files) } :
      s.one<{ versionId: string; files: string }>(`SELECT b.version_id,c.files FROM batch_evidence b
      JOIN code_versions c ON c.id=b.version_id WHERE b.input_id=?`, d.inputId)
    check(!(JSON.parse(base.files) as CodeVersion['files']).some(f => f.path === d.createPath), ErrorCode.BASE_CHANGED)
    const candidateSha256 = sha256(candidate)
    s.run(`INSERT INTO write_intents(run_id,fence,path,base_version_id,before_absent,candidate_sha256,stage)
      VALUES(?,?,?,?,1,?,'prepared')`, ticket.runId, ticket.fence, d.createPath, base.versionId, candidateSha256)
    return { path: d.createPath, baseVersionId: base.versionId, candidateSha256 }
  }

  // Serialize the final guarded, no-overwrite operation with cancellation.
  // No SQLite transaction spans the external publisher.
  publish(ticket: WriteTicket, publishOnce: (evidence: Intent) => Promise<WriteOutcome>) {
    const s = this.s
    return s.enqueue(async () => {
      const prior = s.tx(() => {
        guard(s, ticket, 'running')
        const prior = intent(s, ticket)
        authorized(prior?.stage === 'prepared')
        return prior
      })
      let outcome: WriteOutcome = 'unknown'
      try {
        outcome = await publishOnce(prior)
        s.tx(() => recordOutcome(s, ticket, outcome))
      } catch {
        s.tx(() => recordOutcome(s, ticket, 'unknown'))
        fail(ErrorCode.BASE_CHANGED, '写入结果待核实，禁止重复发布。')
      }
      return outcome
    })
  }

  /** Observation only. Never republishes a file after restart or uncertainty. */
  reconcile(key: RunKey, evidence: WriteOutcome) {
    return this.s.write(() => {
      const run = currentRun(this.s, key.runId, key.generation)
      authorized(run.state === 'reconciling' || run.state === 'stopping')
      recordOutcome(this.s, key, evidence)
    })
  }
}
