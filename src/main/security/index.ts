import { publishBatch } from './batch'
import type { YxinStore } from '../storage/store'
import { ErrorCode, type CodeVersion, type Proposal } from '@shared/contracts'
import { externalChanges, type Lease, requireSafe, withParent, WorkspaceError, WorkspaceLockManager } from '../workspace'
import { ApprovalGate, type BatchScope, type ApprovalToken, type CreateProposal, type WriteScope } from './policy'
import { publish } from './publish'

export * from './policy'
export * from './batch'
export * from './diff'

export type Intent = Readonly<{
  runId: string; generation: number; fence: number; path: string
  baseVersionId: string; beforeAbsent: true; candidateSha256: string
}>
export type Publication = {
  intent: Intent; output: CodeVersion; written: string[]; external: string[]; fingerprint: string
}

// Track A implements these synchronously on the main-process arbitration
// queue. Each callback has its own short transaction. No DB transaction
// spans a dialog, child process or disk scan.
export interface IntentJournal {
  prepare(intent: Intent): void
  applied(publication: Publication): void
  abort(intent: Intent, state: 'aborted' | 'unknown'): void
}

export class RestrictedWriteApplier {
  constructor(private readonly approvals: ApprovalGate, private readonly locks: WorkspaceLockManager,
              private readonly journal?: IntentJournal) {}

  applyBatch(store: YxinStore, scope: BatchScope, proposal: Proposal, lease: Lease) {
    return publishBatch(store, this.approvals, this.locks, scope, proposal, lease)
  }

  apply(scope: WriteScope, proposal: CreateProposal, token: ApprovalToken, lease: Lease): Publication {
    requireSafe(this.journal, ErrorCode.UNAUTHORIZED)
    scope = Object.freeze({ ...scope, workspace: Object.freeze({ ...scope.workspace }) })
    proposal = Object.freeze({ ...proposal })
    const root = this.approvals.consume(token, scope, proposal)
    this.locks.assertWrite(lease, root, scope)
    const intent: Intent = Object.freeze({ runId: scope.runId, generation: scope.generation,
      fence: lease.fence, path: proposal.relativePath, baseVersionId: scope.baseline.id,
      beforeAbsent: true, candidateSha256: token.contentSha256 })
    this.journal.prepare(intent)
    let publishing = false
    try {
      // The durable prepare may have raced a revocation, a new fence, or an
      // external edit. Recheck in the same synchronous critical section.
      this.approvals.revalidate(token, scope, proposal)
      this.locks.assertWrite(lease, root, scope)
      withParent(root, intent.path, (parent, name, fd) => {
        publishing = true
        try {
          publish(parent, name, fd, proposal.content, intent.candidateSha256, root.canonicalPath, scope.baseline)
        } catch (error) {
          // Status 17 is a positively identified no-link outcome.
          if (error instanceof WorkspaceError && error.code === ErrorCode.BASE_CHANGED) publishing = false
          throw error
        }
      })
      const { snapshots } = this.approvals.policy
      const after = snapshots.capture(scope.workspace)
      const output = snapshots.evidence(scope.workspace, after, [intent.path])
      requireSafe(output.files[0]?.sha256 === intent.candidateSha256, ErrorCode.STOP_UNVERIFIED)
      this.locks.assertWrite(lease, root, scope)
      const result: Publication = { intent, output, written: [intent.path],
        external: externalChanges(scope.baseline, after, intent.path), fingerprint: after.fingerprint }
      if (result.external.length) this.locks.block(lease)
      this.journal.applied(result)
      return result
    } catch (error) {
      // Never delete, overwrite, reset or infer success from a file's existence.
      if (publishing) this.locks.block(lease)
      this.journal.abort(intent, publishing ? 'unknown' : 'aborted')
      if (publishing) throw new WorkspaceError(ErrorCode.STOP_UNVERIFIED)
      throw error
    }
  }
}
export * from './rollback'
export * from './services'
