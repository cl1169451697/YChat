import { ErrorCode, type Additions, type ExecutionStepView, type ExecutionSummary, type RunKey,
  type RunState, type ToolCall } from '@shared/contracts'
import { request, validPayload } from '../ipc/requests'
import { authorized, check, parse, result, revision, sha256 } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { changed, type Visibility } from './events'
import { currentRun } from './run-state'

const labels = {
  inspect: '查看文件', prepare: '准备文件', review: '核对改动', generate: '生成候选',
  publish: '写入文件', restricted: '受限操作',
}
const kinds = { inspect: 'read', prepare: 'check', review: 'check', publish: 'write',
  generate: 'other', restricted: 'other' } as const

export type StepNotice = Omit<ToolCall, 'step' | 'rev' | 'durationMs'> & { callKey: string; durationMs?: number | null }

export function executionSummary(s: YxinStore, runId: string): ExecutionSummary | null {
  const summary = s.get<{ state: RunState; totalSteps: number; rev: number; active: ToolCall['action'] | null;
    failed: number }>(`SELECT r.state,count(*) total_steps,max(max(t.event_seq),
      coalesce((SELECT max(event_seq) FROM events WHERE run_id=r.id AND kind IN ('run.state','run.finished')),0)) rev,
      (SELECT action FROM tool_calls WHERE run_id=r.id AND state='running' ORDER BY step DESC LIMIT 1) active,
      max(t.state IN ('denied','failed','interrupted')) failed FROM runs r
      JOIN tool_calls t ON r.id=t.run_id WHERE r.id=? GROUP BY r.id`, runId)
  if (!summary) return null
  const { state, totalSteps, rev, active, failed } = summary
  const doneSummary = state === 'succeeded' ? '已完成 ' + totalSteps + ' 步' :
    state === 'cancelled' ? '已取消' : state === 'failed' ? '执行失败' : null
  return { state, totalSteps, rev, activeLabel: active ? labels[active] : null, doneSummary,
    hasFailure: !!failed || state === 'failed' }
}

export function emitExecution(s: YxinStore, run: { id: string; chatId: string; replyId: string }, terminal = false) {
  if (terminal) s.run(`UPDATE tool_calls SET state='interrupted',rev=rev+1,
    event_seq=(SELECT next_event_seq FROM conversations WHERE id=?) WHERE run_id=? AND state='running'`, run.chatId, run.id)
  const summary = executionSummary(s, run.id)
  if (summary) changed(s, run.chatId, { reason: 'execution', replyId: run.replyId, executionSummary: summary })
}

function view(row: ToolCall): ExecutionStepView {
  const { step, action, state, fileCount, durationMs } = row
  return { step, kind: kinds[action], label: labels[action], durationMs,
    status: state === 'done' || state === 'running' ? state : 'failed',
    summary: state === 'denied' ? '操作已拦截' : state === 'interrupted' ? '操作已中断' :
      fileCount === null ? null : '涉及 ' + fileCount + ' 个文件' }
}

export class RunTraceService {
  constructor(private readonly s: YxinStore, private readonly visible: Visibility = () => true) {}

  record(key: RunKey, notice: StepNotice) {
    return this.s.write(() => this.recordInTransaction(key, notice))
  }

  recordInTransaction(key: RunKey, notice: StepNotice) {
    const s = this.s
    const run = currentRun(s, key.runId, key.generation)
    if (!['starting', 'running'].includes(run.state)) return false
    const { source, state, fileCount, durationMs = null } = notice
    check(typeof notice.callKey === 'string' && notice.callKey.length > 0 && notice.callKey.length <= 4096)
    check(source === 'driver' || source === 'host')
    check(['running', 'done', 'denied', 'failed', 'interrupted'].includes(state))
    check(fileCount === null || (Number.isSafeInteger(fileCount) && fileCount >= 0 && fileCount <= 8))
    check(durationMs === null || (Number.isSafeInteger(durationMs) && durationMs >= 0 && state !== 'running'))
    const action = Object.hasOwn(labels, notice.action) ? notice.action : 'restricted'
    const digest = sha256(source + ':' + notice.callKey)
    const prior = s.get<ToolCall>('SELECT * FROM tool_calls WHERE run_id=? AND call_key=?', run.id, digest)
    const seq = s.one<{ n: number }>('SELECT next_event_seq n FROM conversations WHERE id=?', run.chatId).n
    if (prior) {
      check(prior.action === action && (fileCount === null || prior.fileCount === null || prior.fileCount === fileCount))
      if (prior.state === state || state === 'running') return false
      check(prior.state === 'running')
      check(s.run(`UPDATE tool_calls SET state=?,file_count=coalesce(?,file_count),duration_ms=?,rev=rev+1,event_seq=?
        WHERE run_id=? AND step=? AND rev=?`, state, fileCount, durationMs, seq, run.id, prior.step, prior.rev))
    } else {
      s.run(`INSERT INTO tool_calls(run_id,step,call_key,source,action,state,file_count,event_seq,duration_ms)
        SELECT ?,count(*)+1,?,?,?,?,?,?,? FROM tool_calls WHERE run_id=?`,
      run.id, digest, source, action, state, fileCount, seq, durationMs, run.id)
    }
    emitExecution(s, run)
    return true
  }

  readonly getTrace: Additions['run']['getTrace'] = input => result(() => {
    check(validPayload([input]))
    const { chatId, runId, generation, expectedRev, afterStep } = parse(request.getTrace, input)
    return this.s.enqueue(() => {
      const s = this.s
      authorized(this.visible(chatId) && s.get(`SELECT 1 FROM runs r JOIN sessions t ON t.id=r.session_id
        WHERE r.id=? AND r.chat_id=? AND t.local_user=?`, runId, chatId, s.localUser))
      currentRun(s, runId, generation)
      const summary = executionSummary(s, runId)
      check(summary, ErrorCode.NOT_FOUND)
      revision(expectedRev, summary.rev)
      const steps = s.all<ToolCall>('SELECT * FROM tool_calls WHERE run_id=? AND step>? ORDER BY step LIMIT 32',
        runId, afterStep).map(view)
      return { steps, next: afterStep + steps.length < summary.totalSteps ? steps.at(-1)!.step : null, rev: summary.rev }
    })
  })
}
