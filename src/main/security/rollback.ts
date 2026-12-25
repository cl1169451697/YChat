import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ErrorCode, type Additions, type DiffRef, type Drift, type RollbackCheck, type RollbackResult } from '@shared/contracts'
import { authorized, check, fail, parse, revision } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { authorized as grant, sha256, type Grants, type Lease, type WorkspaceLockManager,
  WorkspaceSnapshotService, type Baseline } from '../workspace'
import { advance, frozen, install, logChange, preflight, preserved, storedFiles } from './batch'
import { diffPage } from './diff'
import { saveVersion } from './exchange'
import { hashRows, pathKey, type CandidateRow } from './policy'
import { diffRef, id, service, type EngineWindow } from './services'

export interface RollbackWindow extends EngineWindow {
  confirmRollback(review: { displayPath: string; files: CandidateRow[]; expiresAt: number }): Promise<boolean>
}
type Card = {
  id: string; runId: string; chatId: string; generation: number; stage: string; rev: number; workspaceId: string
  bindingRev: number; fence: number; allFilesHash: string; afterHash: string | null; physicalKey: string
  success: number; external: string | null
}
type Attempt = { card: Card; id: string; lease: Lease; executing: boolean }
type Ticket = { binding: string; attempt: string; expiresAt: number; deadline: number }
const conflict = (driftedFiles: Drift[]): never =>
  fail(ErrorCode.ROLLBACK_CONFLICT, '文件已变化或无法验证，不能安全撤回。', { driftedFiles })

export function busyKeys(s: YxinStore, except?: string) {
  return new Set(s.all<{ physicalKey: string }>(`SELECT DISTINCT w.physical_key FROM workspaces w
    WHERE w.id IS NOT ? AND (EXISTS(SELECT 1 FROM leases l WHERE l.workspace_id=w.id AND l.status!='released')
    OR EXISTS(SELECT 1 FROM root_locks k WHERE k.workspace_id=w.id AND k.lock_state!='idle'))`,
  except ?? null).map(r => r.physicalKey))
}

// One instance per window/epoch. No SQL transaction spans a native dialog.
export class RollbackService {
  private readonly tickets = new Map<string, Ticket>()
  private readonly snapshots: WorkspaceSnapshotService
  constructor(private readonly s: YxinStore, private readonly grants: Grants, private readonly locks: WorkspaceLockManager,
              private readonly port: RollbackWindow, private readonly wake: () => void = () => {}) {
    this.snapshots = new WorkspaceSnapshotService(grants)
  }

  readonly diff: Additions['diff'] = {
    getDetail: input => service(() => {
      const ref = parse(diffRef.extend({ index: z.int().min(0).max(7), offset: z.int().nonnegative() }), input)
      const card = this.card(ref)
      const file = storedFiles(this.s, card.id)[ref.index]
      authorized(file && file.pos === ref.index)
      let row: CandidateRow
      try { row = frozen(this.s, file) } catch { fail(ErrorCode.UNAUTHORIZED, '内容受限。') }
      return diffPage(row.before ?? '', row.after, ref.index, card.rev, ref.offset)
    }),
    checkRollback: input => service(() => this.precheckRollback(parse(diffRef, input))),
    rollback: input => service(() => this.executeRollback(parse(diffRef.extend({ checkId: id }), input))),
  }

