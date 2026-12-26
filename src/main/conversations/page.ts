import type { Bounds, HistoryPage, Message } from '@shared/contracts'
import type { YxinStore } from '../storage/store'
import { check } from '../storage/errors'
import { ErrorCode } from '@shared/contracts'

const visible = `FROM messages m WHERE m.chat_id=? AND NOT EXISTS
  (SELECT 1 FROM message_scope x WHERE x.message_id=m.id AND x.withdrawn<>0)`
type Key = { id: string; msgSeq: number }
export type Selection = { ids: string[]; bounds: Bounds }

function selection(rows: Key[], hasMoreBefore: boolean, hasMoreAfter: boolean): Selection {
  check(rows.every((r, i) => Number.isSafeInteger(r.msgSeq) && (!i || rows[i - 1]!.msgSeq < r.msgSeq)),
    ErrorCode.RESYNC_REQUIRED)
  return { ids: rows.map(r => r.id), bounds: { hasMoreBefore, hasMoreAfter,
    oldestLoadedMsgSeq: rows[0]?.msgSeq ?? null, newestLoadedMsgSeq: rows.at(-1)?.msgSeq ?? null } }
}

export function before(s: YxinStore, chatId: string, limit: number, cursor?: number) {
  const rows = s.all<Key>(`SELECT id,msg_seq ${visible} ${cursor ? 'AND msg_seq<?' : ''}
    ORDER BY msg_seq DESC LIMIT ?`, chatId, ...cursor ? [cursor] : [], limit + 1)
  const after = !!cursor && !!s.get(`SELECT 1 ${visible} AND msg_seq>=? LIMIT 1`, chatId, cursor)
  return selection(rows.slice(0, limit).reverse(), rows.length > limit, after)
}

export function around(s: YxinStore, chatId: string, seq: number, radius: number, id: string) {
  const side = (left: boolean) => s.all<Key>(`SELECT id,msg_seq ${visible}
    AND msg_seq${left ? '<' : '>'}? ORDER BY msg_seq ${left ? 'DESC' : 'ASC'} LIMIT ?`, chatId, seq, radius + 1)
  const prior = side(true), next = side(false)
  return selection([...prior.slice(0, radius).reverse(), { id, msgSeq: seq }, ...next.slice(0, radius)],
    prior.length > radius, next.length > radius)
}

// A frozen quote only grants a jump while both ends remain in the same
// visible binding. Use the quoting message ID too, not just a guessed seq.
export function quotedSource(s: YxinStore, chatId: string, messageId: string, sourceId: string, seq: number) {
  return s.get(`SELECT 1 FROM quote_snapshots q
    JOIN messages m ON m.id=q.source_message_id AND m.msg_seq=q.source_msg_seq AND m.chat_id=q.chat_id
    JOIN messages a ON a.id=q.message_id AND a.chat_id=q.chat_id
    JOIN conversations c ON c.id=q.chat_id LEFT JOIN workspaces w ON w.id=c.workspace_id
    JOIN message_scope x ON x.message_id=m.id JOIN message_scope y ON y.message_id=a.id
    WHERE q.chat_id=? AND q.message_id=? AND q.source_message_id=? AND q.source_msg_seq=?
    AND m.msg_seq<a.msg_seq AND m.state='complete' AND x.completed_event IS NOT NULL
    AND x.withdrawn=0 AND y.withdrawn=0 AND x.binding_rev IS w.binding_rev AND y.binding_rev IS w.binding_rev`,
  chatId, messageId, sourceId, seq)
}

export function visibleQuotes(s: YxinStore, list: Message[]) {
  for (const m of list) {
    if (m.quote && !quotedSource(s, m.chatId, m.id, m.quote.sourceMessageId, m.quote.sourceMsgSeq)) m.quote = null
  }
}

// Reuse the frozen V2 attachment and suggestion projectors, including their
// private eligibility checks. CTEs restrict their list queries only. Individual
// provenance lookups via get/one still see the actual source rows.
export function pageLists(s: YxinStore, ids: string[], sourceIds: string[]): YxinStore {
  const scoped: YxinStore = Object.create(s)
  scoped.all = (sql, ...args) => s.all(`WITH
    message_attachments AS (SELECT * FROM main.message_attachments WHERE message_id IN (SELECT value FROM json_each(?))),
    memory_suggestions AS (SELECT * FROM main.memory_suggestions WHERE run_id IN
      (SELECT r.id FROM dispatches d JOIN runs r ON r.dispatch_id=d.id WHERE d.reply_id IN (SELECT value FROM json_each(?))))
    ${sql}`, JSON.stringify(sourceIds), JSON.stringify(ids), ...args)
  return scoped
}

export type PageBody = Pick<HistoryPage, 'messages' | 'dispatches' | 'runs'>
