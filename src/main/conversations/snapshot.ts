import { ErrorCode, type ApiV2, type ArchivedContactMin, type ChatSummaryV2, type ContactGroup, type ContactView,
  type Conversation, type Dispatch, type EndpointView, type LockState, type Member, type RunView,
  type SnapshotV2, type WorkspaceView } from '@shared/contracts'
import { announcementViews } from '../announcements'
import { attachments, groupCount } from '../attachments/sources'
import { suggestions } from '../memory'
import { diffCards } from './diff-ledger'
import { executionSummary } from './trace'
import { request } from '../ipc/requests'
import type { DocumentStore } from '../storage/documents'
import type { EndpointStore } from '../storage/endpoints'
import { authorized, check, parse, result } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { chatColumns } from './conversations'
import type { Visibility } from './events'
import { messages } from './messages'
import { pageLists, visibleQuotes, type PageBody } from './page'

type Timeline = NonNullable<SnapshotV2['timeline']>
const subset = 'IN (SELECT value FROM json_each(?))'

function summaries(s: YxinStore, visible: Visibility) {
  const allowed = s.all<Conversation>(`SELECT ${chatColumns} FROM conversations ORDER BY id`).filter(c => visible(c.id))
  const ids = JSON.stringify(allowed.map(chat => chat.id))
  const list = new Map<string, ChatSummaryV2>()
  for (const chat of allowed) list.set(chat.id, {
    chat, announcementPreview: null, hasUnreadAnnouncement: false, memberCount: 0, avatarMemberIds: [], unread: 0, activeRunCount: 0, hasStopUnverified: false,
    lockState: chat.kind === 'dm' ? null : 'blocked', lastAt: null, preview: '',
  })
  const avatars = s.all<{ chatId: string; contactId: string; memberCount: number }>(
    `SELECT * FROM avatar_members WHERE chat_id ${subset} ORDER BY chat_id,slot`, ids)
  for (const row of avatars) {
    const summary = list.get(row.chatId)!
    summary.memberCount = row.memberCount
    summary.avatarMemberIds.push(row.contactId)
  }
  for (const row of s.all<{ chatId: string; activeRunCount: number; hasStopUnverified: number }>(
    `SELECT * FROM run_summary WHERE chat_id ${subset}`, ids)) {
    const summary = list.get(row.chatId)!
    summary.activeRunCount = row.activeRunCount
    summary.hasStopUnverified = !!row.hasStopUnverified
  }
  const roots = s.all<{ workspaceId: string; lockState: LockState }>(`SELECT * FROM root_locks WHERE workspace_id
    IN (SELECT workspace_id FROM conversations WHERE id ${subset})`, ids)
  const locks = new Map(roots.map(r => [r.workspaceId, r.lockState]))
  const latest = s.all<{ id: string; unread: number; lastAt: number | null; state: string; preview: string | null }>(`
    SELECT c.id,m.state,
      (SELECT count(*) FROM messages WHERE chat_id=c.id AND author_contact_id IS NOT NULL
        AND msg_seq>c.last_read_msg_seq) unread,
      (SELECT at FROM events WHERE chat_id=c.id AND (kind IN ('reply.delta','run.finished')
        OR (kind='chat.changed' AND json_extract(payload,'$.reason')='accepted')) ORDER BY event_seq DESC LIMIT 1) last_at,
      coalesce(nullif(trim((SELECT substr(group_concat(CASE WHEN p.kind='mention' THEN '@'||coalesce(a.display_name,'已移除联系人')
        ELSE substr(p.text,1,160) END,'' ORDER BY p.pos),1,160)
        FROM message_parts p LEFT JOIN contacts a ON a.id=p.contact_id WHERE p.message_id=m.id AND p.pos<160),char(9)||char(10)||char(13)||' '),''),
        (SELECT CASE WHEN b.mime='image/png' THEN '[图片]' ELSE '[文件] '||a.name END
          FROM message_attachments a JOIN assets b ON b.id=a.asset_id WHERE a.message_id=m.id AND a.pos=0)) preview
    FROM conversations c LEFT JOIN messages m ON m.chat_id=c.id AND m.msg_seq=c.next_msg_seq-1
    WHERE c.id ${subset}`, ids)
  for (const row of latest) {
    const item = list.get(row.id)!
    if (item.chat.workspaceId) item.lockState = locks.get(item.chat.workspaceId) ?? 'blocked'
    item.unread = row.unread
    item.lastAt = row.lastAt
    const prefix = !item.activeRunCount && row.state === 'failed' ? '[回复失败] ' : ''
    item.preview = prefix + (row.preview ?? '').replace(/\s+/gu, ' ').trim()
  }
  return [...list.values()].sort((a, b) => (b.lastAt ?? -1) - (a.lastAt ?? -1))
}

