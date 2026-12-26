import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { ErrorCode, type Additions, type BlockQuery, type BlockView, type LockState,
  type RunVerifyStop, type StopDecision, type TargetRun } from '@shared/contracts'
import { changed } from '../conversations/events'
import { currentRun, finish, progress } from '../conversations/run-state'
import { authorized, check, fail, parse, revision, sha256, type YxinStore } from '../storage'
import { busyKeys, id, rootRef, runRef, service, type EngineWindow } from '../security'
import { WorkspaceSnapshotService, type WorkspaceLockManager } from '../workspace'
import { BackgroundTracker } from './background'
import type { ExitAudit, ManagedRunSupervisor, RunKey } from './index'

const query = z.discriminatedUnion('mode', [
  z.strictObject({ ...rootRef, mode: z.literal('inspect') }),
  z.strictObject({ ...rootRef, ...runRef, mode: z.literal('recheck') }),
])
const decision = z.union([
  z.strictObject({ ...rootRef, ...runRef, reviewId: id }),
  z.strictObject({ ...runRef, chatId: id, workspaceId: z.null() }),
])
type Target = TargetRun & {
  workspaceId: string | null; bindingRev: number | null; fence: number | null; mode: 'read' | 'write'
  leaseRev: number | null; rev: number; contactName: string; providerLabel: string; interruptedAt: number | null
  baselineHash: string | null; physicalKey: string | null; evidence: string | null; displayPath: string | null
}
type Check = { state: 'unknown' | 'alive' | 'exited'; reason: 'alive' | 'evidence_missing' | 'drift' | 'ready' }
type Attempt = { id: string; target: Target; digest: string; expiresAt: number; deadline: number }
export interface StopWindow extends EngineWindow {
  confirmStop(request: { target: RunKey; name: string; displayPath: string | null; interruptedAt: number | null
    otherBlocks: boolean; expiresAt: number; warning: string; button: string }): Promise<boolean>
}
export interface ReviewHost {
  active(runId: string): ManagedRunSupervisor | undefined
  released(key: RunKey): void
}
const missing: Check = { state: 'unknown', reason: 'evidence_missing' }
const drift: Check = { state: 'exited', reason: 'drift' }
const empty = (blocked: boolean): BlockView => ({
  blocked, target: null, contactName: null, providerLabel: null, interruptedAt: null,
  actionSummary: null, unexpectedPaths: [], processState: 'unknown', reason: blocked ? 'unavailable' : 'clear',
  canConfirm: false,
})

export class StopReviewService {
  private readonly reviews = new Map<string, Attempt>()
  private readonly checking = new Set<string>()
  private readonly approving = new Set<string>()
  constructor(private readonly s: YxinStore, private readonly snapshots: WorkspaceSnapshotService,
              private readonly locks: WorkspaceLockManager, private readonly port: StopWindow,
              private readonly host: ReviewHost) {}

  readonly workspace: Additions['workspace'] = {
    inspectBlock: input => service(() => this.inspectBlock(parse(query, input))),
  }
  readonly run: Pick<Additions['run'], 'verifyStop'> = {
    verifyStop: input => service(() => this.verifyStop(parse(decision, input))),
  }

  private lock(workspaceId: string | null) {
    return workspaceId ? this.s.one<{ lockState: LockState }>(
      'SELECT lock_state FROM root_locks WHERE workspace_id=?', workspaceId).lockState : null
  }

