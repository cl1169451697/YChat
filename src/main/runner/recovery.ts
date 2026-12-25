import { advance, logChange, preserved, storedFiles, frozen, hashRows } from '../security'
import { ErrorCode, type Dispatch } from '@shared/contracts'
import { currentRun, type Terminal } from '../conversations/run-state'
import { readCode } from '../router/context'
import { type WorkspaceAccess } from '../ipc/workspaces'
import type { YxinData } from '../storage'
import { externalChanges, type WorkspaceSnapshotService } from '../workspace'
import type { ExitAudit, RunKey } from './index'

// A receipt proves delivery, not shutdown. This private checkpoint is written
// only after the supervisor verified the process group, pipes and background
// work. A missing checkpoint cannot be reconstructed from an old PID or time.
export class ExitProofs {
  constructor(private readonly data: YxinData, private readonly access: WorkspaceAccess,
    private readonly snapshots: WorkspaceSnapshotService) {
    data.store.db.exec(`CREATE TABLE IF NOT EXISTS exit_proofs(
      run_id TEXT PRIMARY KEY REFERENCES runs(id), generation INTEGER NOT NULL,
      requested TEXT NOT NULL CHECK(requested IN ('succeeded','failed','cancelled')),
      delivery TEXT NOT NULL, error TEXT, recorded_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS shutdown_audits(
      run_id TEXT PRIMARY KEY REFERENCES runs(id), generation INTEGER NOT NULL,
      evidence TEXT NOT NULL CHECK(json_valid(evidence))
    ) STRICT`)
  }

  audit(audit: ExitAudit) {
    this.data.store.run(`INSERT INTO shutdown_audits VALUES(?,?,?)
      ON CONFLICT(run_id) DO UPDATE SET evidence=excluded.evidence`,
    audit.runId, audit.generation, JSON.stringify(audit))
  }

  save(audit: ExitAudit, requested: Terminal, error: ErrorCode | null) {
    if (!audit.drained || !audit.backgroundStopped) return
    const s = this.data.store
    s.tx(() => {
      currentRun(s, audit.runId, audit.generation)
      this.audit(audit)
      if (audit.delivery === 'sending') return
      s.run(`INSERT INTO exit_proofs VALUES(?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET
        requested=excluded.requested,error=excluded.error,recorded_at=excluded.recorded_at`,
      audit.runId, audit.generation, requested, audit.delivery, error, s.now())
    })
  }

  // Crash recovery is observational only. In-flight exchanges and all
  // interrupted maintenance stay blocked. Never spend a prior approval.
  recoverChanges() {
    const s = this.data.store
    for (const row of s.all<{ id: string; patchId: string; workspaceId: string }>(
      "SELECT * FROM rollbacks WHERE stage IN ('checking','prepared','applying')")) {
      s.tx(() => s.changeLock(row.workspaceId, () => {
        s.run("UPDATE rollbacks SET stage='blocked',rev=rev+1 WHERE id=?", row.id)
        logChange(s, row.patchId, row.id, 'blocked')
      }))
    }
    for (const row of s.all<{ id: string; stage: string }>(
      "SELECT id,stage FROM diff_summaries WHERE stage NOT IN ('aborted','declined','blocked')")) {
      let next: 'blocked' | 'aborted' | undefined
      if (row.stage === 'proposed') next = 'aborted'
      else if (['prepared','applying','rolling_back'].includes(row.stage)) next = 'blocked'
      else {
        try { preserved(s, row.id) } catch { next = 'blocked' }
      }
      if (next) s.tx(() => {
        advance(s, row.id, row.stage, next)
        logChange(s, row.id, null, next === 'aborted' ? 'refused' : 'blocked')
      })
    }
  }

