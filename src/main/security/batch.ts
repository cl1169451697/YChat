import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { ErrorCode, type DiffSummary, type Proposal, type Workspace } from '@shared/contracts'
import { changed } from '../conversations/events'
import { freezeCode, guard, type WriteTicket } from '../conversations/leases'
import { authorized, check } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { changedPaths, requireSafe, sha256, WorkspaceError, type Baseline, type Lease, type WorkspaceIdentity,
  type WorkspaceLockManager, type WorkspaceSnapshotService } from '../workspace'
import { unifiedDiff } from './diff'
import { checkSaved, exchange, readVersion, saveVersion, type Displaced, type Metadata } from './exchange'
import { ReplacementLocked } from './node-exchange'
import { hashRows, modified, normalizeScope, pathKey, validateCreatePath, type ApprovalGate, type BatchScope,
  type CandidateRow } from './policy'
import { materialText } from '../drivers/attachments'

export type FileRow = {
  op: 'create' | 'modify'; path: string; pos: number; beforeId: string | null; beforeHash: string | null
  candidateId: string; candidateHash: string; beforeMeta: string | null; afterMeta: string | null
  afterHash: string | null; added: number; deleted: number
}

export const storedFiles = (s: YxinStore, id: string) =>
  s.all<FileRow>('SELECT * FROM patch_files WHERE patch_id=? ORDER BY pos', id)

export function frozen(s: YxinStore, file: FileRow): CandidateRow {
  validateCreatePath(file.path)
  const before = file.op === 'modify' ? readVersion(s.root, file.beforeId!, file.beforeHash!) : null
  const after = readVersion(s.root, file.candidateId, file.candidateHash)
  authorized((before === null || materialText(before)) && materialText(after))
  return { path: file.path, op: file.op, before, after, expectedBeforeSha256: file.beforeHash,
    afterSha256: file.candidateHash, mode: file.beforeMeta ? JSON.parse(file.beforeMeta).mode : 0o600 }
}

export function diffSummary(s: YxinStore, runId: string): DiffSummary | null {
  const row = s.get<Omit<DiffSummary, 'files' | 'fileCount' | 'added' | 'deleted' | 'canRollback'> & { success: number }>(
    `SELECT d.id,d.run_id,r.generation,d.binding_rev,d.rev,d.stage state,
      (r.state='succeeded' AND r.output_version_id IS NOT NULL) success
      FROM diff_summaries d JOIN runs r ON r.id=d.run_id WHERE d.run_id=?`, runId)
  if (!row) return null
  const { success, ...summary } = row
  let added = 0, deleted = 0
  const files = storedFiles(s, row.id).map(file => {
    try {
      frozen(s, file)
      added += file.added
      deleted += file.deleted
      return { index: file.pos, restricted: false as const, op: file.op, path: file.path,
        added: file.added, deleted: file.deleted }
    } catch { return { index: file.pos, restricted: true as const } }
  })
  return { ...summary, files, added, deleted, fileCount: files.length,
    canRollback: !!success && summary.state === 'applied' && !!files.length && files.every(f => !f.restricted) }
}

export function logChange(s: YxinStore, patchId: string, rollbackId: string | null, phase: string,
                          evidence: object = {}, pos: number | null = null) {
  s.run(`INSERT INTO change_log(patch_id,rollback_id,pos,at,local_user,phase,evidence) VALUES(?,?,?,?,?,?,?)`,
    patchId, rollbackId, pos, s.now(), s.localUser, phase, JSON.stringify(evidence))
}

export function advance(s: YxinStore, id: string, from: string, to: DiffSummary['state']) {
  const { chatId, workspaceId } = s.one<{ chatId: string; workspaceId: string }>(
    'SELECT x.chat_id,d.workspace_id FROM diff_summaries d JOIN run_contexts x ON x.run_id=d.run_id WHERE d.id=?', id)
  s.changeLock(workspaceId, () => {
    check(s.run('UPDATE diff_summaries SET stage=?,rev=rev+1 WHERE id=? AND stage=?', to, id, from),
      ErrorCode.REV_CONFLICT)
  })
  changed(s, chatId, to === 'rolled_back' ? 'rollback' : 'diff')
}

function parentKey(base: Baseline, path: string) {
  const dir = dirname(path)
  const key = dir === '.' ? base.rootKey : base.directories[dir]
  requireSafe(key)
  return key
}