  private target(chatId: string, workspaceId: string | null, runId?: string) {
    const s = this.s
    authorized(this.port.live() && this.port.visible(chatId))
    return s.get<Target>(`SELECT r.id run_id,r.chat_id,r.generation,r.rev,r.fence,d.workspace_id,d.mode,d.binding_rev,
      w.physical_key,w.display_path,l.rev lease_rev,m.author_name contact_name,
      CASE e.provider WHEN 'claude-code' THEN 'Claude Code' WHEN 'codex' THEN 'Codex'
        WHEN 'antigravity' THEN 'Antigravity' WHEN 'api' THEN 'API' END provider_label,
      (SELECT max(at) FROM events WHERE run_id=r.id AND kind='run.state') interrupted_at,
      x.baseline_hash,a.evidence FROM runs r JOIN dispatches d ON d.id=r.dispatch_id
      JOIN conversations c ON c.id=r.chat_id JOIN sessions t ON t.id=r.session_id
      JOIN endpoints e ON e.id=t.endpoint_id JOIN messages m ON m.id=d.reply_id
      LEFT JOIN workspaces w ON w.id=d.workspace_id LEFT JOIN leases l ON l.run_id=r.id
      LEFT JOIN run_contexts x ON x.run_id=r.id LEFT JOIN shutdown_audits a ON a.run_id=r.id AND a.generation=r.generation
      WHERE t.local_user=? AND r.chat_id=? AND c.workspace_id IS ? AND d.workspace_id IS c.workspace_id
      AND d.binding_rev IS w.binding_rev AND (? IS NULL OR r.id=?)
      AND r.state IN ('stop_unverified','reconciling') AND r.error='STOP_UNVERIFIED'
      AND ((d.workspace_id IS NULL AND r.fence IS NULL AND l.ticket IS NULL)
        OR (l.workspace_id=d.workspace_id AND l.status='blocked' AND l.fence=r.fence AND l.mode=d.mode))
      ORDER BY l.ticket LIMIT 1`, s.localUser, chatId, workspaceId, runId ?? null, runId ?? null)
  }

  private digest(t: Target) {
    return sha256(JSON.stringify(['stop', this.s.localUser, this.port.epoch, t]))
  }

  private same(a: Attempt) {
    const t = a.target
    const current = this.target(t.chatId, t.workspaceId, t.workspaceId ? undefined : t.runId)
    return current && this.digest(current) === a.digest
  }

