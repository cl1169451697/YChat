import { randomUUID } from 'node:crypto'
import { isAbsolute, parse as parsePath, resolve } from 'node:path'
import { nestedPaths, pathKey } from '../platform/paths'
import { ErrorCode, isId, type Api, type ChatOp, type Conversation, type Workspace } from '@shared/contracts'
import { active } from '../contacts/contacts'
import { request } from '../ipc/requests'
import { authorized, check, parse, result, revision, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { changed, type Visibility } from './events'
import { invalidate } from './run-state'

export type Grant = Pick<Workspace, 'canonicalPath' | 'displayPath' | 'physicalKey' | 'grantRef'> & { revalidate?: () => void }
export type Redeem = (pickId: string) => Promise<Grant | null>
export const chatColumns = 'id,kind,title,dm_contact_id,workspace_id,member_rev,next_msg_seq,next_event_seq,last_read_msg_seq,rev'

export function chatById(s: YxinStore, id: string) {
  return s.one<Conversation>(`SELECT ${chatColumns} FROM conversations WHERE id=?`, id)
}

function bind(s: YxinStore, grant: Grant) {
  grant.revalidate?.()
  const { canonicalPath: path, displayPath, physicalKey, grantRef } = grant
  authorized(isAbsolute(path) && resolve(path) === path && path !== parsePath(path).root && isId(grantRef) && physicalKey)
  check(/^…\/[^/\\\x00-\x1f]+$/u.test(displayPath), ErrorCode.UNSAFE_PATH)
  check(!nestedPaths(path, s.root), ErrorCode.UNSAFE_PATH)
  for (const prior of s.all<Workspace>('SELECT * FROM workspaces')) {
    if (prior.physicalKey === physicalKey) {
      check(pathKey(prior.canonicalPath) === pathKey(path), ErrorCode.BASE_CHANGED, '目录身份已变化。')
      return prior.id
    }
    check(!nestedPaths(prior.canonicalPath, path), ErrorCode.BASE_CHANGED, '目录重叠或身份已变化。')
  }
  const id = randomUUID()
  s.run('INSERT INTO workspaces(id,canonical_path,display_path,physical_key,grant_ref) VALUES(?,?,?,?,?)',
    id, path, displayPath, physicalKey, grantRef)
  return id
}

/** Main-only grant rotation after the directory service has reverified
 * physical identity. A different root must be bound to a new chat. */
export class WorkspaceStore {
  constructor(private readonly s: YxinStore) {}

  get(id: string) {
    return this.s.one<Workspace>(`SELECT id,canonical_path,physical_key,display_path,grant_ref,binding_rev,rev
      FROM workspaces WHERE id=?`, id)
  }

  updateGrant(id: string, expectedRev: number, grant: Grant) {
    return this.s.write(() => {
      const old = this.get(id)
      revision(expectedRev, old.rev)
      check(old.physicalKey === grant.physicalKey && pathKey(old.canonicalPath) === pathKey(grant.canonicalPath),
        ErrorCode.BASE_CHANGED, '请为新目录创建群聊。')
      authorized(isId(grant.grantRef))
      check(this.s.run('UPDATE workspaces SET grant_ref=?,binding_rev=binding_rev+1,rev=rev+1 WHERE id=? AND rev=?',
        grant.grantRef, id, expectedRev))
      for (const chat of this.s.all<{ id: string }>('SELECT id FROM conversations WHERE workspace_id=?', id)) {
        invalidate(this.s, { chatId: chat.id })
        this.s.run('UPDATE conversations SET rev=rev+1 WHERE id=?', chat.id)
        changed(this.s, chat.id, 'settings')
      }
      return this.get(id)
    })
  }
}

function joinMember(s: YxinStore, chatId: string, contactId: string, boundary: number) {
  // A leave/rejoin at the very same empty boundary reuses the interval only.
  check(s.run(`INSERT INTO members(chat_id,contact_id,joined_seq) VALUES(?,?,?)
    ON CONFLICT(chat_id,contact_id,joined_seq) DO UPDATE SET left_seq=NULL,rev=rev+1
    WHERE members.left_seq=excluded.joined_seq`, chatId, contactId, boundary))
}

function title(value: string) {
  const text = validText(value.trim(), 512)
  check(text)
  return text
}

function validateMembers(s: YxinStore, ids: string[]) {
  check(new Set(ids).size === ids.length && ids.length <= 512)
  for (const id of ids) active(s, id)
}

export class ConversationService {
  constructor(private readonly s: YxinStore, private readonly redeem?: Redeem, private readonly visible: Visibility = () => true) {}

  readonly apply: Api['conversation']['apply'] = input => result(async () => {
    const op = parse(request.conversation, input)
    let grant: Grant | null = null
    if (op.op === 'create' && op.value.kind === 'project') {
      authorized(this.redeem)
      grant = await this.redeem(op.value.pickId)
      authorized(grant)
    }
    return this.s.write(() => {
      if (op.op === 'create') return this.create(op.value, grant)
      authorized(this.visible(op.id))
      const chat = chatById(this.s, op.id)
      if (op.op === 'read') {
        check(op.throughMsgSeq < chat.nextMsgSeq)
        if (op.throughMsgSeq > chat.lastReadMsgSeq) {
          this.s.run('UPDATE conversations SET last_read_msg_seq=max(last_read_msg_seq,?) WHERE id=?', op.throughMsgSeq, op.id)
          changed(this.s, op.id, 'read')
        }
      } else {
        authorized(chat.kind === 'project')
        revision(op.expectedRev, chat.rev)
        revision(op.value.expectedMemberRev, chat.memberRev)
        this.update(chat, op.value)
      }
      return chatById(this.s, op.id)
    })
  })

  private create(value: Extract<ChatOp, { op: 'create' }>['value'], grant: Grant | null) {
    const s = this.s
    const id = randomUUID()
    if (value.kind === 'dm') {
      const c = active(s, value.contactId)
      const existing = s.get<{ id: string }>('SELECT id FROM conversations WHERE dm_contact_id=?', c.id)
      if (existing) {
        authorized(this.visible(existing.id))
        return chatById(s, existing.id)
      }
      s.run("INSERT INTO conversations(id,kind,title,dm_contact_id) VALUES(?,'dm',?,?)", id, c.displayName, c.id)
      joinMember(s, id, c.id, 1)
    } else {
      authorized(grant)
      validateMembers(s, value.memberIds)
      const workspaceId = bind(s, grant)
      s.run("INSERT INTO conversations(id,kind,title,workspace_id) VALUES(?,'project',?,?)", id, title(value.title), workspaceId)
      for (const contactId of value.memberIds) joinMember(s, id, contactId, 1)
    }
    s.effects.chats.add(id)
    return chatById(s, id)
  }

  private update(chat: Conversation, value: Extract<ChatOp, { op: 'update' }>['value']) {
    const s = this.s
    validateMembers(s, value.memberIds)
    const next = new Set(value.memberIds)
    const old = s.all<{ contactId: string }>('SELECT contact_id FROM members WHERE chat_id=? AND left_seq IS NULL', chat.id)
    let membership = false
    for (const { contactId } of old) {
      if (next.delete(contactId)) continue
      membership = true
      s.run('UPDATE members SET left_seq=?,rev=rev+1 WHERE chat_id=? AND contact_id=? AND left_seq IS NULL',
        chat.nextMsgSeq, chat.id, contactId)
      invalidate(s, { chatId: chat.id, contactId })
    }
    for (const contactId of next) {
      membership = true
      joinMember(s, chat.id, contactId, chat.nextMsgSeq)
    }
    if (membership) invalidate(s, { chatId: chat.id, queuedOnly: true })
    check(s.run(`UPDATE conversations SET title=?,rev=rev+1,member_rev=member_rev+?
      WHERE id=? AND rev=? AND member_rev=?`, title(value.title), Number(membership), chat.id, chat.rev, chat.memberRev))
    changed(s, chat.id, membership ? 'members' : 'settings')
  }
}
