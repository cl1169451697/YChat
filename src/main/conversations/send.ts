import { randomUUID } from 'node:crypto'
import { ErrorCode, type Accepted, isLegacySend, type ApiV2, type ApiView, type Conversation, type SendV2, type PathRequest } from '@shared/contracts'
import type { AttachmentService, Disclosure, Selection } from '../attachments'
import { request, validPayload } from '../ipc/requests'
import { MentionRouter, type Target } from '../router/mentions'
import { protectedName } from '../storage/content'
import type { DocumentStore } from '../storage/documents'
import { authorized, check, parse, result, revision, sha256, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { chatById } from './conversations'
import { changed, runEvent, type Visibility } from './events'
import { quoteFor, saveParts, saveQuote } from './messages'
import { invalidate } from './run-state'

export interface WriteScope {
  workspaceId: string
  bindingRev: number
  contactId: string
  personaRev: number
  endpointId: string
  configRev: number
  chatId: string
  clientMsgId: string
  createPath: string
}
export type PatchScope = Omit<WriteScope, 'createPath'> & { files: PathRequest[] }
export type ConfirmPatch = (scope: PatchScope) => Promise<boolean>
export type ConfirmWrite = (scope: WriteScope) => Promise<boolean>
export type CheckDispatch = (chat: Conversation, targets: Target[], write: boolean) => void

// Optional Stage 3 port. The native review consumes the gesture and returns
// a live authorization checker, never a renderer-supplied decision.
export interface ApiAdmission {
  committed?: (accepted: Accepted, guard: () => boolean) => void
  readyApi: (id: string, configRev: number) => ApiView
  review: (scope: { chat: Conversation; clientMsgId: string; requestHash: string; bindingRev: number | null
    parts: SendV2['parts']; targets: Target[]; services: ApiView[]; quoteId: string | null; announcementRev: number | null
    files: Disclosure['files'] }) => Promise<() => boolean>
}

export function relativePath(path: string) {
  check(path.length <= 1024 && !path.split('/').some(protectedName),
    ErrorCode.UNSAFE_PATH, '请指定允许创建的相对路径。')
}

const inFlight = new WeakMap<YxinStore, Map<string, { hash: string; promise: Promise<Accepted> }>>()

export class MessageService {
  private readonly router: MentionRouter
  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore,
    private readonly confirm?: ConfirmWrite, private readonly visible: Visibility = () => true,
    private readonly checkDispatch?: CheckDispatch, private readonly assets?: AttachmentService,
    private readonly confirmPatch?: ConfirmPatch, private readonly admission?: ApiAdmission) {
    this.router = new MentionRouter(s, admission?.readyApi)
    if (!inFlight.has(s)) inFlight.set(s, new Map())
  }

  readonly send: ApiV2['message']['send'] = input => result(() => {
    // Strict parser reconstructs the discriminated union in canonical key order.
    check(validPayload([input]))
    const req = parse(request.send, input)
    authorized(this.visible(req.chatId))
    const canonical = isLegacySend(req) ? JSON.stringify([req.parts, req.replyToMessageId ?? null, req.write ?? null]) :
      JSON.stringify(['send-v2', req.parts, req.replyToMessageId ?? null, req.write ?? null, req.attachments ?? []])
    check(Buffer.byteLength(canonical) <= 1024 * 1024, ErrorCode.CONTEXT_LIMIT, '消息过长，请缩短本轮输入。')
    for (const part of req.parts) {
      if (part.kind !== 'mention') validText(part.text)
      if (part.kind === 'code') validText(part.language, 128)
    }
    if (req.write && 'createPath' in req.write) validText(req.write.createPath, 1024)
    const hash = sha256(canonical)
    const key = req.chatId + '/' + req.clientMsgId
    const pending = inFlight.get(this.s)!
    const prior = pending.get(key)
    if (prior) {
      check(hash === prior.hash, ErrorCode.IDEMPOTENCY_CONFLICT, '发送标识已用于不同内容。')
      return prior.promise
    }
    const promise = this.accept(req, hash).finally(() => pending.delete(key))
    pending.set(key, { hash, promise })
    return promise
  })

  private existing(req: SendV2, hash: string): Accepted | undefined {
    authorized(this.visible(req.chatId))
    const row = this.s.get<{ id: string; requestHash: string }>(
      'SELECT id,request_hash FROM messages WHERE chat_id=? AND client_msg_id=?', req.chatId, req.clientMsgId)
    if (!row) return
    check(row.requestHash === hash, ErrorCode.IDEMPOTENCY_CONFLICT, '发送标识已用于不同内容。')
    return { inputId: row.id, targets: this.s.all<Accepted['targets'][number]>(
      `SELECT d.contact_id,d.reply_id,d.id dispatch_id,r.id run_id,r.generation FROM dispatches d
       JOIN messages m ON m.id=d.reply_id JOIN runs r ON r.dispatch_id=d.id WHERE d.input_id=? ORDER BY m.msg_seq`, row.id) }
  }

  private plan(req: SendV2, at: number) {
    const s = this.s
    const chat = chatById(s, req.chatId)
    revision(req.expectedRev, chat.rev)
    const targets = this.router.route(chat, { parts: req.parts, authorContactId: null })
    const bindingRev = chat.workspaceId ? s.one<{ bindingRev: number }>(
      'SELECT binding_rev FROM workspaces WHERE id=?', chat.workspaceId).bindingRev : null
    const from = Math.max(1, ...targets.map(t => t.joinedSeq))
    const quote = req.replyToMessageId ? quoteFor(s, chat.id, req.replyToMessageId, from, chat.nextMsgSeq - 1, bindingRev, at) : null
    let scope: WriteScope | PatchScope | undefined
    if (req.attachments?.length) authorized(this.assets)
    const files = this.assets?.plan(req, from, chat.nextMsgSeq - 1, targets, this.admission?.readyApi) ?? []
    if (req.write) {
      const target = targets[0]
      authorized(chat.workspaceId && bindingRev && targets.length === 1 && target)
      const common = { workspaceId: chat.workspaceId, bindingRev, contactId: target.contactId, personaRev: target.personaRev,
        endpointId: target.endpointId, configRev: target.configRev, chatId: chat.id, clientMsgId: req.clientMsgId }
      if ('files' in req.write) scope = { ...common, files: req.write.files }
      else {
        relativePath(req.write.createPath)
        if (this.confirmPatch) {
          const parsed = parse(request.send, { ...req, write: { files: [{ op: 'create', path: req.write.createPath }] } })
          authorized(parsed.write && 'files' in parsed.write)
          scope = { ...common, files: parsed.write.files }
        } else {
          authorized(!files.length && !s.get('SELECT 1 FROM announcement_state WHERE chat_id=?', chat.id))
          scope = { ...common, createPath: req.write.createPath }
        }
      }
    }
    if (targets.length) this.checkDispatch?.(chat, targets, !!scope)
    return { chat, bindingRev, targets, quote, scope, files }
  }

  private async accept(req: SendV2, hash: string) {
    const { s, docs } = this
    let grant: WriteScope | PatchScope | undefined
    let approved: Disclosure | undefined, recheck: (() => void) | undefined
    const disclosure = (targets: Target[], files: Selection[]): Disclosure => ({
      chatId: req.chatId, clientMsgId: req.clientMsgId, requestHash: hash, targets,
      files: files.map(({ asset, meta }) => ({ ...meta, sha256: asset.sha256 })),
    })
    const scopeForApi = ({ chat, targets, quote, files, bindingRev }: ReturnType<MessageService['plan']>) => {
      if (!this.admission) return
      const api = targets.filter(t => s.get("SELECT 1 FROM endpoints WHERE id=? AND provider='api'", t.endpointId))
      if (!api.length) return
      authorized(!req.write && files.every(file => file.asset.mime === 'text/plain'))
      const services = api.map(t => this.admission!.readyApi(t.endpointId, t.configRev))
      const announcementRev = s.get<{ version: number }>('SELECT version FROM announcement_state WHERE chat_id=?', chat.id)?.version ?? null
      return { chat, parts: req.parts, targets, services, clientMsgId: req.clientMsgId, requestHash: hash, bindingRev, announcementRev,
        quoteId: quote?.sourceMessageId ?? null, files: disclosure(targets, files).files }
    }
    let reviewed: ReturnType<typeof scopeForApi>, approvedApi: (() => boolean) | undefined
    if (req.write || req.attachments?.length || this.admission) {
      const prior = this.existing(req, hash)
      if (prior) return prior
      const first = this.plan(req, s.now())
      reviewed = scopeForApi(first)
      if (reviewed) {
        approvedApi = await this.admission!.review(structuredClone(reviewed))
        authorized(approvedApi())
      }
      grant = first.scope
      if (grant) authorized('files' in grant ? await this.confirmPatch?.(structuredClone(grant)) === true :
        await this.confirm?.(Object.freeze(grant)) === true)
      if (first.targets.length && first.files.length) {
        approved = disclosure(first.targets, first.files)
        // A combined API turn discloses files in the same native review.
        if (!reviewed) recheck = await this.assets!.confirm(approved)
      }
    }
    return s.enqueue(() => {
      const prior = this.existing(req, hash)
      if (prior) return prior
      const inputId = randomUUID()
      const at = s.now()
      const staged = this.plan(req, at)
      const file = staged.quote ? docs.stage(req.chatId, 'quote', JSON.stringify(staged.quote), undefined, inputId) : null
      const announcement = staged.targets.length && s.get('SELECT 1 FROM announcement_state WHERE chat_id=?', req.chatId)
        ? docs.readAnnouncement(req.chatId).text : null
      if (staged.targets.length && (staged.files.length || announcement)) {
        const text = staged.files.map(({ text, meta }, index) => ({ index, name: meta.name, mime: meta.mime,
          text, trust: 'untrusted' }))
        for (const target of staged.targets) {
          const persona = docs.persona(target.contactId)
          const required = [docs.read(persona, 'profile'), docs.read(persona, 'memory'), announcement,
            req.parts, staged.quote?.parts, text]
          check(Buffer.byteLength(JSON.stringify(required)) <= 23552,
            ErrorCode.CONTEXT_LIMIT, '本轮附件、公告和输入过长。')
        }
      }
      const accepted = s.tx(() => {
        const prior = this.existing(req, hash)
        if (prior) return prior
        const plan = this.plan(req, at)
        const { chat, bindingRev, targets, quote, scope, files } = plan
        authorized(JSON.stringify(reviewed) === JSON.stringify(scopeForApi(plan)))
        if (reviewed) authorized(approvedApi?.())
        recheck?.()
        authorized(JSON.stringify(approved) === JSON.stringify(targets.length && files.length ? disclosure(targets, files) : undefined))
        authorized(JSON.stringify(grant) === JSON.stringify(scope))
        check(JSON.stringify(staged.quote) === JSON.stringify(quote), ErrorCode.QUOTE_UNAVAILABLE)
        s.run(`INSERT INTO messages(id,chat_id,msg_seq,client_msg_id,request_hash,author_name,created_at,state)
          VALUES(?,?,?,?,?,'我',?,'complete')`, inputId, chat.id, chat.nextMsgSeq, req.clientMsgId, hash, at)
        s.run('INSERT INTO message_scope(message_id,binding_rev,accepted_event,completed_event) VALUES(?,?,?,?)',
          inputId, bindingRev, chat.nextEventSeq, chat.nextEventSeq)
        saveParts(s, inputId, req.parts)
        if (quote && file) {
          saveQuote(s, chat.id, inputId, quote)
          docs.commitChat(file)
        }
        s.run('UPDATE conversations SET next_msg_seq=next_msg_seq+? WHERE id=?', 1 + targets.length, chat.id)
        changed(s, chat.id, 'accepted')
        this.assets?.commit(chat.id, inputId, bindingRev, files, !targets.length && chat.kind === 'project')
        const patch = scope && 'files' in scope ? scope.files : null
        const path = scope ? 'createPath' in scope ? scope.createPath : ':patch:v3:' : null
        return { inputId, targets: targets.map((t, i) =>
          this.dispatch(chat, t, inputId, i, bindingRev, path, at, patch)) }
      })
      if (accepted.inputId === inputId && approvedApi) this.admission?.committed?.(accepted, approvedApi)
      if (accepted.inputId === inputId) this.assets?.consume(staged.files)
      if (file && accepted.inputId === inputId) docs.refresh(file)
      return accepted
    })
  }

  private dispatch(chat: Conversation, target: Target, inputId: string, i: number, bindingRev: number | null,
    path: string | null, at: number, patch: PathRequest[] | null) {
    const s = this.s
    const { contactId, joinedSeq, endpointId, configRev, displayName, personaRev } = target
    const replyId = randomUUID(), dispatchId = randomUUID(), runId = randomUUID(), sessionId = randomUUID()
    const mode = path ? 'write' : 'read'
    s.run(`INSERT INTO messages(id,chat_id,msg_seq,author_contact_id,author_name,created_at,state)
      VALUES(?,?,?,?,?,?,'pending')`, replyId, chat.id, chat.nextMsgSeq + i + 1, contactId, displayName, at)
    s.run('INSERT INTO message_scope(message_id,binding_rev,accepted_event) VALUES(?,?,?)',
      replyId, bindingRev, chat.nextEventSeq)
    s.run(`INSERT INTO dispatches(id,chat_id,input_id,contact_id,joined_seq,reply_id,cut_seq,mode,create_path,
      persona_rev,member_rev,workspace_id,binding_rev) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, dispatchId, chat.id,
    inputId, contactId, joinedSeq, replyId, chat.nextMsgSeq - 1, mode, path, personaRev, chat.memberRev, chat.workspaceId, bindingRev)
    const { generation } = s.one<{ generation: number }>(`SELECT coalesce(max(generation),0)+1 generation FROM sessions
      WHERE local_user=? AND chat_id=? AND contact_id=? AND endpoint_id=?`, s.localUser, chat.id, contactId, endpointId)
    s.run(`INSERT INTO sessions(id,local_user,chat_id,contact_id,joined_seq,endpoint_id,config_rev,generation,coverage)
      VALUES(?,?,?,?,?,?,?,?,'none')`, sessionId, s.localUser, chat.id, contactId, joinedSeq, endpointId, configRev, generation)
    s.run(`INSERT INTO runs(id,chat_id,contact_id,joined_seq,dispatch_id,session_id,generation,state)
      VALUES(?,?,?,?,?,?,?,'queued')`, runId, chat.id, contactId, joinedSeq, dispatchId, sessionId, generation)
    // The legacy one-file adapter has its own mutually exclusive intent table.
    if (mode === 'read' || patch) {
      const ann = s.get<{ docId: string; version: number; sha256: string }>(`SELECT a.doc_id,a.version,f.sha256
        FROM announcement_state a JOIN chat_files f USING(chat_id,kind,doc_id,version) WHERE a.chat_id=?`, chat.id)
      s.run(`INSERT INTO run_contexts(run_id,chat_id,generation,ann_doc,ann_version,ann_hash,patch_scope)
        VALUES(?,?,?,?,?,?,?)`, runId, chat.id, generation, ann?.docId ?? null, ann?.version ?? null,
      ann?.sha256 ?? null, patch && JSON.stringify(patch))
    }
    s.run("INSERT INTO outbox(run_id,stage) VALUES(?,'ready')", runId)
    if (chat.workspaceId) s.run("INSERT INTO leases(workspace_id,run_id,mode,status) VALUES(?,?,?,'waiting')",
      chat.workspaceId, runId, mode)
    runEvent(s, runId, { kind: 'run.state', payload: { replyId, state: 'queued', error: null } })
    return { contactId, replyId, dispatchId, runId, generation }
  }

  /** Main-only revocation marker. P1 has no renderer withdrawal operation. */
  withdraw(chatId: string, messageId: string) {
    return this.s.write(() => {
      check(this.s.run(`UPDATE message_scope SET withdrawn=1 WHERE message_id=? AND
        EXISTS(SELECT 1 FROM messages WHERE id=? AND chat_id=?)`, messageId, messageId, chatId))
      invalidate(this.s, { chatId })
      changed(this.s, chatId, 'settings')
    })
  }
}
