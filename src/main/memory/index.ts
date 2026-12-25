import { randomUUID } from 'node:crypto'
import { ErrorCode, MEMORY_PHRASES, type Additions, type MemorySuggestion, type Preference } from '@shared/contracts'
import { changed, type Visibility } from '../conversations/events'
import { invalidate } from '../conversations/run-state'
import { request, validPayload } from '../ipc/requests'
import type { DocumentStore } from '../storage/documents'
import { authorized, check, parse, result, revision } from '../storage/errors'
import type { YxinStore } from '../storage/store'

function preference(text: string): Preference | null {
  const match = /^(?:以后(?:请|记住[，,：:]?)?|请记住[，,：:]?|统一采用|长期规范[，,：:]?|我偏好|默认)(?:请|默认)?(用中文回复|用中文回答|中文回复|中文回答|用英文回复|用英文回答|英文回复|英文回答|简短回答|简洁回答|回答请简洁|详细回答|回答请详细)[。！!]?$/u.exec(text.trim())
  if (!match) return null
  const phrase = match[1]!
  return phrase.includes('中文') ? 'zh' : phrase.includes('英文') ? 'en' :
    phrase.includes('详细') ? 'detailed' : 'brief'
}

// Reconstruct provenance, never accept a candidate string from the runner or the window.
function eligible(s: YxinStore, runId: string) {
  const row = s.get<{ text: string; chatId: string; inputId: string; contactId: string; personaRev: number }>(`
    SELECT part.text,d.chat_id,d.input_id,d.contact_id,d.persona_rev FROM run_contexts k
    JOIN runs r ON r.id=k.run_id JOIN dispatches d ON d.id=r.dispatch_id
    JOIN sessions t ON t.id=r.session_id JOIN contacts c ON c.id=d.contact_id
    JOIN personas p ON p.contact_id=c.id JOIN members b ON b.chat_id=d.chat_id AND b.contact_id=c.id
    JOIN conversations a ON a.id=d.chat_id LEFT JOIN workspaces w ON w.id=a.workspace_id
    JOIN messages m ON m.id=d.input_id JOIN message_scope x ON x.message_id=m.id
    JOIN message_scope y ON y.message_id=d.reply_id JOIN message_parts part ON part.message_id=m.id AND part.kind='text'
    WHERE r.id=? AND r.state='succeeded' AND d.mode='read' AND t.local_user=? AND c.archived_at IS NULL
    AND p.rev=d.persona_rev AND b.left_seq IS NULL AND b.joined_seq=d.joined_seq AND m.msg_seq>=b.joined_seq
    AND x.withdrawn=0 AND y.withdrawn=0 AND x.binding_rev IS w.binding_rev AND d.binding_rev IS w.binding_rev
    AND m.author_contact_id IS NULL AND m.state='complete' AND m.chat_id=d.chat_id
    AND (SELECT count(*) FROM dispatches WHERE input_id=m.id)=1
    AND (SELECT count(*) FROM message_parts WHERE message_id=m.id AND kind<>'mention')=1
    AND (a.kind='project' OR NOT EXISTS(SELECT 1 FROM mentions WHERE message_id=m.id))
    AND NOT EXISTS(SELECT 1 FROM quote_snapshots WHERE message_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM message_attachments WHERE message_id=m.id)`, runId, s.localUser)
  if (!row || row.text.length > 64) return null
  const category = preference(row.text)
  if (!category) return null
  const { chatId, inputId, contactId, personaRev } = row
  return { chatId, inputId, contactId, personaRev, preference: category }
}

export function suggestInTransaction(s: YxinStore, runId: string) {
  const source = eligible(s, runId)
  if (!source) return
  // Only the accepted pack can prove which version and preferences were in effect.
  const pack = s.get<{ memory: string }>(`SELECT json_extract(pack,'$.memory') memory FROM outbox
    WHERE run_id=? AND json_extract(pack,'$.persona.rev')=?`, runId, source.personaRev)
  if (!pack || typeof pack.memory !== 'string') return
  const choices = source.preference === 'zh' || source.preference === 'en'
    ? [...MEMORY_PHRASES.zh, ...MEMORY_PHRASES.en] : [...MEMORY_PHRASES.brief, ...MEMORY_PHRASES.detailed]
  if (choices.some(text => pack.memory.includes(text))) return
  s.run(`INSERT INTO memory_suggestions(id,run_id,persona_rev,preference,stage,expires_at)
    VALUES(?,?,?,?,'pending',?)`, randomUUID(), runId, source.personaRev, source.preference, s.now() + 86_400_000)
  changed(s, source.chatId, 'suggestion')
}

type Row = { id: string; runId: string; rev: number; preference: Preference; personaRev: number }

function pending(s: YxinStore, row: Row): (MemorySuggestion & { chatId: string }) | null {
  const source = eligible(s, row.runId)
  if (!source || source.preference !== row.preference || source.personaRev !== row.personaRev) return null
  return { ...source, id: row.id, rev: row.rev, status: 'pending',
    content: MEMORY_PHRASES[row.preference][0] } as MemorySuggestion & { chatId: string }
}

export function suggestions(s: YxinStore, chatId: string) {
  const map = new Map<string, MemorySuggestion>()
  for (const row of s.all<Row & { replyId: string }>(`SELECT m.*,d.reply_id FROM memory_suggestions m
    JOIN runs r ON r.id=m.run_id JOIN dispatches d ON d.id=r.dispatch_id
    WHERE r.chat_id=? AND m.stage='pending' AND m.expires_at>?`, chatId, s.now())) {
    const view = pending(s, row)
    if (view) {
      const { chatId: _chat, ...suggestion } = view
      map.set(row.replyId, suggestion)
    }
  }
  return map
}

export class MemorySuggestionService {
  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore, private readonly visible: Visibility) {}

  readonly decideSuggestion: Additions['contacts']['decideSuggestion'] = input => result(() => {
    check(validPayload([input]))
    const op = parse(request.decideSuggestion, input)
    const { s, docs } = this
    return s.enqueue(() => {
      const prior = docs.persona(op.contactId)
      const verify = () => {
        revision(op.expectedPersonaRev, docs.persona(op.contactId).rev)
        const row = s.get<Row>("SELECT * FROM memory_suggestions WHERE id=? AND stage='pending' AND expires_at>?",
          op.suggestionId, s.now())
        const card = row && pending(s, row)
        authorized(card && card.contactId === op.contactId && this.visible(card.chatId))
        revision(op.expectedRev, card.rev)
        return card
      }
      const card = verify()
      const remember = op.action === 'remember'
      const status = remember ? 'accepted' as const : 'dismissed' as const
      const phrase = remember ? op.editedContent ?? card.content : card.content
      check(MEMORY_PHRASES[card.preference].some(item => item === phrase))
      const memory = remember ? docs.read(prior, 'memory') : ''
      const file = remember ? docs.stage(op.contactId, 'memory',
        memory + (memory && !memory.endsWith('\n') ? '\n' : '') + phrase, prior.memory) : null
      if (file) docs.read(prior, 'memory')
      const rev = s.tx(() => {
        verify()
        check(s.run(`UPDATE memory_suggestions SET stage=?,rev=rev+1 WHERE id=? AND rev=? AND stage='pending'`,
          status, card.id, card.rev), ErrorCode.REV_CONFLICT)
        if (file) {
          docs.commit(file, prior)
          invalidate(s, { contactId: op.contactId, queuedOnly: true })
        }
        changed(s, card.chatId, 'suggestion')
        return docs.persona(op.contactId).rev
      })
      if (file) docs.refresh(file)
      return { rev, status }
    })
  })
}