  private card(ref: DiffRef, repeat = false) {
    const s = this.s
    authorized(this.port.live() && this.port.visible(ref.chatId))
    const card = s.get<Card>(`SELECT d.*,r.chat_id,r.generation,p.after_hash,p.external,w.physical_key,
      (r.state='succeeded' AND r.output_version_id IS NOT NULL) success
      FROM diff_summaries d JOIN runs r ON r.id=d.run_id JOIN sessions t ON t.id=r.session_id
      JOIN dispatches q ON q.id=r.dispatch_id JOIN conversations c ON c.id=r.chat_id
      JOIN message_scope m ON m.message_id=q.reply_id JOIN workspaces w ON w.id=c.workspace_id
      LEFT JOIN publication_checks p ON p.run_id=r.id
      WHERE d.id=? AND r.chat_id=? AND r.id=? AND t.local_user=? AND m.withdrawn=0
        AND d.workspace_id=w.id AND w.binding_rev=d.binding_rev AND d.binding_rev=? AND d.fence=r.fence`,
    ref.diffId, ref.chatId, ref.runId, s.localUser, ref.expectedBindingRev)
    authorized(card)
    check(card.generation === ref.generation, ErrorCode.STALE_GENERATION)
    if (!repeat || card.stage !== 'rolled_back') revision(ref.expectedRev, card.rev)
    return card
  }

  private binding(card: Card, attempt: string) {
    return sha256(JSON.stringify([this.s.localUser, this.port.epoch, attempt, card.id, card.rev, card.chatId,
      card.runId, card.generation, card.workspaceId, card.bindingRev, card.physicalKey, card.allFilesHash, card.afterHash]))
  }

  private start(ref: DiffRef, executing: boolean): Attempt | null {
    const s = this.s
    const card = this.card(ref)
    authorized(card.stage === 'applied' && card.success)
    const workspaceId = card.workspaceId
    const root = (() => {
      try {
        const binding = this.grants(workspaceId, 'read')
        if (binding?.identity.physicalKey !== card.physicalKey) return null
        binding.identity.verify()
        return binding.identity
      } catch { return null }
    })()
    if (!root) {
      s.tx(() => {
        advance(s, card.id, 'applied', 'drifted')
        logChange(s, card.id, null, 'refused', { reason: 'unsafe' })
      })
      return null
    }
    this.locks.assertIdle(root)
    root.exclude(busyKeys(s))
    const id = randomUUID()
    const fence = s.one<{ nextFence: number }>('SELECT next_fence FROM workspaces WHERE id=?', workspaceId).nextFence
    check(fence > card.fence, ErrorCode.LOCK_CONFLICT)
    const lease = this.locks.maintenance(root, id, s.localUser, fence, {
      hold: () => fence,
      current: () => !!s.get(`SELECT 1 FROM rollbacks r JOIN workspaces w ON w.id=r.workspace_id
        WHERE r.id=? AND r.patch_id=? AND r.fence=? AND r.stage IN ('checking','prepared','applying')
        AND w.next_fence=r.fence+1 AND w.binding_rev=? AND w.physical_key=?`,
      id, card.id, fence, card.bindingRev, card.physicalKey),
      released: () => !s.get("SELECT 1 FROM rollbacks WHERE id=? AND stage IN ('checking','prepared','applying','blocked')", id),
      block: () => {},
    })
    try {
      s.tx(() => s.changeLock(workspaceId, () => {
        check(s.run('UPDATE workspaces SET next_fence=next_fence+1 WHERE id=? AND next_fence=?', workspaceId, fence),
          ErrorCode.LOCK_CONFLICT)
        s.run("INSERT INTO rollbacks VALUES(?,?,?,?,'checking',1,?)", id, card.id, workspaceId, fence, s.now())
        if (executing) advance(s, card.id, 'applied', 'rolling_back')
      }))
      return { card, id, lease, executing }
    } catch (error) {
      this.locks.release(lease)
      throw error
    }
  }

  private end(a: Attempt, stage: 'refused' | 'declined' | 'blocked' | 'prechecked' | 'rolled_back', drift?: Drift[]) {
    const { card, lease, id, executing } = a
    const s = this.s
    s.tx(() => s.changeLock(card.workspaceId, () => {
      check(s.run('UPDATE rollbacks SET stage=?,rev=rev+1 WHERE id=? AND fence=?', stage, id, lease.fence))
      logChange(s, card.id, id, stage, { fence: lease.fence, drift })
      if (stage !== 'prechecked') advance(s, card.id, executing ? 'rolling_back' : 'applied',
        stage === 'refused' ? 'drifted' : stage === 'declined' ? 'applied' : stage)
    }))
    if (stage === 'blocked') this.locks.block(lease)
    else this.locks.release(lease)
    this.wake()
  }