  // Re-read only. No runner, signals, model, native dialog or write applier.
  recover(key: RunKey) {
    const { store: s, ledger } = this.data
    const proof = s.get<{ requested: Terminal; error: ErrorCode | null; delivery: string }>(
      'SELECT * FROM exit_proofs WHERE run_id=? AND generation=?', key.runId, key.generation)
    const record = s.get<{ evidence: string }>('SELECT evidence FROM shutdown_audits WHERE run_id=? AND generation=?',
      key.runId, key.generation)
    if (!proof || !record || proof.delivery === 'sending' ||
      s.get("SELECT 1 FROM outbox WHERE run_id=? AND stage='unknown' AND receipt IS NULL", key.runId)) return false
    const exit: ExitAudit = JSON.parse(record.evidence)
    if (!exit.drained || !exit.backgroundStopped || exit.delivery !== proof.delivery ||
      proof.requested === 'succeeded' && (exit.code !== 0 || exit.signal !== null)) return false
    const r = currentRun(s, key.runId, key.generation)
    // A stopped run may still have a pre-approval checkpoint if the
    // application crashed immediately after committing the cancellation.
    // Only a separate explicit verification may lift that block.
    if (r.state !== 'reconciling' || r.error === ErrorCode.STOP_UNVERIFIED) return false
    let state = proof.requested
    let error = proof.error
    if (state === 'succeeded' && proof.delivery !== 'acknowledged') return false
    const d = s.one<Dispatch>('SELECT * FROM dispatches WHERE id=?', r.dispatchId)
    if (r.workspaceId) {
      const { workspace } = this.access.bound(r.workspaceId)
      if (workspace.bindingRev !== d.bindingRev) return false
      const after = this.snapshots.capture(workspace)
      const intent = s.get<{ stage: string; path: string; candidateSha256: string; fence: number }>(
        'SELECT * FROM write_intents WHERE run_id=?', r.id)
      const card = s.get<{ id: string; stage: string; fence: number; allFilesHash: string }>(
        'SELECT * FROM diff_summaries WHERE run_id=?', key.runId)
      if (card && !['aborted','declined'].includes(card.stage)) {
        if (intent || card.stage !== 'applied' || card.fence !== r.fence || !r.outputVersionId ||
          exit.code !== 0 || exit.signal !== null || exit.delivery !== 'acknowledged' ||
          !s.get("SELECT 1 FROM publication_checks WHERE run_id=? AND after_hash=? AND external='[]'",
            r.id, after.fingerprint)) return false
        const files = storedFiles(s, card.id)
        const output = readCode(s, r.outputVersionId, d)
        if (!files.length || files.length !== output.files.length ||
          hashRows(files.map(file => frozen(s, file))) !== card.allFilesHash ||
          !files.every((file, i) => file.pos === i && output.files[i]?.path === file.path &&
            output.files[i]?.sha256 === file.afterHash && s.get(
              "SELECT 1 FROM change_log WHERE patch_id=? AND phase='after_step' AND rollback_id IS NULL AND pos=?",
              card.id, i))) return false
        preserved(s, card.id)
        state = 'succeeded'
        error = null
      } else if (intent && intent.stage !== 'aborted') {
        // Matching bytes alone do not attribute a prepared/unknown write.
        if (exit.code !== 0 || exit.signal !== null || proof.delivery !== 'acknowledged' ||
          intent.stage !== 'applied' || intent.fence !== r.fence || d.createPath !== intent.path ||
          !r.outputVersionId || !after.files.some(f => f.path === intent.path && f.sha256 === intent.candidateSha256))
          return false
        const check = s.get<{ baseline: string; afterHash: string; external: string }>(
          'SELECT * FROM publication_checks WHERE run_id=?', r.id)
        if (!check || check.external !== '[]' || check.afterHash !== after.fingerprint) {
          if (check && check.external === '[]') {
            const external = externalChanges(JSON.parse(check.baseline), after, intent.path)
            s.run('UPDATE publication_checks SET external=? WHERE run_id=?', JSON.stringify(external), r.id)
          }
          return false
        }
        const output = readCode(s, r.outputVersionId, d)
        if (output.files.length !== 1 || output.files[0]?.sha256 !== intent.candidateSha256 ||
          output.files[0]?.path !== intent.path) return false
        state = 'succeeded'
        error = null
      } else if (d.mode === 'write' && state === 'succeeded') {
        // Exited while waiting for approval. Never revive the old grant.
        state = 'failed'
        error = ErrorCode.UNAUTHORIZED
      }
    }
    s.tx(() => ledger.settleInTransaction(key, state, error))
    return true
  }
}
