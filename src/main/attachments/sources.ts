import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { ErrorCode, type Additions, type Asset, type Attachment, type Dispatch, type EvidenceFile,
  type FileMeta, type GroupFile, type StoredSelection } from '@shared/contracts'
import { changed, type Visibility } from '../conversations/events'
import { cancelRun } from '../conversations/run-state'
import { request, validPayload } from '../ipc/requests'
import { protectedName } from '../storage/content'
import { authorized, check, parse, result, revision, sha256 } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { describe, limit, maxBytes } from './import'

export type StoredAsset = Asset & { content: Uint8Array }
export type Material = { asset: Asset; meta: FileMeta; content: Buffer }

export function material(s: YxinStore, id: string, name: string): Material {
  const row = s.get<StoredAsset>('SELECT * FROM assets WHERE id=?', id)
  authorized(row && row.content.length === row.bytes && sha256(row.content) === row.sha256)
  const { content, ...asset } = row
  const bytes = Buffer.from(content)
  return { asset, content: bytes, meta: describe(name, asset.mime, bytes) }
}

interface Source {
  id: string; name: string; assetId: string; messageId: string; pos: number; msgSeq: number
  groupFileId: string | null; groupRev: number | null; sourceId: string | null
}

const valid = `JOIN messages m ON a.message_id=m.id JOIN message_scope x ON x.message_id=m.id
  JOIN conversations c ON c.id=a.chat_id LEFT JOIN workspaces w ON w.id=c.workspace_id
  WHERE m.chat_id=a.chat_id AND x.withdrawn=0 AND x.completed_event IS NOT NULL AND m.state='complete'
  AND x.binding_rev IS w.binding_rev AND a.binding_rev IS w.binding_rev AND m.author_contact_id IS NULL`

export function source(s: YxinStore, chatId: string, sel: StoredSelection, original = true) {
  let id: string
  if (sel.kind === 'group') {
    const group = s.get<{ attachmentId: string; rev: number }>(
      'SELECT attachment_id,rev FROM group_files WHERE chat_id=? AND id=? AND removed_at IS NULL', chatId, sel.groupFileId)
    authorized(group)
    revision(sel.expectedRev, group.rev)
    id = group.attachmentId
  } else id = sel.attachmentId
  const row = s.get<Source>(`SELECT a.*,m.msg_seq FROM message_attachments a ${valid} AND a.chat_id=? AND a.id=?`, chatId, id)
  authorized(row && (!original || (!row.groupFileId && !row.sourceId)))
  if (row.groupFileId || row.sourceId) {
    const origin = sourceOriginal(s, chatId, row)
    authorized(origin.name === row.name && origin.assetId === row.assetId)
  }
  return row
}

function sourceOriginal(s: YxinStore, chatId: string, row: Source): Source {
  return source(s, chatId, row.groupFileId ? { kind: 'group', groupFileId: row.groupFileId, expectedRev: row.groupRev! } :
    { kind: 'message', attachmentId: row.sourceId! })
}

export function evidence(s: YxinStore, d: Dispatch): { file: EvidenceFile; bytes: Buffer }[] {
  const rows = s.all<Source>('SELECT * FROM message_attachments WHERE message_id=? AND chat_id=? ORDER BY pos', d.inputId, d.chatId)
  let total = 0
  return rows.map((row, index) => {
    authorized(row.pos === index && index < 4)
    const current = source(s, d.chatId, { kind: 'message', attachmentId: row.id }, false)
    authorized(current.msgSeq === d.cutSeq + 1)
    if (row.sourceId || row.groupFileId) {
      const original = sourceOriginal(s, d.chatId, row)
      authorized(original.msgSeq >= d.joinedSeq && original.msgSeq <= d.cutSeq)
      if (row.sourceId) authorized(s.get('SELECT 1 FROM quote_snapshots WHERE message_id=? AND source_message_id=?',
        d.inputId, original.messageId))
    }
    const { asset, content } = material(s, row.assetId, row.name)
    total += asset.bytes
    limit(total <= maxBytes)
    return { file: { ...asset, index, attachmentId: row.id, name: row.name }, bytes: content }
  })
}

// Timeline and list queries read headers only. Full hashes are checked when granting bytes.
type Header = Pick<Asset, 'bytes' | 'mime'> & { name: string; header: Uint8Array | null }
const header = "a.name,b.bytes,b.mime,CASE WHEN b.mime='image/png' THEN substr(b.content,17,8) END header"
function metadata(row: Header): FileMeta {
  const { name, mime, bytes } = row
  authorized(!protectedName(name))
  const ext = extname(name).slice(1).toLowerCase()
  if (mime === 'text/plain') return { name, bytes, ext, mime, kind: 'file' }
  const size = Buffer.from(row.header!)
  return { name, bytes, ext, mime, kind: 'image', width: size.readUInt32BE(), height: size.readUInt32BE(4) }
}

