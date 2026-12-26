import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ErrorCode, isId, type Additions, type CodeVersion, type DiffRef, type DiffSummary, type Dispatch,
  type PathRequest, type Proposal, type Rollback, type RunKey, type TargetRun } from '@shared/contracts'
import { request, validPayload } from '../ipc/requests'
import { protectedContent } from '../storage/content'
import { DocumentStore, syncDir } from '../storage/documents'
import { authorized, check, parse, result, revision, sha256, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { validateCode } from '../router/context'
import { diffSummary } from '../security/batch'
import { validateCreatePath } from '../security/policy'
import { changed, type Visibility } from './events'
import { page, unified } from './diff'
import { freezeCode, guard, type WriteTicket } from './leases'
import { currentRun } from './run-state'

type Stage = DiffSummary['state']
type Header = TargetRun & { id: string; workspaceId: string; bindingRev: number; stage: Stage; rev: number; fence: number;
  allFilesHash: string; baselineId: string; baselineHash: string; successful: number; replyId: string }
type Entry = PathRequest & { pos: number; added: number; deleted: number; beforeHash: string | null; beforeId: string | null;
  beforeMeta: string | null; candidateId: string; candidateHash: string; afterHash: string | null; afterMeta: string | null;
  digest: string | null }
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const metadata = z.strictObject({ mode: z.int().min(0).max(0o777), size: z.int().nonnegative(),
  dev: z.string().regex(/^\d+$/), ino: z.string().regex(/^\d+$/), mtimeNs: z.string().regex(/^\d+$/) })
export type ImageMeta = z.infer<typeof metadata>
type Change = 'proposed' | 'approved' | 'declined' | 'refused' | 'prechecked' | 'prepared' |
  'before_step' | 'after_step' | 'applied' | 'blocked' | 'rolled_back'

const headers = `SELECT h.*,r.chat_id,r.generation,k.baseline_hash,d.reply_id,
  (r.state='succeeded' AND r.output_version_id IS NOT NULL AND w.binding_rev=h.binding_rev
  AND x.withdrawn=0 AND y.withdrawn=0) successful FROM diff_summaries h
  JOIN runs r ON r.id=h.run_id JOIN sessions t ON t.id=r.session_id JOIN run_contexts k ON k.run_id=r.id
  JOIN dispatches d ON d.id=r.dispatch_id JOIN workspaces w ON w.id=h.workspace_id
  JOIN message_scope x ON x.message_id=d.input_id JOIN message_scope y ON y.message_id=d.reply_id`

function files(s: YxinStore, id: string) {
  return s.all<Entry>(`SELECT f.*,v.digest FROM patch_files f LEFT JOIN diff_details v USING(patch_id,pos)
    WHERE patch_id=? ORDER BY pos`, id)
}

function safePath(path: string) {
  try {
    validateCreatePath(path)
    return true
  } catch { return false }
}

function summary(s: YxinStore, h: Header): DiffSummary {
  const entries = files(s, h.id)
  // Production batches store their frozen images in the engine's private
  // version layout. A precomputed data-ledger diff has independent spans.
  if (entries.length && entries.every(file => !file.digest)) {
    const card = diffSummary(s, h.runId)
    if (card) return { ...card, canRollback: card.canRollback && !!h.successful }
  }
  const list: DiffSummary['files'] = entries.map(({ pos: index, path, op, added, deleted, digest }) =>
    digest && safePath(path) ? { index, path, op, added, deleted, restricted: false } : { index, restricted: true })
  return { id: h.id, runId: h.runId, generation: h.generation, bindingRev: h.bindingRev, rev: h.rev,
    state: h.stage, files: list, fileCount: list.length,
    added: entries.reduce((n, row) => n + row.added, 0), deleted: entries.reduce((n, row) => n + row.deleted, 0),
    canRollback: h.stage === 'applied' && !!h.successful && list.length > 0 && !list.some(f => f.restricted) &&
      entries.every((file, i) => file.pos === i && file.afterHash === file.candidateHash) }
}

export function diffCards(s: YxinStore, chatId: string, ids?: string[]) {
  const filter = ids ? ' AND d.reply_id IN (SELECT value FROM json_each(?))' : ''
  return new Map(s.all<Header>(headers + ' WHERE r.chat_id=? AND t.local_user=?' + filter,
    chatId, s.localUser, ...ids ? [JSON.stringify(ids)] : [])
    .map(row => [row.replyId, summary(s, row)]))
}

function audit(s: YxinStore, h: Header, phase: Change, rollback: Rollback | null = null,
  pos: number | null = null, digest?: string) {
  const evidence = { fence: rollback?.fence ?? h.fence, allFilesHash: h.allFilesHash,
    ...(digest ? { digest: hash.parse(digest) } : {}) }
  s.run('INSERT INTO change_log(patch_id,rollback_id,pos,at,local_user,phase,evidence) VALUES(?,?,?,?,?,?,?)',
    h.id, rollback?.id ?? null, pos, s.now(), s.localUser, phase, JSON.stringify(evidence))
}

function advance(s: YxinStore, h: Header, next: Stage, rollback = false) {
  check(s.run('UPDATE diff_summaries SET stage=?,rev=rev+1 WHERE id=? AND rev=? AND stage=?',
    next, h.id, h.rev, h.stage), ErrorCode.REV_CONFLICT)
  changed(s, h.chatId, rollback ? 'rollback' : 'diff')
}

function meta(input: ImageMeta, text: string) {
  const value = parse(metadata, input)
  check(value.size === Buffer.byteLength(text) && !(value.mode & 0o111), ErrorCode.PATCH_INVALID)
  return value
}

// All disk paths here are private version objects. Only the engine has workspace access.
export class DiffLedgerService {
  private readonly cursors = new Map<string, number>()
  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore,
    private readonly visible: Visibility = () => true) {}

  private header(id: string) {
    const h = this.s.get<Header>(headers + ' WHERE h.id=? AND t.local_user=?', id, this.s.localUser)
    authorized(h && this.visible(h.chatId))
    return h
  }

  private verify(ref: DiffRef) {
    const h = this.header(ref.diffId)
    authorized(h.chatId === ref.chatId && h.runId === ref.runId)
    check(h.generation === ref.generation, ErrorCode.STALE_GENERATION)
    revision(ref.expectedRev, h.rev)
    revision(ref.expectedBindingRev, h.bindingRev)
    authorized(this.s.get(`SELECT 1 FROM workspaces w JOIN conversations c ON c.workspace_id=w.id
      JOIN dispatches d ON d.chat_id=c.id JOIN runs r ON r.dispatch_id=d.id
      JOIN message_scope x ON x.message_id=d.input_id JOIN message_scope y ON y.message_id=d.reply_id
      WHERE r.id=? AND w.id=? AND w.binding_rev=? AND x.withdrawn=0 AND y.withdrawn=0`,
    h.runId, h.workspaceId, h.bindingRev))
    return h
  }

  bindBaseline(key: RunKey, baselineHash: string) {
    return this.s.write(() => {
      const r = currentRun(this.s, key.runId, key.generation)
      authorized(r.state === 'starting' && r.workspaceId && hash.safeParse(baselineHash).success)
      check(this.s.run(`UPDATE run_contexts SET baseline_hash=? WHERE run_id=? AND baseline_hash IS NULL`,
        baselineHash, r.id), ErrorCode.BASE_CHANGED)
    })
  }

  private freeze(value: string) {
    const id = randomUUID(), nonce = randomUUID()
    const parent = this.docs.dir('versions')
    const root = join(parent, id), dir = join(root, nonce)
    mkdirSync(root, { mode: 0o700 })
    mkdirSync(dir, { mode: 0o700 })
    const tmp = this.docs.temp(dir, Buffer.from(value))
    renameSync(tmp, join(dir, 'content'))
    syncDir(dir)
    syncDir(root)
    syncDir(parent)
    const digest = sha256(value)
    check(this.image(id, digest) === value, ErrorCode.BASE_CHANGED)
    return { id, digest }
  }

  private image(id: string, digest: string) {
    authorized(isId(id))
    const root = this.docs.dir('versions', id)
    const entries = readdirSync(root)
    const nonce = entries[0]
    authorized(entries.length === 1 && isId(nonce))
    const file = this.docs.inspect(join(this.docs.dir('versions', id, nonce), 'content'))
    authorized(file && file.hash === digest && sha256(file.bytes.toString()) === digest)
    return file.bytes.toString()
  }

  snapshots(ref: DiffRef, index: number) {
    const h = this.verify(ref)
    const row = files(this.s, h.id)[index]
    authorized(row && row.pos === index && row.digest && safePath(row.path))
    const before = row.beforeId && row.beforeHash ? this.image(row.beforeId, row.beforeHash) : null
    const candidate = this.image(row.candidateId, row.candidateHash)
    authorized(!protectedContent(before ?? '') && !protectedContent(candidate))
    return { row, before, candidate }
  }

  readonly getDetail: Additions['diff']['getDetail'] = input => result(() => {
    check(validPayload([input]))
    const ref = parse(request.getDetail, input)
    return this.s.enqueue(() => {
      const cursor = [ref.diffId, ref.expectedRev, ref.index].join(':')
      check(ref.offset === 0 || ref.offset === this.cursors.get(cursor))
      const { row, before, candidate } = this.snapshots(ref, ref.index)
      const body = this.s.get<{ spans: string }>('SELECT spans FROM diff_details WHERE patch_id=? AND pos=?',
        ref.diffId, ref.index)
      authorized(body?.spans && sha256(body.spans) === row.digest)
      // Re-derive from verified bytes. Never display arbitrary JSON from storage.
      const { spans } = unified(before ?? '', candidate)
      authorized(sha256(JSON.stringify(spans)) === row.digest)
      const data = page(ref.index, ref.expectedRev, spans, ref.offset)
      this.cursors.delete(cursor)
      if (this.cursors.size >= 128) this.cursors.delete(this.cursors.keys().next().value!)
      if (data.next !== null) this.cursors.set(cursor, data.next)
      return data
    })
  })

  propose(ticket: WriteTicket, baseline: CodeVersion, proposal: Proposal, beforeMeta: Record<string, ImageMeta>) {
    const s = this.s
    return s.enqueue(() => {
      const { d } = guard(s, ticket, 'running')
      const context = s.one<{ patchScope: string; baselineHash: string; evidenceId: string }>(`
        SELECT k.patch_scope,k.baseline_hash,json_extract(o.pack,'$.policy.writeEvidence.id') evidence_id
        FROM run_contexts k JOIN outbox o USING(run_id) WHERE k.run_id=?`, ticket.runId)
      authorized(context.baselineHash && context.patchScope && context.evidenceId === baseline.id)
      authorized(s.get('SELECT 1 FROM code_versions WHERE id=? AND files=?', baseline.id, JSON.stringify(validateCode(baseline, d).files)))
      const scope: PathRequest[] = JSON.parse(context.patchScope)
      // Check the entire scope before freezing the first candidate.
      authorized(scope.every(file => safePath(file.path)))
      const prior = new Map(baseline.files.map(f => [f.path, f]))
      check(scope.length === proposal.files.length && prior.size === scope.filter(f => f.op === 'modify').length,
        ErrorCode.PATCH_INVALID)
      let total = 0
      const rows = scope.map(({ op, path }) => {
        const item = proposal.files.find(f => f.path === path && f.op === op)
        const base = prior.get(path)
        check(item && item.text && item.text !== base?.text && !!base === (op === 'modify'), ErrorCode.PATCH_INVALID)
        const text = validText(item.text, 262144)
        total += Buffer.byteLength(text)
        check(total <= 262144, ErrorCode.PATCH_INVALID)
        const original = base ? meta(beforeMeta[path]!, base.text) : null
        const { added, deleted, spans } = unified(base?.text ?? '', text)
        const restricted = protectedContent(base?.text ?? '') || protectedContent(text)
        return { op, path, added, deleted, original, candidate: this.freeze(text),
          before: base ? this.freeze(base.text) : null, spans: restricted ? null : JSON.stringify(spans) }
      })
      const id = randomUUID()
      const digest = sha256(JSON.stringify(['patch-v1', ...rows.map(f =>
        [f.op, f.path, f.before?.digest ?? null, f.candidate.digest, f.original?.mode ?? 0o600])]))
      return s.tx(() => {
        guard(s, ticket, 'running')
        freezeCode(s, d, baseline)
        s.run(`INSERT INTO diff_summaries(id,run_id,workspace_id,binding_rev,fence,baseline_id,all_files_hash,stage)
          VALUES(?,?,?,?,?,?,?,'proposed')`, id, ticket.runId, ticket.workspaceId, d.bindingRev,
        ticket.fence, baseline.id, digest)
        rows.forEach((f, index) => {
          s.run(`INSERT INTO patch_files(patch_id,pos,path,path_key,op,before_id,before_hash,before_meta,
            candidate_id,candidate_hash,added,deleted) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          id, index, f.path, f.path.normalize('NFKC').toLowerCase(), f.op, f.before?.id ?? null,
          f.before?.digest ?? null, f.original && JSON.stringify(f.original), f.candidate.id, f.candidate.digest,
          f.added, f.deleted)
          s.run('INSERT INTO diff_details VALUES(?,?,?,?)', id, index, f.spans, f.spans && sha256(f.spans))
        })
        const h = this.header(id)
        audit(s, h, 'proposed')
        changed(s, h.chatId, 'diff')
        return summary(s, h)
      })
    })
  }

  private writing(ref: DiffRef) {
    const h = this.verify(ref)
    guard(this.s, { ...ref, workspaceId: h.workspaceId, mode: 'write', fence: h.fence }, 'running')
    return h
  }

  // Engine calls these inside its own serialized approval/publication transaction.
  transitionInTransaction(ref: DiffRef, next: 'prepared' | 'applying' | 'declined' | 'aborted' | 'blocked') {
    const s = this.s
    const h = next === 'blocked' ? this.verify(ref) : this.writing(ref)
    const edges = { prepared: ['proposed'], applying: ['prepared'], declined: ['proposed'],
      aborted: ['proposed', 'prepared'], blocked: ['prepared', 'applying', 'applied'] }
    check(edges[next].includes(h.stage), ErrorCode.PATCH_INVALID)
    if (next === 'prepared') {
      authorized(!summary(s, h).files.some(f => f.restricted))
      audit(s, h, 'approved')
    }
    if (next !== 'applying') audit(s, h, next === 'aborted' ? 'refused' : next)
    s.changeLock(h.workspaceId, () => advance(s, h, next))
    return summary(s, this.header(h.id))
  }

  stepInTransaction(ref: DiffRef, index: number, after?: { sha256: string; meta: ImageMeta }) {
    const h = this.writing(ref), s = this.s
    authorized(h.stage === 'applying')
    const file = files(s, h.id)[index]
    authorized(file && file.pos === index)
    if (after) {
      authorized(s.get("SELECT 1 FROM change_log WHERE patch_id=? AND rollback_id IS NULL AND pos=? AND phase='before_step'",
        h.id, index) && file.candidateHash === after.sha256)
      const details = parse(metadata, after.meta)
      check(!(details.mode & 0o111))
      check(s.run('UPDATE patch_files SET after_hash=?,after_meta=? WHERE patch_id=? AND pos=? AND after_hash IS NULL',
        after.sha256, JSON.stringify(details), h.id, index))
    } else authorized(index === 0 || s.get('SELECT 1 FROM patch_files WHERE patch_id=? AND pos=? AND after_hash IS NOT NULL',
      h.id, index - 1))
    audit(s, h, after ? 'after_step' : 'before_step', null, index, after?.sha256)
  }

  appliedInTransaction(ref: DiffRef, output: CodeVersion) {
    const h = this.writing(ref), s = this.s
    const entries = files(s, h.id)
    authorized(h.stage === 'applying' && output.files.length === entries.length && entries.every((f, i) => {
      const item = output.files[i]
      return item && item.path === f.path && item.sha256 === f.afterHash &&
        meta(JSON.parse(f.afterMeta!), item.text).mode === (f.beforeMeta ? JSON.parse(f.beforeMeta).mode : 0o600)
    }))
    freezeCode(s, s.one<Dispatch>('SELECT * FROM dispatches WHERE reply_id=?', h.replyId), output)
    check(s.run('UPDATE runs SET output_version_id=?,rev=rev+1 WHERE id=? AND output_version_id IS NULL', output.id, h.runId))
    audit(s, h, 'applied')
    advance(s, h, 'applied')
    return summary(s, this.header(h.id))
  }

  rollback(id: string) {
    return this.s.one<Rollback>('SELECT id,patch_id,workspace_id,fence,rev,stage FROM rollbacks WHERE id=?', id)
  }

  history(ref: DiffRef) {
    const h = this.verify(ref)
    return { header: h, files: files(this.s, h.id),
      rollbacks: this.s.all<Rollback>('SELECT * FROM rollbacks WHERE patch_id=? ORDER BY fence', h.id),
      audit: this.s.all('SELECT * FROM change_log WHERE patch_id=? ORDER BY seq', h.id) }
  }

  // Caller owns the physical maintenance lock. SQL trigger independently checks fresh fence and exclusion.
  beginRollbackInTransaction(ref: DiffRef, fence: number, applying: boolean) {
    const h = this.verify(ref), s = this.s, id = randomUUID()
    authorized(summary(s, h).canRollback)
    s.changeLock(h.workspaceId, () => {
      s.run(`INSERT INTO rollbacks(id,patch_id,workspace_id,fence,stage,created_at)
        VALUES(?,?,?,?,'checking',?)`, id, h.id, h.workspaceId, fence, s.now())
      if (applying) advance(s, h, 'rolling_back', true)
      changed(s, h.chatId, 'lock')
    })
    return this.rollback(id)
  }

  rollbackStepInTransaction(id: string, pos: number, phase: 'before_step' | 'after_step', digest: string) {
    const rollback = this.rollback(id)
    authorized(rollback.stage === 'applying')
    const h = this.header(rollback.patchId)
    authorized(h.stage === 'rolling_back')
    if (phase === 'after_step') authorized(this.s.get(
      "SELECT 1 FROM change_log WHERE rollback_id=? AND pos=? AND phase='before_step'", id, pos))
    audit(this.s, h, phase, rollback, pos, digest)
  }

  rollbackInTransaction(id: string, rev: number, next: Exclude<Rollback['stage'], 'checking'>) {
    const s = this.s, old = this.rollback(id)
    revision(rev, old.rev)
    const h = this.header(old.patchId)
    if (next === 'prechecked') authorized(h.stage === 'applied')
    if (next === 'prepared' || next === 'applying' || next === 'rolled_back') authorized(h.stage === 'rolling_back')
    if (next === 'rolled_back') authorized(files(s, h.id).every(f => s.get(
      "SELECT 1 FROM change_log WHERE rollback_id=? AND pos=? AND phase='after_step'", id, f.pos)))
    s.changeLock(h.workspaceId, () => {
      check(s.run('UPDATE rollbacks SET stage=?,rev=rev+1 WHERE id=? AND rev=?', next, id, rev))
      const row = this.rollback(id)
      if (next === 'prepared') audit(s, h, 'approved', row)
      if (next !== 'applying') audit(s, h, next, row)
      if (next === 'declined' || next === 'refused' || next === 'blocked' || next === 'rolled_back') {
        advance(s, h, next === 'declined' ? 'applied' : next === 'refused' ? 'drifted' : next, true)
      }
      changed(s, h.chatId, 'lock')
    })
    return this.rollback(id)
  }
}