  private verify(a: Attempt) {
    const { card, lease, executing } = a
    const s = this.s
    authorized(this.port.live() && this.port.visible(card.chatId) && s.get(`SELECT 1 FROM diff_summaries d
      JOIN conversations c ON c.workspace_id=d.workspace_id JOIN publication_checks p ON p.run_id=d.run_id
      WHERE d.id=? AND d.stage=? AND d.rev=? AND c.id=? AND p.after_hash=? AND p.external='[]' AND d.all_files_hash=?`,
    card.id, executing ? 'rolling_back' : 'applied', card.rev + Number(executing), card.chatId, card.afterHash, card.allFilesHash))
    const binding = this.grants(card.workspaceId, 'write')
    authorized(binding && binding.workspace.bindingRev === card.bindingRev)
    const { workspace } = binding
    const root = grant(this.grants, workspace, 'write')
    root.exclude(busyKeys(s, card.workspaceId))
    this.locks.assertWrite(lease, root, lease)
    preserved(s, card.id)
    return { root, workspace }
  }

  private inspect(a: Attempt) {
    const { card } = a
    const s = this.s
    const drift: Drift[] = []
    const rows: CandidateRow[] = []
    let base: Baseline | undefined
    try {
      const { root, workspace } = this.verify(a)
      base = this.snapshots.capture(workspace)
      const files = storedFiles(s, card.id)
      if (!files.length || !s.get(`SELECT 1 FROM change_log WHERE patch_id=? AND phase='applied'
        AND json_extract(evidence,'$.fingerprint')=?`, card.id, card.afterHash))
        drift.push({ index: null, reason: 'unverified' })
      for (const [index, file] of files.entries()) {
        const now = base.files.find(f => f.path === file.path)
        const later = s.get(`SELECT 1 FROM patch_files f JOIN diff_summaries d ON d.id=f.patch_id
          LEFT JOIN rollbacks r ON r.patch_id=f.patch_id AND r.stage='rolled_back'
          WHERE d.workspace_id=? AND f.path_key=? AND f.after_hash IS NOT NULL AND (d.fence>? OR r.fence>?)`,
        card.workspaceId, pathKey(file.path), card.fence, card.fence)
        if (later) drift.push({ index, reason: 'later' })
        else if (!now) drift.push({ index, reason: 'missing' })
        else if (now.sha256 === null) drift.push({ index: null, reason: 'unsafe' })
        else if (file.pos !== index || file.afterHash !== file.candidateHash || !file.afterMeta)
          drift.push({ index, reason: 'unverified' })
        else {
          const meta = JSON.parse(file.afterMeta)
          if (now.sha256 !== file.afterHash || now.key !== meta.key || now.mode !== meta.mode ||
            now.mtime !== meta.mtime || now.ctime !== meta.ctime || now.size !== meta.size)
            drift.push({ index, reason: 'changed' })
        }
        try { rows.push(frozen(s, file)) } catch { drift.push({ index, reason: 'unverified' }) }
      }
      if (!drift.length && hashRows(rows) !== card.allFilesHash) drift.push({ index: null, reason: 'unverified' })
      if (!drift.length && base.fingerprint !== card.afterHash) drift.push({ index: null, reason: 'changed' })
      if (!drift.length) preflight(s, root, base, rows.map(row => row.path))
    } catch { drift.push({ index: null, reason: 'unverified' }) }
    return { rows, drift, base }
  }