  private record(a: Attempt, phase: string, evidence: object = {}) {
    const t = a.target
    this.s.run(`INSERT INTO stop_reviews(attempt_id,at,local_user,chat_id,run_id,generation,workspace_id,fence,phase,evidence)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, a.id, this.s.now(), this.s.localUser, t.chatId, t.runId, t.generation,
    t.workspaceId, t.fence, phase, JSON.stringify({ digest: a.digest, ...evidence }))
  }

  private evidence(t: Target) {
    const s = this.s
    const active = this.host.active(t.runId)
    if (active && !active.reviewable || !t.evidence) return
    const audit: ExitAudit = JSON.parse(t.evidence)
    if (!audit || audit.runId !== t.runId || audit.generation !== t.generation ||
      !Number.isSafeInteger(audit.pid) || audit.pid! <= 1 || audit.stopRequested !== true ||
      audit.drained !== true || audit.spawnFailed !== false || audit.backgroundStopped !== false ||
      audit.pendingJobs !== 0 || audit.code === null && !audit.signal ||
      !['cancelled','failed'].includes(audit.requested ?? '') || !Array.isArray(audit.identities) ||
      audit.identities.some(([pid, birth]) => !Number.isSafeInteger(pid) || pid <= 1 || typeof birth !== 'string' || !birth))
      return
    const outbox = s.one<{ stage: string; receipt: string | null }>('SELECT stage,receipt FROM outbox WHERE run_id=?', t.runId)
    if (audit.delivery === 'acknowledged' ? outbox.stage !== 'acked' || !outbox.receipt :
      !['none', 'rejected'].includes(audit.delivery) || !!outbox.receipt || !['ready', 'sending'].includes(outbox.stage))
      return
    if (s.get(`SELECT 1 FROM runs WHERE id=? AND (output_version_id IS NOT NULL
      OR EXISTS(SELECT 1 FROM exit_proofs WHERE run_id=runs.id)
      OR EXISTS(SELECT 1 FROM publication_checks WHERE run_id=runs.id)
      OR EXISTS(SELECT 1 FROM write_intents WHERE run_id=runs.id AND stage!='aborted')
      OR EXISTS(SELECT 1 FROM diff_summaries WHERE run_id=runs.id AND stage NOT IN ('declined','aborted')))`, t.runId))
      return
    return audit
  }

  private stable(t: Target) {
    if (!t.workspaceId) return true
    try {
      const bound = this.snapshots.grants(t.workspaceId, 'read')
      if (!bound || bound.identity.physicalKey !== t.physicalKey || bound.workspace.bindingRev !== t.bindingRev) return false
      bound.identity.exclude(busyKeys(this.s, t.workspaceId))
      return this.snapshots.capture(bound.workspace).fingerprint === t.baselineHash
    } catch { return false }
  }

  private async recheck(a: Attempt): Promise<Check> {
    const t = a.target
    const audit = this.evidence(t)
    if (!audit || !this.same(a)) return missing
    const tracker = new BackgroundTracker({ runId: t.runId, generation: t.generation }, audit.identities)
    const sample = () => tracker.inspect(audit.pid!)
    const first = sample()
    if (first !== 'exited') return first === 'alive' ? { state: 'alive', reason: 'alive' } : missing
    if (t.workspaceId && !t.baselineHash) return missing
    if (!this.stable(t)) return drift
    await sleep(505)
    const second = sample()
    if (second !== 'exited') return second === 'alive' ? { state: 'alive', reason: 'alive' } : missing
    if (!this.same(a) || !this.evidence(t)) return missing
    return this.stable(t) ? { state: 'exited', reason: 'ready' } : drift
  }

  private async begin(t: Target) {
    check(!this.checking.has(t.runId) && !this.approving.has(t.runId), ErrorCode.LOCK_CONFLICT)
    const a = { target: t, digest: this.digest(t), id: randomUUID(), deadline: 0, expiresAt: 0 }
    this.checking.add(t.runId)
    try {
      for (const [id, ticket] of this.reviews) if (ticket.target.runId === t.runId) {
        this.reviews.delete(id)
        this.record(ticket, 'expired')
      }
      this.record(a, 'started')
      const result = await this.recheck(a)
      this.record(a, result.reason === 'ready' ? 'checked' : 'refused', result)
      a.expiresAt = this.s.now() + 60000
      a.deadline = performance.now() + 60000
      return { result, a }
    } finally { this.checking.delete(t.runId) }
  }

  async inspectBlock(input: BlockQuery): Promise<BlockView> {
    const { chatId, workspaceId } = input
    authorized(this.port.visible(chatId) && this.port.live())
    const row = this.s.get<{ bindingRev: number }>(
      'SELECT binding_rev FROM workspaces w JOIN conversations c ON c.workspace_id=w.id WHERE c.id=? AND w.id=?',
      chatId, workspaceId)
    authorized(row)
    revision(input.expectedBindingRev, row.bindingRev)
    const blocked = this.lock(workspaceId) === 'blocked'
    const t = blocked ? this.target(chatId, workspaceId) : undefined
    if (!t) return empty(blocked)
    const target = { runId: t.runId, generation: t.generation }
    const view = { blocked, target, contactName: t.contactName, providerLabel: t.providerLabel,
      interruptedAt: t.interruptedAt, actionSummary: t.mode === 'write' ? '准备文件改动' : '只读任务',
      unexpectedPaths: [] }
    if (input.mode === 'inspect') return { ...view, canConfirm: false,
      processState: this.checking.has(t.runId) ? 'checking' : 'unknown', reason: 'pending' }
    check(input.runId === t.runId && input.generation === t.generation, ErrorCode.STALE_GENERATION)
    const { a, result } = await this.begin(t)
    if (result.reason !== 'ready') return { ...view, canConfirm: false, processState: result.state, reason: result.reason }
    const reviewId = randomUUID()
    this.reviews.set(reviewId, a)
    return { ...view, canConfirm: true, reviewId, expiresAt: a.expiresAt, reason: 'ready', processState: 'exited' }
  }

  async verifyStop(input: StopDecision): Promise<RunVerifyStop> {
    const s = this.s
    const { workspaceId, chatId, runId, generation } = input
    authorized(this.port.live() && this.port.visible(chatId) && this.port.gesture())
    const done = s.get<{ state: 'cancelled' | 'failed' }>(`SELECT r.state FROM stop_reviews v JOIN runs r ON r.id=v.run_id
      WHERE v.phase='released' AND v.local_user=? AND v.chat_id=? AND v.run_id=? AND v.generation=? AND v.workspace_id IS ?`,
    s.localUser, chatId, runId, generation, workspaceId)
    if (done) return { state: done.state, lockState: this.lock(workspaceId) }
    let a: Attempt
    if (workspaceId === null) {
      const target = this.target(chatId, null, runId)
      authorized(target && target.generation === generation)
      const review = await this.begin(target)
      check(review.result.reason === 'ready', ErrorCode.STOP_UNVERIFIED)
      a = review.a
    } else {
      const issued = this.reviews.get(input.reviewId)
      this.reviews.delete(input.reviewId)
      check(issued && issued.target.chatId === chatId && issued.target.workspaceId === workspaceId &&
        issued.target.runId === runId && issued.target.generation === generation &&
        issued.target.bindingRev === input.expectedBindingRev, ErrorCode.STOP_UNVERIFIED)
      a = issued
    }
    const expired = () => s.now() >= a.expiresAt || performance.now() >= a.deadline
    if (expired()) { this.record(a, 'expired'); fail(ErrorCode.APPROVAL_EXPIRED, '请重新检测。') }
    const t = a.target
    check(!this.approving.has(runId), ErrorCode.LOCK_CONFLICT)
    this.approving.add(runId)
    let refusal = 'refused'
    try {
      const before = await this.recheck(a)
      check(before.reason === 'ready', ErrorCode.STOP_UNVERIFIED, before.reason === 'alive' ? '仍有进程存活。' : '证据不足。')
      const otherBlocks = !!workspaceId && !!s.get(`SELECT 1 FROM leases WHERE workspace_id=? AND status='blocked'
        AND run_id!=? UNION ALL SELECT 1 FROM diff_summaries WHERE workspace_id=? AND stage='blocked'
        UNION ALL SELECT 1 FROM rollbacks WHERE workspace_id=? AND stage='blocked'`, workspaceId, runId, workspaceId, workspaceId)
      const expiresAt = s.now() + 60000, deadline = performance.now() + 60000
      refusal = 'declined'
      authorized(await this.port.confirmStop({ target: { runId, generation }, name: t.contactName, displayPath: t.displayPath,
        interruptedAt: t.interruptedAt, otherBlocks, expiresAt,
        warning: '当前检查未发现残留，但无法排除已脱离的后台任务。请核实相关任务确已停止。恢复写入不会撤销已发送的请求或恢复文件。',
        button: workspaceId ? '已核实无残留任务，恢复目录写入' : '已核实无残留任务，结束待核实状态',
      }) === true)
      refusal = 'refused'
      const after = await this.recheck(a)
      check(after.reason === 'ready', ErrorCode.STOP_UNVERIFIED, after.reason === 'alive' ? '仍有进程存活。' : '复查未通过。')
      const state = await s.enqueue(() => {
        if (s.now() >= expiresAt || performance.now() >= deadline) {
          refusal = 'expired'
          fail(ErrorCode.APPROVAL_EXPIRED, '确认已过期。')
        }
        check(this.stable(t), ErrorCode.STOP_UNVERIFIED)
        return s.tx(() => {
          const audit = this.evidence(t)
          check(this.same(a) && audit, ErrorCode.STOP_UNVERIFIED)
          this.record(a, 'manual_attestation', { before: before.reason, after: after.reason })
          const r = currentRun(s, runId, generation)
          if (r.state === 'stop_unverified') progress(s, r, 'reconciling', ErrorCode.STOP_UNVERIFIED)
          const state = audit.requested === 'cancelled' ? 'cancelled' : 'failed'
          finish(s, currentRun(s, runId, generation), state, state === 'failed' ? ErrorCode.RUN_FAILED : null)
          this.record(a, 'released', { state })
          if (workspaceId) changed(s, chatId, 'lock')
          return state
        })
      })
      this.locks.releaseReviewed({ runId, generation })
      this.host.released({ runId, generation })
      return { state, lockState: this.lock(workspaceId) }
    } catch (error) {
      if (!s.get("SELECT 1 FROM stop_reviews WHERE attempt_id=? AND phase='released'", a.id)) this.record(a, refusal)
      throw error
    } finally { this.approving.delete(runId) }
  }
}