export function pageBody(s: YxinStore, chatId: string, ids?: string[]): PageBody {
  const list = messages(s, chatId, ids)
  if (ids) {
    check(list.length === ids.length && list.every((m, i) => m.id === ids[i]), ErrorCode.RESYNC_REQUIRED)
    visibleQuotes(s, list)
  }
  const scoped = ids ? pageLists(s, ids, list.flatMap(m => m.quote ? [m.id, m.quote.sourceMessageId] : [m.id])) : s
  const files = attachments(scoped, chatId)
  const cards = suggestions(scoped, chatId)
  const diffs = diffCards(s, chatId, ids)
  const filter = ids ? ' AND reply_id ' + subset : ''
  const args = ids ? [JSON.stringify(ids)] : []
  const traces = new Map(s.all<{ replyId: string; runId: string }>(`SELECT d.reply_id,r.id run_id FROM runs r
    JOIN dispatches d ON d.id=r.dispatch_id WHERE r.chat_id=?${filter} AND EXISTS(SELECT 1 FROM tool_calls WHERE run_id=r.id)`,
  chatId, ...args).map(row => [row.replyId, executionSummary(s, row.runId)]))
  const dispatches = s.all<Dispatch>(`SELECT id,chat_id,input_id,contact_id,joined_seq,reply_id,cut_seq,mode,
    create_path,persona_rev,member_rev,workspace_id,binding_rev,rev FROM dispatches
    WHERE chat_id=?${filter} ORDER BY rowid`, chatId, ...args).map(d => d.createPath === ':patch:v3:'
    ? { ...d, patch: true, createPath: null } : { ...d, patch: false })
  const runFilter = ids ? ' AND dispatch_id ' + subset : ''
  return { dispatches,
    messages: list.map(({ p2: _legacy, ...m }) => ({ ...m,
      attachments: files.get(m.id) ?? [], quotedAttachments: m.quote ? files.get(m.quote.sourceMessageId) ?? [] : [],
      executionSummary: traces.get(m.id) ?? null, diffSummary: diffs.get(m.id) ?? null, suggestion: cards.get(m.id) ?? null })),
    runs: s.all<RunView & { reviewed: number }>(`SELECT id,dispatch_id,generation,state,output_version_id,error,
      EXISTS(SELECT 1 FROM stop_reviews WHERE run_id=r.id AND phase='released') reviewed
      FROM runs r WHERE chat_id=?${runFilter} ORDER BY rowid`, chatId,
    ...ids ? [JSON.stringify(dispatches.map(d => d.id))] : []).map(({ reviewed, ...r }) => ({ ...r, manuallyReviewed: !!reviewed })) }
}

function timeline(s: YxinStore, { chat, lockState }: ChatSummaryV2, announcement: Timeline['announcement'], ids?: string[]): Timeline {
  const workspace = chat.workspaceId ? {
    ...s.one<Omit<WorkspaceView, 'lockState'>>('SELECT id,display_path,binding_rev FROM workspaces WHERE id=?', chat.workspaceId),
    lockState: lockState!,
  } : null
  return { chat, workspace, announcement, groupFileCount: groupCount(s, chat.id), throughEventSeq: chat.nextEventSeq - 1,
    members: s.all<Member>('SELECT * FROM members WHERE chat_id=? ORDER BY joined_seq,contact_id', chat.id),
    ...pageBody(s, chat.id, ids) }
}

export function archived(s: YxinStore, chats: ChatSummaryV2[], detail: PageBody | null) {
  const needed = new Set<string>()
  for (const { chat } of chats) if (chat.dmContactId) needed.add(chat.dmContactId)
  for (const message of detail?.messages ?? []) {
    for (const entry of [message, message.quote]) {
      if (entry?.authorContactId) needed.add(entry.authorContactId)
      for (const part of entry?.parts ?? []) if (part.kind === 'mention') needed.add(part.contactId)
    }
  }
  return s.all<ArchivedContactMin>(`SELECT id,display_name,avatar_asset_id,archived_at FROM contacts
    WHERE archived_at IS NOT NULL AND id ${subset} ORDER BY id`, JSON.stringify([...needed]))
}

export class SnapshotService {
  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore,
    private readonly endpoints: EndpointStore, private readonly visible: Visibility = () => true) {}

  readonly snapshot: ApiV2['snapshot'] = input => result(() => {
    const { chatId } = parse(request.snapshot, input)
    return this.read(chatId, () => undefined, data => data)
  })

  read<T>(chatId: string | undefined, select: () => string[] | undefined, project: (data: SnapshotV2) => T,
    guard: () => void = () => {}) {
    const { s, docs } = this
    return s.enqueue(() => {
      guard()
      if (chatId) authorized(this.visible(chatId))
      // Repair committed mirrors outside the read transaction. Never
      // project a missing or damaged profile as empty instructions.
      docs.repairPending()
      const profiles = new Map<string, string>()
      for (const { id } of s.all<{ id: string }>('SELECT id FROM contacts WHERE archived_at IS NULL')) {
        profiles.set(id, docs.read(docs.persona(id), 'profile'))
      }
      const announcements = announcementViews(s, docs, this.visible)
      return s.tx(() => {
        const chats = summaries(s, this.visible)
        for (const summary of chats) {
          const state = announcements.get(summary.chat.id)
          if (state) {
            summary.announcementPreview = state.preview
            summary.hasUnreadAnnouncement = state.unread
          }
        }
        const selected = chats.find(c => c.chat.id === chatId)
        check(!chatId || selected, ErrorCode.NOT_FOUND, '会话不存在。')
        const state = selected && announcements.get(selected.chat.id)
        const detail = selected ? timeline(s, selected, state ?
          { rev: state.rev, updatedAt: state.updatedAt, preview: state.preview } : null, select()) : null
        const endpoints = s.all<EndpointView>(`SELECT id,provider,model,config_rev FROM endpoints
          WHERE provider IN ('codex','antigravity','claude-code') ORDER BY id`)
        const contacts = s.all<Omit<ContactView, 'instructions'>>(`SELECT * FROM contacts WHERE archived_at IS NULL
          ORDER BY group_id IS NULL,group_id,sort_key,id`).map(c => ({ ...c, instructions: profiles.get(c.id)! }))
        return project({ chats, timeline: detail, contacts, archivedContacts: archived(s, chats, detail),
          groups: s.all<ContactGroup>('SELECT * FROM contact_groups ORDER BY sort_key,id'),
          endpoints, health: endpoints.map(e => this.endpoints.cached(e)) })
      }, true)
    })
  }
}