  async precheckRollback(ref: DiffRef): Promise<RollbackCheck> {
    authorized(this.port.gesture())
    return this.s.enqueue(() => {
      const a = this.start(ref, false)
      if (!a) return { canRollback: false, driftedFiles: [{ index: null, reason: 'unsafe' }] }
      const { rows, drift } = this.inspect(a)
      if (drift.length) {
        this.end(a, 'refused', drift)
        return { canRollback: false, driftedFiles: drift }
      }
      this.end(a, 'prechecked')
      const checkId = randomUUID(), expiresAt = this.s.now() + 60000
      this.tickets.clear()
      this.tickets.set(checkId, { expiresAt, deadline: performance.now() + 60000,
        attempt: a.id, binding: this.binding(a.card, a.id) })
      return { canRollback: true, checkId, expiresAt, affectedFiles: rows.map(({ op }, index) =>
        ({ index, action: op === 'create' ? 'remove_created' : 'restore' })) }
    })
  }

  async executeRollback(ref: DiffRef & { checkId: string }): Promise<RollbackResult> {
    const s = this.s
    authorized(this.port.gesture())
    const card = this.card(ref, true)
    if (card.stage === 'rolled_back') return { diffId: card.id, rev: card.rev, state: 'rolled_back' }
    const ticket = this.tickets.get(ref.checkId)
    this.tickets.delete(ref.checkId)
    check(ticket && ticket.deadline > performance.now() && ticket.expiresAt > s.now() &&
      ticket.binding === this.binding(card, ticket.attempt), ErrorCode.APPROVAL_EXPIRED)
    const a = await s.enqueue(() => this.start(ref, true))
    if (!a) return conflict([{ index: null, reason: 'unsafe' }])
    const { rows, drift } = this.inspect(a)
    if (drift.length) { this.end(a, 'refused', drift); return conflict(drift) }
    const deadline = performance.now() + 60000, expiresAt = s.now() + 60000
    const digest = () => sha256(JSON.stringify(['rollback', this.binding(card, a.id), a.lease.fence,
      hashRows(rows), expiresAt]))
    const approval = digest()
    try {
      const { workspace } = this.verify(a)
      authorized(await this.port.confirmRollback({
        displayPath: workspace.displayPath, files: structuredClone(rows), expiresAt,
      }) === true && this.port.live() && this.port.visible(card.chatId))
      check(performance.now() < deadline && s.now() < expiresAt && approval === digest(), ErrorCode.APPROVAL_EXPIRED)
    } catch (error) { this.end(a, 'declined'); throw error }
    return s.enqueue(() => {
      const recheck = this.inspect(a)
      if (!recheck.base || recheck.drift.length) {
        this.end(a, 'refused', recheck.drift)
        return conflict(recheck.drift)
      }
      let applying = false
      try {
        const { root, workspace } = this.verify(a)
        const versions = rows.map(row => saveVersion(s.root, row.after))
        check(performance.now() < deadline && s.now() < expiresAt, ErrorCode.APPROVAL_EXPIRED)
        s.tx(() => {
          const { fence } = a.lease
          logChange(s, card.id, a.id, 'approved', { fence, approval })
          check(s.run("UPDATE rollbacks SET stage='prepared',rev=rev+1 WHERE id=? AND stage='checking'", a.id))
          logChange(s, card.id, a.id, 'prepared', { fence, versions })
        })
        applying = true
        s.tx(() => check(s.run("UPDATE rollbacks SET stage='applying',rev=rev+1 WHERE id=? AND stage='prepared'", a.id)))
        install(s, { patchId: card.id, rollbackId: a.id, fence: a.lease.fence, root, workspace,
          snapshots: this.snapshots, base: recheck.base, rows, verify: () => { this.verify(a) } })
        this.end(a, 'rolled_back')
        return { diffId: card.id, rev: card.rev + 2, state: 'rolled_back' }
      } catch (error) {
        this.end(a, applying ? 'blocked' : 'declined')
        if (applying) fail(ErrorCode.PUBLICATION_UNCERTAIN, '撤回待核实，目录任务已暂停。')
        throw error
      }
    })
  }
}