export function attachments(s: YxinStore, chatId: string) {
  const map = new Map<string, Attachment[]>()
  for (const row of s.all<Header & Source>(`SELECT ${header},a.id,a.message_id,a.pos FROM message_attachments a
    JOIN assets b ON b.id=a.asset_id ${valid} AND a.chat_id=? ORDER BY a.message_id,a.pos`, chatId)) {
    const list = map.get(row.messageId) ?? []
    list.push({ ...metadata(row), attachmentId: row.id, index: row.pos })
    map.set(row.messageId, list)
  }
  return map
}

export function saveGroup(s: YxinStore, chatId: string, attachmentId: string) {
  const prior = s.get<{ id: string; rev: number }>(
    'SELECT id,rev FROM group_files WHERE chat_id=? AND attachment_id=? AND removed_at IS NULL', chatId, attachmentId)
  if (prior) return { ...prior, removed: false }
  const id = randomUUID()
  s.run('INSERT INTO group_files(id,chat_id,attachment_id,created_at) VALUES(?,?,?,?)', id, chatId, attachmentId, s.now())
  changed(s, chatId, 'groupFiles')
  return { id, rev: 1, removed: false }
}

const groupRows = `FROM group_files g JOIN message_attachments a ON a.id=g.attachment_id JOIN assets b ON b.id=a.asset_id
  ${valid} AND g.chat_id=? AND g.removed_at IS NULL`

export function groupCount(s: YxinStore, chatId: string) {
  return s.one<{ n: number }>('SELECT count(*) n ' + groupRows, chatId).n
}

export class GroupFileService {
  constructor(private readonly s: YxinStore, private readonly visible: Visibility) {}

  private project(id: string) {
    authorized(this.visible(id) && this.s.get("SELECT 1 FROM conversations WHERE id=? AND kind='project'", id))
  }

  readonly list: Additions['groupFile']['list'] = input => result(() => {
    check(validPayload([input]))
    const { chatId, filter, query, afterId } = parse(request.groupFileList, input)
    const normalize = (v: string) => v.normalize('NFKC').toLowerCase()
    const needle = normalize(query ?? '')
    return this.s.enqueue(() => {
      this.project(chatId)
      const cursor = afterId ? this.s.get<{ createdAt: number }>(
        'SELECT created_at FROM group_files WHERE id=? AND chat_id=?', afterId, chatId) : null
      authorized(!afterId || cursor)
      const items: GroupFile[] = []
      let total = 0
      for (const row of this.s.all<Header & GroupFile>(`SELECT ${header},g.id,g.rev,g.attachment_id,g.created_at,
        a.message_id ${groupRows} ORDER BY g.created_at DESC,g.id DESC`, chatId)) {
        const meta = metadata(row)
        if ((filter !== 'all' && filter !== meta.kind) || !normalize(row.name).includes(needle)) continue
        total++
        if (items.length <= 30 && (!cursor || row.createdAt < cursor.createdAt ||
          (row.createdAt === cursor.createdAt && row.id < afterId!)))
          items.push({ ...meta, chatId, id: row.id, rev: row.rev, attachmentId: row.attachmentId,
            messageId: row.messageId, createdAt: row.createdAt, uploader: '我' })
      }
      return { items: items.slice(0, 30), total, next: items.length > 30 ? items[29]!.id : null }
    })
  })

  readonly apply: Additions['groupFile']['apply'] = input => result(() => {
    check(validPayload([input]))
    const op = parse(request.groupFileApply, input)
    const { chatId } = op, s = this.s
    return s.write(() => {
      this.project(chatId)
      if (op.op === 'save') {
        const row = source(s, chatId, { kind: 'message', attachmentId: op.attachmentId })
        material(s, row.assetId, row.name)
        return saveGroup(s, chatId, row.id)
      }
      const id = op.groupFileId
      const file = s.get<{ rev: number }>('SELECT rev FROM group_files WHERE id=? AND chat_id=?', id, chatId)
      authorized(file)
      revision(op.expectedRev, file.rev)
      check(s.run('UPDATE group_files SET removed_at=?,rev=rev+1 WHERE id=? AND rev=? AND removed_at IS NULL',
        s.now(), id, file.rev), ErrorCode.UNAUTHORIZED)
      for (const key of s.all<{ id: string; generation: number }>(`SELECT DISTINCT r.id,r.generation FROM runs r
        JOIN dispatches d ON d.id=r.dispatch_id JOIN message_attachments a ON a.message_id=d.input_id
        WHERE a.group_file_id=? AND r.state IN ('queued','starting')`, id)) cancelRun(s, key.id, key.generation)
      changed(s, chatId, 'groupFiles')
      return { id, rev: file.rev + 1, removed: true }
    })
  })
}
