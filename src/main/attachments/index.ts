import { randomUUID } from 'node:crypto'
import { ErrorCode, type Additions, type Asset, type AttachmentTicket, type FileMeta, type Selected, type SendV2 } from '@shared/contracts'
import { request, validPayload } from '../ipc/requests'
import type { ApiAdmission } from '../conversations/send'
import type { Visibility } from '../conversations/events'
import type { Target } from '../router/mentions'
import { authorized, check, parse, result, sha256 } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { importFile, install, limit, maxBytes, resize, type AttachmentDecoder } from './import'
import { material, saveGroup, source } from './sources'

export { GroupFileService } from './sources'
export type { AttachmentDecoder } from './import'

export interface AttachmentPorts {
  // Stage 3 owns fresh gestures, the native chooser and per-navigation lifetime.
  pickAttachment?: (kind: 'image' | 'text') => Promise<string | null>
  saveAttachment?: (name: string) => Promise<string | null>
  attachmentDecoder?: AttachmentDecoder
  confirmAttachments?: (scope: Disclosure) => Promise<boolean>
  epoch?: () => number
  activeChat?: () => string | null
}

export interface Disclosure {
  chatId: string; clientMsgId: string; requestHash: string; targets: Target[]
  files: (FileMeta & { sha256: string })[]
}

interface Grant { chatId: string; epoch: number; expiresAt: number; generation: number }
type Pick = Grant & { name: string; assetId: string }
type PreviewGrant = Grant & AttachmentTicket & { selection: Selected; hash: string }
export type Selection = { sel: Selected; asset: Asset; meta: FileMeta; text: string | null }

export class AttachmentService {
  private readonly picks = new Map<string, Pick>()
  private readonly previews = new Map<string, PreviewGrant>()
  private readonly thumbs = new Map<string, Buffer>()
  private closed = false
  private generation = 0
  private current: string | null = null

  constructor(private readonly s: YxinStore, private readonly visible: Visibility, private readonly ports: AttachmentPorts) {}

  selectChat = (id: string | null) => {
    if (this.current === id) return
    this.current = id
    this.generation++
    this.picks.clear()
    this.previews.clear()
    this.thumbs.clear()
  }

  dispose() { this.closed = true; this.selectChat(null) }

  private verify(id: string, grant?: Grant) {
    authorized(!this.closed && this.visible(id) && (!this.ports.activeChat || this.ports.activeChat() === id))
    authorized(this.s.get(`SELECT 1 FROM conversations c WHERE c.id=? AND (c.kind='project' OR EXISTS(
      SELECT 1 FROM contacts WHERE id=c.dm_contact_id AND archived_at IS NULL))`, id))
    if (grant) authorized(grant.chatId === id && grant.generation === this.generation &&
      grant.epoch === (this.ports.epoch?.() ?? 0) && this.current === id && this.s.now() < grant.expiresAt)
  }

  private issue(chatId: string, ttl: number) {
    this.verify(chatId)
    this.selectChat(chatId)
    const now = this.s.now()
    for (const map of [this.picks, this.previews]) for (const [key, grant] of map)
      if (now >= grant.expiresAt) map.delete(key)
    return { chatId, generation: this.generation, epoch: this.ports.epoch?.() ?? 0, expiresAt: now + ttl }
  }

  readonly pick: Additions['asset']['pick'] = input => result(async () => {
    check(validPayload([input]))
    const { chatId, kind } = parse(request.assetPick, input)
    const { s, ports } = this
    authorized(ports.pickAttachment)
    const grant = this.issue(chatId, 300_000)
    limit(this.picks.size < 8)
    const path = await ports.pickAttachment(kind)
    this.verify(chatId, grant)
    check(path)
    const { content, meta } = await importFile(s, path, kind, ports.attachmentDecoder)
    const digest = sha256(content)
    return s.enqueue(() => {
      this.verify(chatId, grant)
      limit(this.picks.size < 8)
      const assetId = s.tx(() => {
        const match = s.get<{ id: string }>('SELECT id FROM assets WHERE sha256=?', digest)
        if (match) {
          const prior = material(s, match.id, meta.name)
          authorized(prior.asset.mime === meta.mime && prior.content.equals(content))
          return match.id
        }
        limit(s.one<{ size: number }>('SELECT coalesce(sum(bytes),0) size FROM assets').size + meta.bytes <= 512 * 1024 * 1024)
        const id = randomUUID()
        s.run('INSERT INTO assets VALUES(?,?,?,?,?)', id, digest, meta.mime, meta.bytes, content)
        return id
      })
      const pickId = randomUUID()
      this.picks.set(pickId, { ...grant, assetId, name: meta.name })
      return { ...meta, pickId, expiresAt: grant.expiresAt }
    })
  })

  private resolve(chatId: string, sel: Selected, forward?: { from: number; cut: number; reply?: string }) {
    this.verify(chatId)
    if (sel.kind === 'picked') {
      const pick = this.picks.get(sel.pickId)
      authorized(pick)
      this.verify(chatId, pick)
      return material(this.s, pick.assetId, pick.name)
    }
    const ref = source(this.s, chatId, sel, !!forward || sel.kind === 'group')
    if (forward) authorized(ref.msgSeq >= forward.from && ref.msgSeq <= forward.cut &&
      (sel.kind !== 'message' || forward.reply === ref.messageId))
    return material(this.s, ref.assetId, ref.name)
  }

