import { ErrorCode, type Additions, type AnnouncementState, type AnnouncementView } from '@shared/contracts'
import { chatById } from '../conversations/conversations'
import { changed, type Visibility } from '../conversations/events'
import { cancelRun } from '../conversations/run-state'
import { request, validPayload } from '../ipc/requests'
import { protectedContent } from '../storage/content'
import type { DocumentStore } from '../storage/documents'
import { authorized, check, parse, result, revision } from '../storage/errors'
import type { YxinStore } from '../storage/store'

function state(s: YxinStore, id: string) {
  return s.get<AnnouncementState>('SELECT * FROM announcement_state WHERE chat_id=?', id)
}

// Verify the immutable version and its mirror outside the snapshot transaction.
export function announcementViews(s: YxinStore, docs: DocumentStore, visible: Visibility) {
  const map = new Map<string, { rev: number; preview: string | null; updatedAt: number | null; unread: boolean }>()
  for (const row of s.all<AnnouncementState>('SELECT * FROM announcement_state')) {
    if (!visible(row.chatId)) continue
    let preview: string | null
    try {
      const value = docs.readAnnouncement(row.chatId)
      check(value.rev === row.version)
      const clean = value.text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
      preview = protectedContent(value.text) ? '内容受限' : [...clean].slice(0, 80).join('') || null
    } catch { preview = '公告暂不可用' }
    map.set(row.chatId, { rev: row.version, updatedAt: row.updatedAt, preview,
      unread: !!preview && row.seenRev < row.version })
  }
  return map
}

export class AnnouncementService {
  private readonly reads = new Map<string, { rev: number; epoch: number }>()
  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore, private readonly visible: Visibility,
    private readonly epoch: () => number = () => 0) {}

  private project(id: string) {
    authorized(this.visible(id))
    const chat = chatById(this.s, id)
    authorized(chat.kind === 'project')
    return chat
  }

  readonly read: Additions['announcement']['read'] = input => result(() => {
    check(validPayload([input]))
    const { chatId, seenRev } = parse(request.announcementRead, input)
    const { s, docs } = this
    return s.enqueue((): AnnouncementView => {
      const chatRev = this.project(chatId).rev
      const { rev, text: content } = docs.readAnnouncement(chatId)
      const current = state(s, chatId)
      if (seenRev !== undefined) {
        revision(seenRev, rev)
        const read = this.reads.get(chatId)
        authorized(read?.rev === rev && read.epoch === this.epoch() && current)
        if (current.seenRev < rev) s.tx(() => {
          this.project(chatId)
          check(s.run('UPDATE announcement_state SET seen_rev=? WHERE chat_id=? AND version=? AND seen_rev<?',
            rev, chatId, rev, rev), ErrorCode.REV_CONFLICT)
          changed(s, chatId, 'announcement')
        })
      }
      this.reads.set(chatId, { rev, epoch: this.epoch() })
      return { chatId, chatRev, rev, content, updatedAt: current?.updatedAt ?? null }
    })
  })

  readonly update: Additions['announcement']['update'] = input => result(() => {
    check(validPayload([input]))
    const { chatId, expectedChatRev, expectedRev, content } = parse(request.announcementUpdate, input)
    const { s, docs } = this
    return s.enqueue(() => {
      const verify = () => {
        revision(expectedChatRev, this.project(chatId).rev)
        const prior = docs.announcement(chatId)
        revision(expectedRev, prior?.version ?? 0)
        return prior
      }
      const previous = verify()
      docs.readAnnouncement(chatId)
      const file = docs.stage(chatId, 'announcement', content, previous)
      docs.readAnnouncement(chatId)
      const updatedAt = s.now()
      s.tx(() => {
        check(verify()?.sha256 === previous?.sha256, ErrorCode.BASE_CHANGED)
        check(s.run('UPDATE conversations SET rev=rev+1 WHERE id=? AND rev=?', chatId, expectedChatRev))
        docs.commitChat(file)
        if (state(s, chatId)) {
          check(s.run(`UPDATE announcement_state SET version=?,updated_at=?,seen_rev=CASE WHEN ?='' THEN ? ELSE seen_rev END
            WHERE chat_id=? AND doc_id=? AND version=?`, file.version, updatedAt, content, file.version,
          chatId, file.docId, expectedRev))
        } else s.run('INSERT INTO announcement_state(chat_id,doc_id,version,updated_at,seen_rev) VALUES(?,?,?,?,?)',
          chatId, file.docId, file.version, updatedAt, content ? 0 : file.version)
        // Already delivered reads retain their frozen pack. Revoke uncommitted writes.
        for (const key of s.all<{ id: string; generation: number }>(`SELECT r.id,r.generation FROM runs r
          JOIN dispatches d ON d.id=r.dispatch_id WHERE r.chat_id=? AND (r.state IN ('queued','starting')
          OR (r.state='running' AND d.mode='write' AND r.output_version_id IS NULL))`, chatId))
          cancelRun(s, key.id, key.generation)
        changed(s, chatId, 'announcement')
      })
      docs.refresh(file)
      return { chatId, chatRev: expectedChatRev + 1, rev: file.version, updatedAt, content }
    })
  })
}
