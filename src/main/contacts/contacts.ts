import { randomUUID } from 'node:crypto'
import { ErrorCode, type Api, type ApiV2, type ApiV3, type ApiView, type ContactViewV3, type EndpointViewV3,
  type ArchivedContactMin, type Contact, type ContactChange,
  type ContactView, type Remove, type Result } from '@shared/contracts'
import { changed } from '../conversations/events'
import { invalidate } from '../conversations/run-state'
import { MemoryConflicts } from '../memory/conflicts'
import { request, validPayload } from '../ipc/requests'
import type { AvatarStore } from '../storage/avatars'
import { MirrorConflict, type DocumentStore } from '../storage/documents'
import { authorized, check, parse, result, revision, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { cliViews, type DataWindow } from '../onboarding'
import { windowGuard } from '../onboarding/window'
import { sortKey } from './groups'

export function active(s: YxinStore, id: string) {
  const c = s.get<Contact>('SELECT * FROM contacts WHERE id=? AND archived_at IS NULL', id)
  authorized(c)
  return c
}

export class ContactService {
  readonly conflicts: MemoryConflicts

  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore, private readonly avatars: AvatarStore,
    private readonly phase2 = false, epoch?: () => number) {
    this.conflicts = new MemoryConflicts(s, docs, phase2, epoch)
    this.apply = this.apply.bind(this)
  }

  apply(input: ContactChange): Promise<Result<ContactView>>
  apply(input: Remove): Promise<Result<ArchivedContactMin>>
  apply(input: ContactChange | Remove) {
    return result<ContactView | ArchivedContactMin>(() => {
      const op = parse(request.contact, input)
      return this.s.enqueue(() => op.op === 'delete' ? this.archive(op) : this.save(op))
    })
  }

  // Opt in only for the V3 window. Legacy contact writes remain CLI-only.
  applyV3(win: DataWindow, apis: () => ApiView[],
    confirm: (from: EndpointViewV3 | null, to: EndpointViewV3) => Promise<boolean>): ApiV3['contacts']['apply'] {
    const guard = windowGuard(this.s, win)
    const { s } = this
    const save = this.save.bind(this), archive = this.archive.bind(this)
    function apply(input: ContactChange): Promise<Result<ContactViewV3>>
    function apply(input: Remove): Promise<Result<ArchivedContactMin>>
    function apply(input: ContactChange | Remove) {
      return result<ContactViewV3 | ArchivedContactMin>(async () => {
        check(validPayload([input]))
        const op = parse(request.contact, input)
        guard(true)
        if (op.op === 'delete') return s.enqueue(() => { guard(); return archive(op) })
        const directory = () => [...cliViews(s), ...apis()]
        const options = directory()
        const prior = op.op === 'update' ? active(s, op.id) : undefined
        if (prior && op.op === 'update') revision(op.expectedRev, prior.rev)
        const from = options.find(e => e.id === prior?.endpointId) ?? null
        const to = options.find(e => e.id === op.value.endpointId)
        const removed = !to && prior?.endpointId === op.value.endpointId
        authorized(to || removed)
        if (prior && to && prior.endpointId !== to.id) authorized(await confirm(from, to))
        return s.enqueue(() => {
          const contact = save(op, () => {
            guard()
            const latest = directory().find(e => e.id === op.value.endpointId)
            check(removed ? !latest : latest && latest.rev === to?.rev, ErrorCode.REV_CONFLICT)
          })
          return { ...contact, endpointRemoved: removed }
        })
      })
    }
    return apply
  }

  private save(op: ContactChange, verify?: () => void): ContactView {
    const { s, docs } = this
    const id = op.op === 'create' ? randomUUID() : op.id
    const { endpointId, groupId, instructions, avatarAssetId } = op.value
    const displayName = validText(op.value.displayName.trim(), 512)
    check(displayName)
    const profileText = JSON.stringify({ instructions: validText(instructions) })
    const validate = () => {
      if (op.op === 'update') revision(op.expectedRev, active(s, id).rev)
      if (verify) verify()
      else authorized(s.get("SELECT 1 FROM endpoints WHERE id=? AND provider IN ('codex','antigravity','claude-code')", endpointId))
      if (groupId) check(s.get('SELECT 1 FROM contact_groups WHERE id=?', groupId), ErrorCode.NOT_FOUND)
      if (avatarAssetId) authorized(this.avatars.allowed(avatarAssetId))
    }
    validate()
    const prior = op.op === 'update' ? docs.persona(id) : undefined
    const profile = !prior || docs.read(prior, 'profile') !== instructions
      ? docs.stage(id, 'profile', profileText, prior?.profile) : null
    const memory = op.op === 'create' ? docs.stage(id, 'memory', op.value.initialMemory ?? '') : null
    if (profile && prior) docs.read(prior, 'profile')
    const saved = s.tx(() => {
      validate()
      const key = sortKey(s, op.value.sortKey, id, groupId)
      if (op.op === 'create') {
        check(memory && profile)
        s.run(`INSERT INTO contacts(id,endpoint_id,group_id,display_name,avatar_asset_id,sort_key)
          VALUES(?,?,?,?,?,?)`, id, endpointId, groupId, displayName, avatarAssetId, key)
        docs.commit(profile)
        docs.commit(memory)
        s.run(`INSERT INTO personas(contact_id,profile_doc,profile_version,memory_doc,memory_version)
          VALUES(?,?,1,?,1)`, id, profile.docId, memory.docId)
      } else {
        const old = active(s, id)
        check(s.run(`UPDATE contacts SET endpoint_id=?,group_id=?,display_name=?,avatar_asset_id=?,sort_key=?,rev=rev+1
          WHERE id=? AND rev=?`, endpointId, groupId, displayName, avatarAssetId, key, id, op.expectedRev))
        if (profile) docs.commit(profile, prior)
        if (profile || old.endpointId !== endpointId) invalidate(s, { contactId: id, queuedOnly: old.endpointId === endpointId })
        if (old.displayName !== displayName) {
          const dm = s.get<{ id: string }>('UPDATE conversations SET title=?,rev=rev+1 WHERE dm_contact_id=? RETURNING id',
            displayName, id)
          if (dm) changed(s, dm.id, 'settings')
        }
      }
      s.effects.directory = true
      return { ...active(s, id), archivedAt: null, instructions }
    })
    this.avatars.bound(avatarAssetId)
    if (profile) docs.refresh(profile, ...(memory ? [memory] : []))
    return saved
  }

  private archive({ id, expectedRev }: Remove): ArchivedContactMin {
    const s = this.s
    return s.tx(() => {
      const contact = active(s, id)
      revision(expectedRev, contact.rev)
      const archivedAt = s.now()
      check(s.run('UPDATE contacts SET archived_at=?,rev=rev+1 WHERE id=? AND rev=?', archivedAt, id, expectedRev))
      invalidate(s, { contactId: id })
      const chats = s.all<{ chatId: string }>('SELECT chat_id FROM members WHERE contact_id=? AND left_seq IS NULL', id)
      for (const { chatId } of chats) {
        const { boundary } = s.one<{ boundary: number }>(`UPDATE conversations SET member_rev=member_rev+1,rev=rev+1
          WHERE id=? RETURNING next_msg_seq boundary`, chatId)
        s.run('UPDATE members SET left_seq=?,rev=rev+1 WHERE chat_id=? AND contact_id=? AND left_seq IS NULL', boundary, chatId, id)
        invalidate(s, { chatId, queuedOnly: true })
        changed(s, chatId, 'members')
      }
      s.effects.directory = true
      return { id, displayName: contact.displayName, avatarAssetId: contact.avatarAssetId, archivedAt }
    })
  }

  // Phase 1 clients require the archive diagnostic for interrupted saves.
  // The v2 bridge never receives an archive name, including on failed writes.
  private memoryAccess<T>(fn: () => T) {
    return this.s.enqueue(() => {
      try { return fn() }
      catch (error) {
        if (!this.phase2 && error instanceof MirrorConflict && this.s.get(
          'SELECT 1 FROM memory_archives WHERE name=? AND installation=1', error.archive))
          error.detail.message += ' ' + error.archive
        throw error
      }
    })
  }

  readonly readMemory: ApiV2['contacts']['readMemory'] = input => result(() => {
    check(validPayload([input]))
    const { contactId } = parse(request.readMemory, input)
    return this.memoryAccess(() => {
      const p = this.docs.persona(contactId)
      return this.conflicts.read(p)
    })
  })

  readonly writeMemory: Api['contacts']['writeMemory'] = input => result(() => {
    check(validPayload([input]))
    const { contactId, expectedRev, memory } = parse(request.writeMemory, input)
    const { s, docs } = this
    return this.memoryAccess(() => {
      const prior = docs.persona(contactId)
      revision(expectedRev, prior.rev)
      docs.read(prior, 'memory')
      const file = docs.stage(contactId, 'memory', memory, prior.memory)
      docs.read(prior, 'memory')
      const rev = s.tx(() => {
        docs.commit(file, prior)
        invalidate(s, { contactId, queuedOnly: true })
        return docs.persona(contactId).rev
      })
      docs.refresh(file)
      return { rev }
    })
  })
}