  readonly preview: Additions['asset']['preview'] = input => result(async () => {
    check(validPayload([input]))
    const { chatId, variant, ...selection } = parse(request.assetPreview, input)
    const data = this.resolve(chatId, selection)
    if (variant === 'text') {
      check(data.meta.kind === 'file')
      return { kind: 'text' as const, text: data.content.toString('utf8') }
    }
    check(data.meta.kind === 'image')
    const grant = this.issue(chatId, 60_000)
    if (selection.kind === 'picked') grant.expiresAt = Math.min(grant.expiresAt, this.picks.get(selection.pickId)!.expiresAt)
    const hash = data.asset.sha256
    if (variant === 'thumb' && !this.thumbs.has(hash)) {
      const thumb = await resize(data.content, 240, this.ports.attachmentDecoder)
      this.verify(chatId, grant)
      authorized(this.resolve(chatId, selection).asset.sha256 === hash)
      if (this.thumbs.size >= 128) this.thumbs.delete(this.thumbs.keys().next().value!)
      this.thumbs.set(hash, thumb)
    }
    const previewId = randomUUID()
    if (this.previews.size >= 512) this.previews.delete(this.previews.keys().next().value!)
    this.previews.set(previewId, { ...grant, previewId, variant, selection, hash })
    return { kind: 'image' as const, variant, previewId, expiresAt: grant.expiresAt }
  })

  readonly resolveAttachment = ({ previewId, variant }: AttachmentTicket) => {
    try {
      const grant = this.previews.get(previewId)
      authorized(grant && variant === grant.variant)
      this.verify(grant.chatId, grant)
      const { content, asset } = this.resolve(grant.chatId, grant.selection)
      authorized(asset.sha256 === grant.hash && asset.mime === 'image/png')
      const bytes = variant === 'thumb' ? this.thumbs.get(grant.hash) : content
      authorized(bytes)
      return { previewId, variant, bytes: Buffer.from(bytes), expiresAt: grant.expiresAt }
    } catch { return null }
  }

  readonly saveAs: Additions['asset']['saveAs'] = input => result(async () => {
    check(validPayload([input]))
    const { chatId, ...selection } = parse(request.assetSaveAs, input)
    const data = this.resolve(chatId, selection)
    authorized(this.ports.saveAttachment)
    const grant = this.issue(chatId, 300_000)
    const path = await this.ports.saveAttachment(data.meta.name)
    if (!path) return { saved: false }
    this.verify(chatId, grant)
    authorized(this.resolve(chatId, selection).asset.sha256 === data.asset.sha256)
    install(this.s, path, data.meta.ext, data.content)
    return { saved: true }
  })

  plan(req: SendV2, from: number, cut: number, targets: Target[], readyApi?: ApiAdmission['readyApi']): Selection[] {
    let total = 0
    const used = new Set<string>()
    return (req.attachments ?? []).map(sel => {
      const id = JSON.stringify(sel)
      check(!used.has(id))
      used.add(id)
      const { meta, asset, content } = this.resolve(req.chatId, sel, { from, cut,
        ...(req.replyToMessageId ? { reply: req.replyToMessageId } : {}) })
      total += asset.bytes
      limit(total <= maxBytes)
      for (const t of targets) {
        if (this.s.get("SELECT 1 FROM endpoints WHERE id=? AND provider='api'", t.endpointId)) {
          check(readyApi && asset.mime === 'text/plain', ErrorCode.ATTACHMENT_UNSUPPORTED, 'API 好友仅支持文本附件。')
          readyApi(t.endpointId, t.configRev)
          continue
        }
        check(this.s.get(`SELECT 1 FROM endpoint_health h WHERE endpoint_id=? AND config_rev=?
          AND cli='present' AND auth='verified' AND protocol='ok'
          AND EXISTS(SELECT 1 FROM json_each(h.capabilities) WHERE value=?)`,
        t.endpointId, t.configRev, meta.kind === 'image' ? 'image' : 'read'),
        ErrorCode.ATTACHMENT_UNSUPPORTED, '请核对接收者是否支持此附件。')
      }
      return { sel, meta, asset, text: meta.kind === 'file' ? content.toString('utf8') : null }
    })
  }

  async confirm(scope: Disclosure) {
    const grant = this.issue(scope.chatId, 60_000)
    authorized(await this.ports.confirmAttachments?.(structuredClone(scope)) === true)
    this.verify(scope.chatId, grant)
    return () => this.verify(scope.chatId, grant)
  }

  commit(chatId: string, inputId: string, bindingRev: number | null, files: Selection[], archive: boolean) {
    files.forEach(({ sel, asset, meta }, pos) => {
      const id = randomUUID()
      this.s.run('INSERT INTO message_attachments VALUES(?,?,?,?,?,?,?,?,?,?)', id, chatId, inputId, pos,
        asset.id, meta.name, sel.kind === 'group' ? sel.groupFileId : null, sel.kind === 'group' ? sel.expectedRev : null,
        sel.kind === 'message' ? sel.attachmentId : null, bindingRev)
      if (archive && sel.kind === 'picked') saveGroup(this.s, chatId, id)
    })
  }

  consume(files: Selection[]) {
    for (const { sel } of files) if (sel.kind === 'picked') this.picks.delete(sel.pickId)
  }
}