export function preflight(s: YxinStore, root: WorkspaceIdentity, base: Baseline, paths: string[]) {
  for (const path of paths) {
    validateCreatePath(path)
    exchange(root, s.root, path, parentKey(base, path), base.files.find(f => f.path === path) ?? null)
  }
}

type Installation = {
  patchId: string; rollbackId: string | null; fence: number; workspace: Workspace; root: WorkspaceIdentity
  snapshots: WorkspaceSnapshotService; base: Baseline; rows: CandidateRow[]; verify(): void
}
export function preserved(s: YxinStore, patchId: string) {
  const entries = s.all<{ evidence: string }>(
    "SELECT evidence FROM change_log WHERE patch_id=? AND phase='after_step'", patchId)
  for (const entry of entries) {
    const { displaced } = JSON.parse(entry.evidence) as { displaced: Displaced | null }
    if (displaced) checkSaved(s.root, displaced)
  }
}

export function install(s: YxinStore, op: Installation) {
  const { snapshots, workspace, rollbackId, patchId, fence, root } = op
  let base = op.base
  const verify = () => {
    op.verify()
    preserved(s, patchId)
    requireSafe(snapshots.unchanged(workspace, base), ErrorCode.BASE_CHANGED)
  }
  for (const [index, row] of op.rows.entries()) {
    verify()
    const id = randomUUID()
    const { path, mode } = row
    const text = rollbackId ? row.before : row.after
    s.tx(() => logChange(s, patchId, rollbackId, 'before_step', { id, fence }, index))
    verify()
    const result = exchange(root, s.root, path, parentKey(base, path),
      base.files.find(f => f.path === path) ?? null, { id, text, mode })
    requireSafe(result)
    const { installed, saved } = result
    const after = snapshots.capture(workspace)
    const file = after.files.find(f => f.path === path)
    requireSafe(text === null ? !file && !installed : file && installed && file.sha256 === sha256(text) &&
      (Object.keys(installed) as (keyof Metadata)[]).every(key => installed[key] === file[key]))
    const external = changedPaths(base, after).filter(p => p !== path)
    if (base.git?.head !== after.git?.head) external.push('.git/HEAD')
    if (base.git?.indexSha256 !== after.git?.indexSha256) external.push('.git/index')
    s.tx(() => {
      const displaced = saved ? { id, meta: saved } : null
      logChange(s, patchId, rollbackId, 'after_step', { fence, installed, displaced }, index)
      if (!rollbackId) {
        check(s.run('UPDATE patch_files SET after_hash=?,after_meta=? WHERE patch_id=? AND pos=? AND after_hash IS NULL',
          file!.sha256, JSON.stringify(installed), patchId, index))
        if (external.length) s.run(`UPDATE publication_checks SET external=? WHERE run_id=
          (SELECT run_id FROM diff_summaries WHERE id=?)`, JSON.stringify(external), patchId)
      }
    })
    requireSafe(!external.length, ErrorCode.PUBLICATION_UNCERTAIN)
    base = after
    verify()
  }
  return base
}

function writeGuard(s: YxinStore, scope: BatchScope) {
  const ticket: WriteTicket = { ...scope, workspaceId: scope.workspace.id, mode: 'write' }
  const { d, session } = guard(s, ticket, 'running')
  authorized(d.createPath === ':patch:v3:' && d.chatId === scope.chatId && d.inputId === scope.inputId &&
    session.endpointId === scope.endpointId && session.configRev === scope.configRev &&
    d.contactId === scope.contactId && s.localUser === scope.owner && d.bindingRev === scope.workspace.bindingRev &&
    s.get('SELECT 1 FROM endpoints WHERE id=? AND provider=?', scope.endpointId, scope.providerCode))
  const ctx = s.one<{ patchScope: string; baselineHash: string }>('SELECT * FROM run_contexts WHERE run_id=?', scope.runId)
  authorized(ctx.baselineHash === scope.baseline.fingerprint &&
    JSON.stringify(normalizeScope(JSON.parse(ctx.patchScope))) === JSON.stringify(normalizeScope(scope.files)))
  return d
}

