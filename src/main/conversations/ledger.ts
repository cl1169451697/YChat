import { ErrorCode, type Api, type CodeVersion, type ContextPack, type PackV2, type Runner, type Session } from '@shared/contracts'
import { request } from '../ipc/requests'
import { ContextPackBuilder, formatContext, isPackV2, type TokenBudget } from '../router/context'
import { DataError, authorized, check, parse, result, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { runEvent, type Visibility } from './events'
import { claim, freezeCode, guard, WriteIntents, type ApiLease, type RunKey, type Ticket } from './leases'
import { cancelRun, currentRun, finish, progress, type Terminal } from './run-state'

export interface Delivery {
  // A managed process reports its own delivery boundary and exit audit.
  supervised?: boolean
  apiLease?: ApiLease
  runner: Runner
  /** Only the projected prompt and approved media may cross the process boundary. */
  sendV2?: (pack: PackV2, bytes: Buffer[], prompt: string) => Promise<void>
  budget: TokenBudget
  evidence: CodeVersion | null
  /** Trusted B/Stage 3 check of physical identity, current grant, endpoint
   * capability and disclosure scope, including quoted immutable versions. */
  authorize: (ticket: Ticket, code: CodeVersion | null) => Promise<boolean>
}

export class RunLedger {
  readonly intents: WriteIntents
  constructor(private readonly s: YxinStore, private readonly builder: ContextPackBuilder) {
    this.intents = new WriteIntents(s)
  }

  /** Once at application startup, never once per window. No automatic delivery. */
  recover() {
    const s = this.s
    return s.tx(() => {
      const rows = s.all<RunKey & { stage: string; mode: string }>(`SELECT r.id run_id,r.generation,o.stage,d.mode
        FROM runs r JOIN outbox o ON o.run_id=r.id JOIN dispatches d ON d.id=r.dispatch_id WHERE o.stage!='closed'`)
      for (const row of rows) {
        const r = currentRun(s, row.runId, row.generation)
        if (row.stage === 'ready') {
          // One-turn API, write and material grants cannot survive process death.
          const api = s.get(`SELECT 1 FROM sessions t JOIN runs r ON r.session_id=t.id
            JOIN endpoints e ON t.endpoint_id=e.id WHERE r.id=? AND e.provider='api'`, r.id)
          if (r.state === 'queued' && row.mode === 'read' && !api && !s.get(`SELECT 1 FROM dispatches d
            JOIN message_attachments a ON a.message_id=d.input_id WHERE d.id=?`, r.dispatchId)) continue
          if (r.state === 'queued' || r.state === 'starting') {
            finish(s, r, 'failed', ErrorCode.UNAUTHORIZED)
            continue
          }
        }
        if (r.state === 'stop_unverified' || r.state === 'reconciling') continue
        const stopping = r.state === 'stopping'
        if (row.stage === 'sending') s.run("UPDATE outbox SET stage='unknown',rev=rev+1 WHERE run_id=?", r.id)
        progress(s, r, 'reconciling', stopping ? ErrorCode.STOP_UNVERIFIED : ErrorCode.DELIVERY_UNKNOWN)
      }
      return this.pending()
    })
  }

  pending() {
    return this.s.all<RunKey & { inputId: string; state: string; stage: string; fence: number | null }>(
      `SELECT r.id run_id,r.generation,d.input_id,r.state,o.stage,r.fence FROM runs r
       JOIN outbox o ON o.run_id=r.id JOIN dispatches d ON d.id=r.dispatch_id WHERE o.stage!='closed' ORDER BY d.rowid`)
  }

  claim(inputId: string, api?: ApiLease) { return this.s.write(() => claim(this.s, inputId, api)) }

  /** No renderer method can access packs, session IDs or dispatch controls. */
  async deliver(ticket: Ticket, delivery: Delivery) {
    const s = this.s
    const { runner, budget, evidence, authorize } = delivery
    let pack: ContextPack | PackV2
    let session: Session
    try {
      pack = await s.enqueue(() => {
        guard(s, ticket, 'starting', delivery.apiLease)
        if (delivery.sendV2 && ticket.mode === 'write') authorized(s.get(
          'SELECT 1 FROM run_contexts WHERE run_id=? AND patch_scope IS NOT NULL AND baseline_hash IS NOT NULL', ticket.runId))
        const built = this.builder.build(ticket.runId, budget, evidence)
        if (!isPackV2(built) || delivery.sendV2) return built
        // P1 drivers may receive only a genuinely empty extension, never silently drop materials.
        check(!built.p2.announcement && !built.p2.attachments.length && built.policy.mode === 'read',
          ErrorCode.ATTACHMENT_UNSUPPORTED, '当前服务无法安全投递本轮材料。')
        const { p2: _empty, policy, ...legacy } = built
        return { ...legacy, policy }
      })
      authorized(await authorize({ ...ticket }, structuredClone(pack.code)))
      session = await s.write(() => {
        const { d, session } = guard(s, ticket, 'starting', delivery.apiLease)
        if (pack.code) freezeCode(s, d, pack.code)
        if ('writeEvidence' in pack.policy) freezeCode(s, d, pack.policy.writeEvidence)
        s.run('INSERT INTO batch_evidence VALUES(?,?) ON CONFLICT(input_id) DO NOTHING', d.inputId, pack.code?.id ?? null)
        check(s.get('SELECT 1 FROM batch_evidence WHERE input_id=? AND version_id IS ?', d.inputId, pack.code?.id ?? null),
          ErrorCode.BASE_CHANGED, '同批投递必须使用同一代码版本。')
        authorized(s.run("UPDATE outbox SET pack=?,stage='sending',rev=rev+1 WHERE run_id=? AND stage='ready'",
          JSON.stringify(pack), ticket.runId))
        return session
      })
    } catch (error) {
      await s.write(() => {
        const r = currentRun(s, ticket.runId, ticket.generation)
        if (r.state === 'starting' && s.get("SELECT 1 FROM outbox WHERE run_id=? AND stage='ready'", r.id)) {
          finish(s, r, 'failed', error instanceof DataError ? error.detail.code : ErrorCode.INTERNAL)
        }
      })
      throw error
    }
    try {
      await runner.open(session)
      authorized(await authorize({ ...ticket }, structuredClone(pack.code)))
      guard(s, ticket, 'starting', delivery.apiLease)
      if (isPackV2(pack)) {
        authorized(delivery.sendV2)
        const bytes = this.builder.bytes(pack)
        await delivery.sendV2(pack, bytes, (budget.serializeV2 ?? formatContext)(pack, bytes))
      } else await runner.send(pack)
      // send() resolution is not a receipt. Supervisor must call acknowledge.
    } catch (error) {
      if (!delivery.supervised) await this.unknown(ticket)
      throw error
    }
  }

  acknowledge(key: RunKey, receipt: string) {
    return this.s.write(() => this.acknowledgeInTransaction(key, receipt))
  }

  acknowledgeInTransaction(key: RunKey, receipt: string) {
    const r = currentRun(this.s, key.runId, key.generation)
    check(validText(receipt, 4096))
    authorized(this.s.run("UPDATE outbox SET stage='acked',receipt=?,rev=rev+1 WHERE run_id=? AND stage='sending'",
      receipt, r.id))
    if (r.state === 'starting') progress(this.s, r, 'running')
  }

  unknown(key: RunKey) {
    return this.s.write(() => {
      const r = currentRun(this.s, key.runId, key.generation)
      if (r.state !== 'starting' && r.state !== 'running') return
      this.s.run("UPDATE outbox SET stage='unknown',rev=rev+1 WHERE run_id=? AND stage='sending'", r.id)
      progress(this.s, r, 'reconciling', ErrorCode.DELIVERY_UNKNOWN)
    })
  }

  delta(key: RunKey, sourceSeq: number, append: string, pos = 0) {
    return this.s.write(() => this.appendInTransaction(key, append, sourceSeq, pos))
  }

  appendInTransaction(key: RunKey, append: string, sourceSeq?: number, pos = 0) {
    // Never stream model proposals into a message.
    if (this.s.get('SELECT 1 FROM run_contexts WHERE run_id=? AND patch_scope IS NOT NULL', key.runId)) return false
    return this.append(key, append, pos, sourceSeq)
  }

  publishedInTransaction(key: RunKey) {
    const { count } = this.s.one<{ count: number }>(`SELECT count(*) count FROM patch_files f
      JOIN diff_summaries d ON d.id=f.patch_id WHERE d.run_id=? AND d.stage='applied'`, key.runId)
    authorized(count > 0 && count <= 8)
    return this.append(key, '已应用 ' + count + ' 项文件改动。', 0)
  }

  private append(key: RunKey, append: string, pos: number, sourceSeq?: number) {
    const s = this.s
    const r = currentRun(s, key.runId, key.generation)
    sourceSeq ??= r.lastSourceSeq + 1
    check(Number.isSafeInteger(sourceSeq) && sourceSeq > 0 && Number.isSafeInteger(pos) && pos >= 0)
    if (r.state !== 'running') return false
    const last = s.one<{ n: number }>('SELECT count(*) n FROM message_parts WHERE message_id=?', r.replyId).n
    if (sourceSeq <= r.lastSourceSeq) {
      const prev = s.get<{ payload: string }>("SELECT payload FROM events WHERE run_id=? AND source_seq=? AND kind='reply.delta'",
        r.id, sourceSeq)
      const data = prev && JSON.parse(prev.payload)
      if (data?.append === append && data.pos === pos) return false
    }
    if (sourceSeq !== r.lastSourceSeq + 1 || pos > last) {
      progress(s, r, 'reconciling', ErrorCode.DELIVERY_UNKNOWN)
      return false
    }
    check(validText(append))
    if (pos === last) {
      s.run("INSERT INTO message_parts(message_id,pos,kind,text) VALUES(?,?,'text',?)", r.replyId, pos, append)
    } else {
      check(s.run("UPDATE message_parts SET text=text||? WHERE message_id=? AND pos=? AND kind='text'", append, r.replyId, pos))
    }
    const { rev } = s.one<{ rev: number }>(
      "UPDATE messages SET state='streaming',rev=rev+1 WHERE id=? RETURNING rev", r.replyId)
    runEvent(s, r.id, { kind: 'reply.delta', payload: { replyId: r.replyId, pos, append, rev } })
    return true
  }

  cancellation(visible: Visibility): Api['run'] {
    return { cancel: input => result(() => {
      const { runId, generation } = parse(request.cancel, input)
      return this.s.write(() => {
        authorized(visible(currentRun(this.s, runId, generation).chatId))
        return { runId, generation, state: cancelRun(this.s, runId, generation) }
      })
    }) }
  }

  unverified(key: RunKey) {
    return this.s.write(() => progress(this.s, currentRun(this.s, key.runId, key.generation),
      'stop_unverified', ErrorCode.STOP_UNVERIFIED))
  }

  reconcile(key: RunKey) {
    return this.s.write(() => {
      const r = currentRun(this.s, key.runId, key.generation)
      progress(this.s, r, 'reconciling', r.error ?? ErrorCode.STOP_UNVERIFIED)
    })
  }

  /** Trusted supervisor only, after exit, descendants, drains and filesystem
   * verification. Unresolved publication always prevents lease release. */
  settle(key: RunKey, state: Terminal, error: ErrorCode | null = null) {
    return this.s.write(() => this.settleInTransaction(key, state, error))
  }

  settleInTransaction(key: RunKey, state: Terminal, error: ErrorCode | null = null) {
    const s = this.s
    const r = currentRun(s, key.runId, key.generation)
    const patch = s.get<{ stage: string }>('SELECT stage FROM diff_summaries WHERE run_id=?', r.id)
    if (state === 'succeeded' && s.get('SELECT 1 FROM run_contexts WHERE run_id=? AND patch_scope IS NOT NULL', r.id))
      check(patch && r.outputVersionId, ErrorCode.PUBLICATION_UNCERTAIN)
    if (patch) check((patch.stage === 'applied' && r.outputVersionId && state === 'succeeded') ||
      (['aborted', 'declined'].includes(patch.stage) && state !== 'succeeded'), ErrorCode.PUBLICATION_UNCERTAIN)
    const intent = s.get<{ stage: string }>('SELECT stage FROM write_intents WHERE run_id=?', r.id)
    check(!intent || ['applied', 'aborted'].includes(intent.stage), ErrorCode.STOP_UNVERIFIED, '文件写入仍待核实。')
    check(!s.get("SELECT 1 FROM publication_checks WHERE run_id=? AND external!='[]'", r.id),
      ErrorCode.BASE_CHANGED, '文件已创建，同时检测到外部修改，请核对。')
    check(!r.outputVersionId || state === 'succeeded', ErrorCode.BASE_CHANGED, '文件已发布。')
    if (r.state === 'stopping' && r.outputVersionId) progress(s, r, 'reconciling')
    finish(s, currentRun(s, key.runId, key.generation), state, error, r.outputVersionId)
  }
}
