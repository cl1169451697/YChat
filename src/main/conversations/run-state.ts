import { ErrorCode, RUN_TRANSITIONS, type Run, type RunState } from '@shared/contracts'
import { check } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { suggestInTransaction } from '../memory'
import { emitExecution } from './trace'
import { changed, runEvent } from './events'

export type ActiveRun = Run & { replyId: string; workspaceId: string | null }
export type Terminal = 'succeeded' | 'failed' | 'cancelled'

export function currentRun(s: YxinStore, id: string, generation: number) {
  const run = s.one<ActiveRun>(`SELECT r.*,d.reply_id,d.workspace_id FROM runs r
    JOIN dispatches d ON r.dispatch_id=d.id WHERE r.id=?`, id)
  check(run.generation === generation, ErrorCode.STALE_GENERATION, '运行代次已失效。')
  return run
}

function transition(s: YxinStore, r: ActiveRun, state: RunState, error: ErrorCode | null, output: string | null) {
  const edges: readonly RunState[] = RUN_TRANSITIONS[r.state]
  check(edges.includes(state), ErrorCode.INVALID, '运行状态已变化。')
  check(s.run('UPDATE runs SET state=?,error=?,output_version_id=?,rev=rev+1 WHERE id=? AND rev=?',
    state, error, output, r.id, r.rev), ErrorCode.REV_CONFLICT)
}

export function progress(s: YxinStore, r: ActiveRun, state: Exclude<RunState, Terminal>, error: ErrorCode | null = null) {
  transition(s, r, state, error, r.outputVersionId)
  if (state === 'stop_unverified' || state === 'reconciling') {
    s.changeLock(r.workspaceId, () => {
      s.run("UPDATE leases SET status='blocked',rev=rev+1 WHERE run_id=? AND status='held'", r.id)
    })
  }
  runEvent(s, r.id, { kind: 'run.state', payload: { replyId: r.replyId, state, error } })
  emitExecution(s, r)
}

export function finish(s: YxinStore, r: ActiveRun, state: Terminal, error: ErrorCode | null, outputVersionId: string | null = null) {
  transition(s, r, state, error, outputVersionId)
  const { rev } = s.one<{ rev: number }>(`UPDATE messages SET state=?,rev=rev+1
    WHERE id=? AND state IN ('pending','streaming') RETURNING rev`, state === 'succeeded' ? 'complete' : state, r.replyId)
  s.run("UPDATE outbox SET stage='closed',rev=rev+1 WHERE run_id=?", r.id)
  s.changeLock(r.workspaceId, () => {
    s.run("UPDATE leases SET status='released',rev=rev+1 WHERE run_id=? AND status!='released'", r.id)
  })
  runEvent(s, r.id, { kind: 'run.finished', payload: { replyId: r.replyId, state, rev, error, outputVersionId } })
  s.run(`UPDATE message_scope SET completed_event=(SELECT next_event_seq-1 FROM conversations WHERE id=?)
    WHERE message_id=?`, r.chatId, r.replyId)
  emitExecution(s, r, true)
  if (state === 'succeeded') {
    // The publication event precedes process settlement. Refresh again only
    // after success, when the applied card can actually offer rollback.
    if (s.get("SELECT 1 FROM diff_summaries WHERE run_id=? AND stage='applied'", r.id)) changed(s, r.chatId, 'diff')
    suggestInTransaction(s, r.id)
  }
}

export function cancelRun(s: YxinStore, runId: string, generation: number): RunState {
  const r = currentRun(s, runId, generation)
  if (r.state === 'queued') {
    finish(s, r, 'cancelled', null)
    return 'cancelled'
  }
  if (r.state === 'starting' || r.state === 'running') {
    progress(s, r, 'stopping')
    s.effects.stop.push({ runId, generation })
    return 'stopping'
  }
  return r.state
}

/** Call in the same transaction that revokes access. A supervisor only sees
 * stop requests after commit. Frozen running packs survive a persona edit. */
export function invalidate(s: YxinStore, scope: { contactId?: string; chatId?: string; queuedOnly?: boolean }) {
  const rows = s.all<{ id: string; generation: number }>(`SELECT id,generation FROM runs
    WHERE (state='queued' OR (?=0 AND state IN ('starting','running')))
    AND (? IS NULL OR contact_id=?) AND (? IS NULL OR chat_id=?)`, Number(!!scope.queuedOnly),
  scope.contactId ?? null, scope.contactId ?? null, scope.chatId ?? null, scope.chatId ?? null)
  for (const r of rows) cancelRun(s, r.id, r.generation)
}
