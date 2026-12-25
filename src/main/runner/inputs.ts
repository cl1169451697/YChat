import { ErrorCode, type CodeVersion, type PackV2, type PathRequest } from '@shared/contracts'
import { phase2, type AttachmentReader, type DriverPack } from '../drivers'
import { modified, normalizeScope, scopeHash } from '../security'
import { authorized, check, sha256, type YxinStore } from '../storage'
import type { Ticket } from '../conversations/leases'

export function targets(s: YxinStore, ticket: Ticket): PathRequest[] | null {
  const context = s.get<{ patchScope: string | null }>('SELECT patch_scope FROM run_contexts WHERE run_id=?', ticket.runId)
  if (!context) return null
  authorized((ticket.mode === 'write') === !!context.patchScope)
  return context.patchScope ? normalizeScope(JSON.parse(context.patchScope)) : null
}

// Re-read from the authorized input, never via an arbitrary asset ID/path.
export function attachmentReader(s: YxinStore, ticket: Ticket, inputId: string): AttachmentReader {
  return (pack, index) => {
    authorized(phase2(pack) && pack.runId === ticket.runId && pack.generation === ticket.generation &&
      pack.inputId === inputId)
    const a = pack.p2.attachments[index]
    authorized(a)
    const row = s.get<{ content: Uint8Array }>(`SELECT b.content FROM message_attachments a
      JOIN assets b ON b.id=a.asset_id JOIN message_scope x ON x.message_id=a.message_id
      JOIN dispatches d ON d.input_id=a.message_id JOIN runs r ON r.dispatch_id=d.id
      LEFT JOIN group_files g ON g.id=a.group_file_id AND g.chat_id=a.chat_id
      LEFT JOIN message_attachments origin ON origin.id=coalesce(a.source_id,g.attachment_id)
      LEFT JOIN message_scope y ON y.message_id=origin.message_id
      LEFT JOIN messages m ON m.id=origin.message_id
      WHERE r.id=? AND r.generation=? AND r.state='starting' AND a.message_id=? AND a.chat_id=? AND a.pos=?
        AND a.id=? AND a.asset_id=? AND a.name=? AND b.mime=? AND b.bytes=? AND b.sha256=? AND x.withdrawn=0
        AND a.binding_rev IS d.binding_rev AND (a.group_file_id IS NULL OR (g.removed_at IS NULL AND g.rev=a.group_rev))
        AND ((a.source_id IS NULL AND a.group_file_id IS NULL) OR
          (origin.chat_id=a.chat_id AND origin.asset_id=b.id AND origin.binding_rev IS d.binding_rev AND y.withdrawn=0
          AND m.state='complete' AND m.msg_seq BETWEEN d.joined_seq AND d.cut_seq))`,
    ticket.runId, ticket.generation, inputId, pack.chatId, index, a.attachmentId, a.id, a.name, a.mime, a.bytes, a.sha256)
    check(row, ErrorCode.ASSET_REJECTED)
    return row.content
  }
}

export function projected(pack: DriverPack, s: YxinStore, ticket: Ticket, evidence?: CodeVersion): DriverPack {
  const files = targets(s, ticket)
  const ctx = s.get<{ annHash: string | null; annVersion: number | null; annDoc: string | null }>(
    'SELECT ann_hash,ann_version,ann_doc FROM run_contexts WHERE run_id=?', ticket.runId)
  if (!ctx) return pack
  const p2 = phase2(pack) ? pack.p2 : { attachments: [], announcement: null }
  const count = s.one<{ n: number }>('SELECT count(*) n FROM message_attachments WHERE message_id=?', pack.inputId).n
  // A cleared announcement still has a version pin in SQLite. The
  // builder revalidates that pin and sends no announcement for empty text.
  const cleared = !p2.announcement && ctx.annVersion !== null && ctx.annHash === sha256('')
  authorized(count === p2.attachments.length && (cleared || ((p2.announcement?.pin?.sha256 ?? null) === ctx.annHash &&
    (p2.announcement?.pin?.docId ?? null) === ctx.annDoc && (p2.announcement?.pin?.version ?? null) === ctx.annVersion)))
  if (!files) {
    authorized(pack.policy.mode === 'read')
    return pack
  }
  authorized(pack.policy.mode === 'write' && evidence && modified(files).length === evidence.files.length)
  const hash = scopeHash(files, evidence)
  const response = 'response' in pack.policy ? pack.policy.response : 'proposal'
  if ('files' in pack.policy) authorized(pack.policy.scopeHash === hash && JSON.stringify(normalizeScope(pack.policy.files)) === JSON.stringify(files) &&
    JSON.stringify(pack.policy.writeEvidence) === JSON.stringify(evidence))
  return { ...pack, p2, policy: { mode: 'write', files, writeEvidence: evidence, response,
    scopeHash: hash, tools: 'deny', quoteTrust: 'untrusted' } } satisfies PackV2
}
