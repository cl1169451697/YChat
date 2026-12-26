import { ErrorCode, type ApiView, type Conversation, type Message, type MessagePart } from '@shared/contracts'
import { authorized, check } from '../storage/errors'
import type { YxinStore } from '../storage/store'

export interface Target {
  contactId: string
  displayName: string
  joinedSeq: number
  personaRev: number
  endpointId: string
  configRev: number
}

export class MentionRouter {
  constructor(private readonly s: YxinStore, private readonly api?: (id: string, rev: number) => ApiView) {}

  route(chat: Conversation, input: Pick<Message, 'authorContactId' | 'parts'>): Target[] {
    if (input.authorContactId !== null) return []
    const ids = new Set(input.parts.filter((p): p is Extract<MessagePart, { kind: 'mention' }> =>
      p.kind === 'mention').map(p => p.contactId))
    if (chat.kind === 'dm') {
      ids.add(chat.dmContactId)
      authorized(ids.size === 1)
      check(this.s.one<{ n: number }>('SELECT count(*) n FROM members WHERE chat_id=? AND left_seq IS NULL', chat.id).n === 1,
        ErrorCode.UNAUTHORIZED, '私聊联系人不可用。')
    }
    return [...ids].map(id => {
      const row = this.s.get<Target & { provider: string }>(`SELECT e.provider,m.contact_id,m.joined_seq,c.display_name,c.endpoint_id,
        e.config_rev,p.rev persona_rev FROM members m JOIN contacts c ON c.id=m.contact_id
        JOIN endpoints e ON e.id=c.endpoint_id JOIN personas p ON p.contact_id=c.id
        WHERE m.chat_id=? AND m.contact_id=? AND m.left_seq IS NULL AND c.archived_at IS NULL
        AND e.provider IN ('codex','antigravity','claude-code','api')`, chat.id, id)
      authorized(row)
      const { provider, ...target } = row
      if (provider === 'api') {
        authorized(this.api)
        this.api(target.endpointId, target.configRev)
      }
      return target
    })
  }
}