export async function publishBatch(s: YxinStore, approvals: ApprovalGate, locks: WorkspaceLockManager,
                                   scope: BatchScope, proposal: Proposal, lease: Lease) {
  const { patchId, workspace, fence, runId, baseline } = scope
  const { snapshots } = approvals.policy
  const { rows, root, allFilesHash } = approvals.policy.validateBatch(scope, proposal)
  const verify = () => {
    locks.assertWrite(lease, root, scope)
    authorized(lease.fence === fence && lease.owner === s.localUser)
    approvals.policy.assertCurrent(scope)
    writeGuard(s, scope)
  }
  verify()
  preflight(s, root, baseline, rows.map(r => r.path))
  const evidence = snapshots.evidence(workspace, baseline, modified(normalizeScope(scope.files)))
  const files = rows.map(row => ({
    beforeId: row.before === null ? null : saveVersion(s.root, row.before),
    candidateId: saveVersion(s.root, row.after), diff: unifiedDiff(row.before ?? '', row.after),
  }))
  s.tx(() => {
    freezeCode(s, writeGuard(s, scope), evidence)
    s.run(`INSERT INTO diff_summaries(id,run_id,workspace_id,binding_rev,fence,baseline_id,all_files_hash,stage)
      VALUES(?,?,?,?,?,?,?,'proposed')`, patchId, runId, workspace.id, workspace.bindingRev, fence, baseline.id, allFilesHash)
    rows.forEach((row, i) => {
      const { beforeId, candidateId, diff } = files[i]!
      const old = baseline.files.find(f => f.path === row.path)
      s.run(`INSERT INTO patch_files VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?)`,
        patchId, i, row.path, pathKey(row.path), row.op, beforeId, row.expectedBeforeSha256,
        old ? JSON.stringify(old) : null, candidateId, row.afterSha256, diff.added, diff.deleted)
    })
    logChange(s, patchId, null, 'proposed', { fence, allFilesHash })
    changed(s, scope.chatId, 'diff')
  })
  let stage = 'proposed'
  try {
    const token = await approvals.requestBatch(scope, proposal)
    return await s.enqueue(() => {
      verify()
      authorized(approvals.consumeBatch(token, scope, proposal).allFilesHash === allFilesHash)
      const checkVersions = () => authorized(hashRows(storedFiles(s, patchId).map(file => frozen(s, file))) === allFilesHash)
      checkVersions()
      s.tx(() => {
        logChange(s, patchId, null, 'approved', { fence, allFilesHash })
        s.run('INSERT INTO publication_checks(run_id,baseline) VALUES(?,?)', runId, JSON.stringify(baseline))
        advance(s, patchId, 'proposed', 'prepared')
        logChange(s, patchId, null, 'prepared', { fence })
      })
      stage = 'prepared'
      verify()
      requireSafe(snapshots.unchanged(workspace, baseline), ErrorCode.BASE_CHANGED)
      s.tx(() => advance(s, patchId, 'prepared', 'applying'))
      stage = 'applying'
      const after = install(s, { patchId, rollbackId: null, fence, root, workspace, snapshots, base: baseline, rows,
        verify: () => { verify(); checkVersions() } })
      const output = snapshots.evidence(workspace, after, rows.map(row => row.path))
      verify()
      preserved(s, patchId)
      s.tx(() => {
        freezeCode(s, writeGuard(s, scope), output)
        check(s.run('UPDATE runs SET output_version_id=?,rev=rev+1 WHERE id=? AND output_version_id IS NULL',
          output.id, runId))
        s.run('UPDATE publication_checks SET after_hash=? WHERE run_id=?', after.fingerprint, runId)
        advance(s, patchId, 'applying', 'applied')
        logChange(s, patchId, null, 'applied', { fence, fingerprint: after.fingerprint })
      })
      return output
    })
  } catch (error) {
    if (stage === 'proposed' && s.get("SELECT 1 FROM diff_summaries WHERE id=? AND stage='declined'", patchId))
      throw error
    // A verified lock refusal covers only this step. An earlier installation
    // still needs recovery, even when the locked target is intact.
    const locked = error instanceof ReplacementLocked
    const uncertain = stage === 'applying' && (!locked ||
      !!s.get("SELECT 1 FROM change_log WHERE patch_id=? AND phase='after_step'", patchId))
    if (uncertain) locks.block(lease)
    s.tx(() => {
      advance(s, patchId, stage, uncertain ? 'blocked' : stage === 'proposed' ? 'declined' : 'aborted')
      logChange(s, patchId, null, uncertain ? 'blocked' : stage === 'proposed' ? 'declined' : 'refused',
        locked ? { fence, reason: error.code } : { fence })
    })
    if (uncertain) throw new WorkspaceError(ErrorCode.PUBLICATION_UNCERTAIN)
    throw error
  }
}
