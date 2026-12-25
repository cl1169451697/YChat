import { randomUUID } from 'node:crypto'
import { ErrorCode, type Api, type ContactGroup } from '@shared/contracts'
import { request } from '../ipc/requests'
import { check, parse, result, revision, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'

/** Keep requested keys where possible. On collision insert just after the
 * requested key. Re-space only this group when there is no integer gap. */
export function sortKey(s: YxinStore, key: number, id: string, groupId?: string | null) {
  const table = groupId === undefined ? 'contact_groups' : 'contacts'
  const rows = s.all<{ id: string; sortKey: number; rev: number }>(`SELECT id,sort_key,rev FROM ${table}
    WHERE id<>? ${groupId === undefined ? '' : 'AND group_id IS ? AND archived_at IS NULL'} ORDER BY sort_key,id`,
  id, ...groupId === undefined ? [] : [groupId])
  const i = rows.findLastIndex(row => row.sortKey === key)
  if (i === -1) return key
  const next = rows[i + 1]
  if (!next && Number.isSafeInteger(key + 1024)) return key + 1024
  if (next && next.sortKey - key > 1) return Math.floor(key / 2 + next.sortKey / 2)
  rows.forEach((row, n) => {
    const spaced = (n + (n > i ? 2 : 1)) * 1024
    if (spaced !== row.sortKey) check(s.run(`UPDATE ${table} SET sort_key=?,rev=rev+1 WHERE id=? AND rev=?`,
      spaced, row.id, row.rev), ErrorCode.REV_CONFLICT)
  })
  return (i + 2) * 1024
}

export class ContactGroupService {
  constructor(private readonly s: YxinStore) {}

  impact(groupId: string) {
    return this.s.one<{ count: number }>('SELECT count(*) count FROM contacts WHERE group_id=? AND archived_at IS NULL', groupId).count
  }

  readonly apply: Api['groups']['apply'] = input => result(() => {
    const op = parse(request.group, input)
    const s = this.s
    return s.write(() => {
      const id = op.op === 'create' ? randomUUID() : op.id
      if (op.op !== 'create') revision(op.expectedRev, s.one<ContactGroup>('SELECT rev FROM contact_groups WHERE id=?', id).rev)
      s.effects.directory = true
      if (op.op === 'delete') {
        const max = s.one<{ last: number }>('SELECT coalesce(max(sort_key),0) last FROM contacts WHERE group_id IS NULL').last
        const members = s.all<{ id: string; rev: number }>('SELECT id,rev FROM contacts WHERE group_id=? ORDER BY sort_key,id', id)
        members.forEach((c, i) => {
          const key = max + (i + 1) * 1024
          check(Number.isSafeInteger(key))
          check(s.run('UPDATE contacts SET group_id=NULL,sort_key=?,rev=rev+1 WHERE id=? AND rev=?', key, c.id, c.rev))
        })
        check(s.run('DELETE FROM contact_groups WHERE id=? AND rev=?', id, op.expectedRev))
        return { id, group: null }
      }
      const name = validText(op.value.name.normalize('NFKC').trim().replace(/\s+/gu, ' '), 512)
      const nameKey = name.toLowerCase()
      check(name && nameKey !== '未分组')
      check(!s.get('SELECT 1 FROM contact_groups WHERE name_key=? AND id<>?', nameKey, id),
        ErrorCode.DUPLICATE_NAME, '分组名称已存在。')
      const key = sortKey(s, op.value.sortKey, id)
      if (op.op === 'create') s.run('INSERT INTO contact_groups(id,name,name_key,sort_key) VALUES(?,?,?,?)', id, name, nameKey, key)
      else check(s.run('UPDATE contact_groups SET name=?,name_key=?,sort_key=?,rev=rev+1 WHERE id=? AND rev=?',
        name, nameKey, key, id, op.expectedRev))
      return { id, group: s.one<ContactGroup>('SELECT * FROM contact_groups WHERE id=?', id) }
    })
  })
}
