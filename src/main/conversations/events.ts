import { ErrorCode, isId, type Api, type RunEvent } from '@shared/contracts'
import { z } from 'zod'
import { authorized, check, result } from '../storage/errors'
import type { Changes, YxinStore } from '../storage/store'

type ChatEvent = Extract<RunEvent, { kind: 'chat.changed' }>
type RunUpdate = Exclude<RunEvent, ChatEvent>
type Update<E = RunUpdate> = E extends RunUpdate ? Pick<E, 'kind' | 'payload'> : never

const id = z.string().refine(isId)
const rev = z.int().positive()
const ref = { runId: id, generation: rev, sourceSeq: rev }
const error = z.enum(ErrorCode).nullable()
const envelope = { v: z.literal(1), chatId: id, eventSeq: rev, at: z.int().nonnegative() }
const summaryText = z.string().max(160).regex(/^[^\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]+$/u).nullable()
const chatChange = z.discriminatedUnion('reason', [
  z.strictObject({ rev, reason: z.enum(['accepted', 'members', 'settings', 'read', 'announcement',
    'groupFiles', 'diff', 'rollback', 'suggestion', 'lock']) }),
  z.strictObject({ rev, reason: z.literal('execution'), replyId: id, executionSummary: z.strictObject({
    rev, totalSteps: rev, activeLabel: summaryText, doneSummary: summaryText, hasFailure: z.boolean(),
    state: z.enum(['queued', 'starting', 'running', 'stopping', 'stop_unverified', 'reconciling',
      'succeeded', 'failed', 'cancelled']),
  }) }),
])
const persisted = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('chat.changed'), runId: z.null(), generation: z.null(), sourceSeq: z.null(),
    payload: chatChange }),
  z.strictObject({ ...envelope, ...ref, kind: z.literal('run.state'), payload: z.strictObject({
    replyId: id, state: z.enum(['queued', 'starting', 'running', 'stopping', 'stop_unverified', 'reconciling']), error,
  }) }),
  z.strictObject({ ...envelope, ...ref, kind: z.literal('reply.delta'),
    payload: z.strictObject({ replyId: id, pos: z.int().nonnegative(), append: z.string(), rev }) }),
  z.strictObject({ ...envelope, ...ref, kind: z.literal('run.finished'), payload: z.strictObject({
    replyId: id, state: z.enum(['succeeded', 'failed', 'cancelled']), rev, error, outputVersionId: id.nullable(),
  }) }),
])

function append(s: YxinStore, chatId: string, make: (seq: number) => RunEvent) {
  const { seq } = s.one<{ seq: number }>(`UPDATE conversations SET next_event_seq=next_event_seq+1
    WHERE id=? RETURNING next_event_seq-1 seq`, chatId)
  const e = make(seq)
  s.run('INSERT INTO events VALUES(?,?,1,?,?,?,?,?,?)', chatId, seq, e.runId, e.generation, e.sourceSeq,
    e.kind, JSON.stringify(e.payload), e.at)
  s.effects.events.push(e)
}

type Change = Exclude<ChatEvent['payload']['reason'], 'execution'> |
  Omit<Extract<ChatEvent['payload'], { reason: 'execution' }>, 'rev'>

export function changed(s: YxinStore, chatId: string, change: Change) {
  const { rev } = s.one<{ rev: number }>('SELECT rev FROM conversations WHERE id=?', chatId)
  const payload = chatChange.parse(typeof change === 'string' ? { reason: change, rev } : { ...change, rev })
  append(s, chatId, eventSeq => ({ v: 1, chatId, eventSeq, at: s.now(), runId: null, generation: null,
    sourceSeq: null, kind: 'chat.changed', payload }))
}

export function runEvent(s: YxinStore, runId: string, update: Update) {
  const ref = s.one<{ chatId: string; generation: number; sourceSeq: number }>(
    `UPDATE runs SET last_source_seq=last_source_seq+1 WHERE id=?
      RETURNING chat_id,generation,last_source_seq source_seq`, runId)
  append(s, ref.chatId, eventSeq => ({ v: 1, eventSeq, at: s.now(), runId, ...ref, ...update }))
}

export type Visibility = (chatId: string) => boolean

export class EventJournal {
  constructor(private readonly s: YxinStore, private readonly visible: Visibility = () => true) {}
  private readonly subscriptions = new Set<(changes: Changes) => void>()

  private listen(listener: (changes: Changes) => void) {
    this.s.listeners.add(listener)
    this.subscriptions.add(listener)
    return () => {
      this.s.listeners.delete(listener)
      this.subscriptions.delete(listener)
    }
  }

  dispose() {
    for (const listener of this.subscriptions) this.s.listeners.delete(listener)
    this.subscriptions.clear()
  }

  read(chatId: string, after: number) {
    authorized(isId(chatId) && this.visible(chatId))
    check(Number.isSafeInteger(after) && after >= 0)
    const { high } = this.s.one<{ high: number }>(
      'SELECT next_event_seq-1 high FROM conversations WHERE id=?', chatId)
    const resync = '事件游标已失效，请重新获取快照。'
    check(after <= high && high - after <= 4096, ErrorCode.RESYNC_REQUIRED, resync)
    const rows = this.s.all<Omit<RunEvent, 'payload'> & { payload: string }>(
      'SELECT * FROM events WHERE chat_id=? AND event_seq>? AND event_seq<=? ORDER BY event_seq', chatId, after, high)
    check(rows.length === high - after, ErrorCode.RESYNC_REQUIRED, resync)
    return rows.map((row): RunEvent => {
      const frame = persisted.safeParse({ ...row, payload: JSON.parse(row.payload) })
      check(frame.success, ErrorCode.RESYNC_REQUIRED, resync)
      return frame.data
    })
  }

  readonly subscribe: Api['subscribe'] = (chatId, after, onEvent) => result(() => {
    let cursor = after
    let replaying = true
    const buffered: RunEvent[] = []
    const deliver = (event: RunEvent) => {
      if (event.eventSeq <= cursor || !this.s.listeners.has(receive)) return
      if (event.eventSeq !== cursor + 1 || !this.visible(chatId)) {
        stop()
        onEvent({ ok: false, error: { code: ErrorCode.RESYNC_REQUIRED, message: '请重新获取快照。', retryable: true } })
        return
      }
      cursor++
      onEvent({ ok: true, data: structuredClone(event) })
    }
    const receive = ({ events }: Changes) => {
      for (const event of events) if (event.chatId === chatId) {
        if (replaying) buffered.push(event)
        else deliver(event)
      }
    }
    const stop = this.listen(receive)
    try {
      // No await between installing the listener and capturing H on this connection.
      for (const event of this.read(chatId, after)) deliver(event)
      for (const event of buffered) deliver(event)
      replaying = false
      return stop
    } catch (error) { stop(); throw error }
  })

  readonly subscribeChats: Api['subscribeChats'] = onChanged => result(() => {
    let pending = false
    const listener = ({ directory, events, chats }: Changes) => {
      if (pending || !(directory || events.some(e => this.visible(e.chatId)) || [...chats].some(this.visible))) return
      pending = true
      queueMicrotask(() => {
        pending = false
        if (this.s.listeners.has(listener)) {
          try { onChanged() } catch { stop() }
        }
      })
    }
    const stop = this.listen(listener)
    return stop
  })
}
