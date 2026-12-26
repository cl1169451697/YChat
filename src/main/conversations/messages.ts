import { ErrorCode, type Message, type MessagePart, type QuoteSnapshot } from '@shared/contracts'
import { request } from '../ipc/requests'
import { check, parse } from '../storage/errors'
import type { YxinStore } from '../storage/store'

export function saveParts(s: YxinStore, id: string, parts: MessagePart[]) {
  parts.forEach((part, pos) => {
    s.run('INSERT INTO message_parts(message_id,pos,kind,text,language,contact_id) VALUES(?,?,?,?,?,?)',
      id, pos, part.kind, part.kind === 'mention' ? null : part.text, part.kind === 'code' ? part.language : null,
      part.kind === 'mention' ? part.contactId : null)
  })
}

export function saveQuote(s: YxinStore, chatId: string, id: string, q: QuoteSnapshot) {
  s.run('INSERT INTO quote_snapshots VALUES(?,?,?,?,?,?,?,?,?,?)', id, chatId, q.sourceMessageId, q.sourceMsgSeq,
    q.sourceRev, q.authorContactId, q.authorName, JSON.stringify(q.parts), q.capturedAt, q.codeVersionId)
}

interface Row extends Omit<Message, 'parts' | 'quote'> {
  kind: MessagePart['kind'] | null
  text: string
  language: string
  contactId: string
  quoted: string | null
}

export function messages(s: YxinStore, chatId: string, id?: string | string[]) {
  const filter = Array.isArray(id) ? 'AND m.id IN (SELECT value FROM json_each(?))' : id ? 'AND m.id=?' : ''
  const rows = s.all<Row>(`SELECT m.id,m.chat_id,m.msg_seq,m.client_msg_id,m.author_contact_id,m.author_name,
    m.created_at,m.rev,m.state,p.kind,p.text,p.language,p.contact_id,
    CASE WHEN q.message_id IS NOT NULL AND coalesce(p.pos,0)=0 THEN
      json_object('sourceMessageId',q.source_message_id,'sourceMsgSeq',q.source_msg_seq,'sourceRev',q.source_rev,
      'authorContactId',q.author_contact_id,'authorName',q.author_name,'parts',json(q.parts),
      'capturedAt',q.captured_at,'codeVersionId',q.code_version_id) END quoted
    FROM messages m LEFT JOIN message_parts p ON m.id=p.message_id LEFT JOIN quote_snapshots q ON m.id=q.message_id
    WHERE m.chat_id=? ${filter} ORDER BY m.msg_seq,p.pos`, chatId,
  ...id ? [Array.isArray(id) ? JSON.stringify(id) : id] : [])
  const list: Message[] = []
  for (const { kind, text, language, contactId, quoted, ...base } of rows) {
    if (list.at(-1)?.id !== base.id) {
      const quote: QuoteSnapshot | null = quoted ? JSON.parse(quoted) : null
      if (quote) quote.parts = parse(request.send.shape.parts, quote.parts)
      list.push({ ...base, parts: [], quote })
    }
    if (kind) list.at(-1)!.parts.push(kind === 'mention' ? { kind, contactId } :
      kind === 'code' ? { kind, language, text } : { kind, text })
  }
  return list
}

export function quoteFor(s: YxinStore, chatId: string, sourceId: string, from: number, cut: number,
  bindingRev: number | null, at: number): QuoteSnapshot {
  const source = messages(s, chatId, sourceId)[0]
  const scope = s.get<{ codeVersionId: string | null }>(`SELECT r.output_version_id code_version_id FROM message_scope x
    LEFT JOIN dispatches d ON d.reply_id=x.message_id LEFT JOIN runs r ON r.dispatch_id=d.id
    WHERE x.message_id=? AND x.withdrawn=0 AND x.binding_rev IS ? AND x.completed_event IS NOT NULL`, sourceId, bindingRev)
  check(scope && source && source.state === 'complete' && source.msgSeq >= from && source.msgSeq <= cut,
    ErrorCode.QUOTE_UNAVAILABLE, '引用已失效或对部分接收者不可见。')
  return { sourceMessageId: source.id, sourceMsgSeq: source.msgSeq, sourceRev: source.rev,
    authorContactId: source.authorContactId, authorName: source.authorName, parts: source.parts,
    capturedAt: at, codeVersionId: scope.codeVersionId }
}
