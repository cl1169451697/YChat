import { randomUUID } from 'node:crypto'
import { linkSync, lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { join, posix } from 'node:path'
import { ErrorCode, isId, type Additions, type MemoryRead, type Persona } from '@shared/contracts'
import { invalidate } from '../conversations/run-state'
import { request, validPayload } from '../ipc/requests'
import { conflictName, syncDir, type DocumentStore } from '../storage/documents'
import { check, DataError, fail, parse, result, revision, validText } from '../storage/errors'
import type { YxinStore } from '../storage/store'

type Archive = { name: string; updatedAt: number | null; installation: number }
type Resolution = { id: string; contactId: string; docId: string; version: number; archiveId: string;
  backupId: string; fingerprint: string; relativePath: string; sha256: string }
type Fingerprints = { installation: string; mirror: string; archive: string; backup: string; authority: string }
type Grant = { contactId: string; rev: number; digest: string; expiresAt: number; epoch: number }

function stale(value: unknown): asserts value {
  check(value, ErrorCode.MEMORY_CONFLICT_STALE, '冲突内容已变化，请重新比对。')
}
function bytesText(data: Buffer) {
  const value = validText(data.toString())
  stale(Buffer.from(value).equals(data))
  return value
}

function versionDir(docs: DocumentStore, row: { docId: string; version: number; relativePath: string }) {
  const nonce = row.relativePath.split('/')[2]
  stale(isId(nonce) && row.relativePath === posix.join('versions', row.docId, nonce, row.version + '-memory.md'))
  return docs.dir('versions', row.docId, nonce)
}

function archives(s: YxinStore, docId: string) {
  return s.all<Archive>('SELECT * FROM memory_archives WHERE doc_id=? AND resolved=0 ORDER BY rowid', docId)
}

function archiveId(name: string) {
  const id = name.slice('memory.conflict-'.length, -3)
  stale(isId(id) && conflictName('memory', id) === name)
  return id
}

function pending(s: YxinStore, stage: 'pending' | 'installed') {
  return s.all<Resolution>(`SELECT r.*,v.relative_path,v.sha256 FROM memory_resolutions r JOIN document_versions v
    ON v.doc_id=r.doc_id AND v.version=r.version WHERE r.stage=? ORDER BY r.version`, stage)
}

function location(docs: DocumentStore, row: Resolution) {
  stale(isId(row.id) && isId(row.backupId) && isId(row.archiveId))
  const dir = docs.dir('contacts', row.contactId), versions = versionDir(docs, row)
  return { dir, versions, temp: join(versions, '.install-' + row.id), archive: join(dir, conflictName('memory', row.archiveId)), mirror: join(dir, 'memory.md'),
    moved: join(versions, '.mirror-' + row.id), saved: join(versions, '.external-' + row.id),
    backup: join(versions, '.backup-' + row.backupId), authority: join(versions, row.version + '-memory.md') }
}

// Each displacement is restartable. Only the exact directory entries reviewed by this user
// can be moved. The old mirror and the external inode remain under the immutable version.
function install(s: YxinStore, docs: DocumentStore, row: Resolution) {
  const p = location(docs, row)
  const expected: Fingerprints = JSON.parse(row.fingerprint)
  const current = docs.persona(row.contactId)
  stale(current.memory.docId === row.docId && current.memory.version === row.version)
  const version = docs.inspect(p.authority)
  stale(version?.hash === row.sha256 && version.fingerprint === expected.authority)
  stale(docs.inspect(p.backup)?.fingerprint === expected.backup)
  function move(from: string, to: string, fingerprint: string) {
    if (!lstatSync(to, { throwIfNoEntry: false })) {
      stale(docs.inspect(from)?.fingerprint === fingerprint)
      renameSync(from, to)
      syncDir(p.dir)
      syncDir(p.versions)
    }
    stale(docs.inspect(to)?.fingerprint === fingerprint)
  }
  move(p.archive, p.saved, expected.archive)
  s.options.fault?.('mirror-before-archive')
  move(p.mirror, p.moved, expected.mirror)
  const temp = lstatSync(p.temp, { bigint: true, throwIfNoEntry: false })
  if (temp) {
    if (!lstatSync(p.mirror, { throwIfNoEntry: false })) {
      stale(docs.inspect(p.temp)?.fingerprint === expected.installation)
      s.options.fault?.('mirror-before-link')
      linkSync(p.temp, p.mirror)
    }
    // After a crash between link and unlink, only the identical staged inode may resume.
    const linked = lstatSync(p.mirror, { bigint: true })
    stale(linked.isFile() && linked.dev === temp.dev && linked.ino === temp.ino && linked.nlink === 2n)
    syncDir(p.dir)
    unlinkSync(p.temp)
    syncDir(p.versions)
  }
  const copy = docs.inspect(p.mirror)
  stale(copy?.hash === row.sha256 && copy.fingerprint === expected.installation &&
    docs.inspect(p.moved)?.fingerprint === expected.mirror &&
    docs.inspect(p.saved)?.fingerprint === expected.archive && docs.inspect(p.backup)?.fingerprint === expected.backup)
  return s.tx(() => {
    check(s.run("UPDATE memory_resolutions SET stage='installed' WHERE id=? AND stage='pending'", row.id))
    check(s.run('UPDATE memory_archives SET resolved=1 WHERE doc_id=? AND name=? AND resolved=0',
      row.docId, conflictName('memory', row.archiveId)))
    const next = archives(s, row.docId)[0]
    s.run(`INSERT INTO copy_watermarks VALUES(?,?,?) ON CONFLICT(doc_id)
      DO UPDATE SET version=excluded.version,sha256=excluded.sha256`, row.docId, row.version, row.sha256)
    check(s.run('UPDATE mirror_status SET fingerprint=?,issue=?,archive=?,mirror_pending_repair=? WHERE doc_id=?',
      copy.fingerprint, next ? 'conflict' : null, next?.name ?? null, Number(!!next), row.docId))
    return !!next
  })
}

function complete(s: YxinStore, docs: DocumentStore, row: Resolution) {
  try { return install(s, docs, row) }
  catch (err) {
    if (!(err instanceof DataError && err.detail.code === ErrorCode.MEMORY_CONFLICT_STALE) &&
      (err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    // A post-CAS external edit needs a new comparison, never a retry of the pointer update.
    const p = location(docs, row)
    const expected: Fingerprints = JSON.parse(row.fingerprint)
    stale(docs.inspect(p.authority)?.fingerprint === expected.authority &&
      docs.inspect(p.backup)?.fingerprint === expected.backup)
    if (docs.inspect(p.saved)) {
      stale(!lstatSync(p.archive, { throwIfNoEntry: false }))
      linkSync(p.saved, p.archive)
      syncDir(p.dir)
      unlinkSync(p.saved)
      syncDir(p.versions)
    }
    stale(docs.inspect(p.archive))
    const displaced = docs.inspect(p.moved)
    if (displaced && displaced.fingerprint !== expected.mirror) {
      const name = conflictName('memory')
      docs.recordConflict(row.docId, name, lstatSync(p.moved).mtime.getTime())
      renameSync(p.moved, join(p.dir, name))
      syncDir(p.dir)
      syncDir(p.versions)
    }
    s.tx(() => {
      check(s.run("UPDATE memory_resolutions SET stage='conflict' WHERE id=? AND stage='pending'", row.id))
      docs.recordConflict(row.docId, conflictName('memory', row.archiveId))
    })
    return fail(ErrorCode.MEMORY_CONFLICT_STALE, '保存后又出现外部编辑，请重新核对。')
  }
}

export function recoverResolutions(s: YxinStore, docs: DocumentStore) {
  for (const row of pending(s, 'pending')) {
    try { complete(s, docs, row) }
    catch { /* Retain intent and prohibit ordinary edits; never repeat the pointer CAS. */ }
  }
  for (const row of pending(s, 'installed')) {
    try {
      const paths = location(docs, row)
      const expected: Fingerprints = JSON.parse(row.fingerprint)
      for (const [path, fingerprint] of [[paths.moved, expected.mirror], [paths.saved, expected.archive]] as const) {
        const prior = docs.inspect(path)
        if (!prior || prior.fingerprint === fingerprint) continue
        const name = conflictName('memory')
        docs.recordConflict(row.docId, name, lstatSync(path).mtime.getTime())
        renameSync(path, join(paths.dir, name))
        syncDir(paths.versions)
        syncDir(paths.dir)
      }
    } catch { s.run("UPDATE mirror_status SET issue='damaged',mirror_pending_repair=1 WHERE doc_id=?", row.docId) }
  }
}

export class MemoryConflicts {
  private grant?: Grant & { id: string }
  private closed = false
  constructor(private readonly s: YxinStore, private readonly docs: DocumentStore,
    private readonly phase2 = false, private readonly epoch: () => number = () => 0) {}

  dispose() { this.closed = true; delete this.grant }

  private comparison(p: Persona) {
    const { docs, s } = this
    const { docId, version, sha256 } = p.memory
    const dir = docs.dir('contacts', p.contactId)
    const row = s.one<{ relativePath: string }>(
      'SELECT relative_path FROM document_versions WHERE doc_id=? AND version=? AND sha256=?', docId, version, sha256)
    const versionPath = join(versionDir(docs, { docId, version, ...row }), version + '-memory.md')
    const authority = docs.inspect(versionPath), mirror = docs.inspect(join(dir, 'memory.md'))
    stale(authority && authority.hash === sha256 && mirror)
    const all = archives(s, docId)
    const files = readdirSync(dir).filter(name => name.startsWith('memory.conflict-'))
    stale(files.length === all.length && all.length && all.every(item => files.includes(item.name)))
    const copies = all.map(item => {
      const file = docs.inspect(join(dir, conflictName('memory', archiveId(item.name))))
      stale(file)
      return file
    })
    const external = copies[0]!
    const digest = JSON.stringify([p, authority.fingerprint, mirror.fingerprint, all.map(a => a.name),
      copies.map(file => file.fingerprint)])
    return { digest, authority, mirror, external, archive: all[0]!, dir, copies }
  }

  read(p: Persona): MemoryRead {
    delete this.grant
    stale(!this.closed)
    const { s, docs } = this
    try { return { rev: p.rev, memory: docs.read(p, 'memory'), conflict: null } }
    catch (err) {
      if (!(err instanceof DataError && err.detail.code === ErrorCode.BASE_CHANGED)) throw err
      const docId = p.memory.docId
      const registered = s.one<{ archive: string }>("SELECT archive FROM mirror_status WHERE doc_id=? AND issue='conflict'", docId)
      archiveId(registered.archive)
      // Pre-v3 stores had a single authoritative archive name and no trusted timestamp.
      if (!archives(s, docId).length) docs.recordConflict(docId, registered.archive)
      let pair = this.comparison(p)
      // Legacy windows must report interrupted mirror installation until the comparison UI is mounted.
      if (pair.archive.installation && !this.phase2) throw err
      if (pair.mirror.hash !== pair.authority.hash && !pair.copies.some(file => file.hash === pair.mirror.hash)) {
        const name = conflictName('memory')
        const tmp = docs.temp(pair.dir, pair.mirror.bytes)
        renameSync(tmp, join(pair.dir, name))
        syncDir(pair.dir)
        docs.recordConflict(docId, name, lstatSync(join(pair.dir, 'memory.md')).mtime.getTime())
        pair = this.comparison(p)
      }
      const conflictId = randomUUID(), expiresAt = s.now() + 300_000
      this.grant = { id: conflictId, contactId: p.contactId, rev: p.rev, digest: pair.digest, expiresAt, epoch: this.epoch() }
      return { rev: p.rev, memory: bytesText(pair.authority.bytes),
        conflict: { conflictId, externalContent: bytesText(pair.external.bytes), expiresAt,
          yxinUpdatedAt: s.get<{ createdAt: number }>(
            'SELECT created_at FROM memory_version_times WHERE doc_id=? AND version=?', docId, p.memory.version)?.createdAt ?? null,
          externalUpdatedAt: pair.archive.updatedAt } }
    }
  }

  readonly resolve: Additions['contacts']['resolveMemoryConflict'] = input => result(() => {
    check(validPayload([input]))
    const op = parse(request.resolveMemoryConflict, input)
    const { s, docs } = this
    return s.enqueue(() => {
      const grant = this.grant
      delete this.grant
      const p = docs.persona(op.contactId)
      revision(op.expectedRev, p.rev)
      stale(grant && !this.closed && grant.id === op.conflictId && grant.contactId === p.contactId &&
        grant.rev === p.rev && grant.epoch === this.epoch() && s.now() < grant.expiresAt)
      const review = () => {
        try {
          const pair = this.comparison(p)
          stale(pair.digest === grant.digest)
          return pair
        } catch { return fail(ErrorCode.MEMORY_CONFLICT_STALE, '冲突内容已变化，请重新比对。') }
      }
      const pair = review()
      const memory = op.choice === 'merge' ? op.memory :
        bytesText(op.choice === 'keep' ? pair.authority.bytes : pair.external.bytes)
      const file = docs.stage(p.contactId, 'memory', memory, p.memory)
      const id = randomUUID(), backupId = randomUUID()
      const dir = versionDir(docs, file), backup = join(dir, '.backup-' + backupId)
      const temp = join(dir, '.install-' + id)
      renameSync(docs.temp(dir, Buffer.from(memory)), temp)
      renameSync(docs.temp(dir, pair.external.bytes), backup)
      syncDir(dir)
      const authority = docs.inspect(join(dir, file.version + '-memory.md'))
      const saved = docs.inspect(backup), installation = docs.inspect(temp)
      stale(installation && installation.hash === file.sha256)
      stale(authority && authority.hash === file.sha256 && saved && saved.hash === pair.external.hash)
      const fingerprint: Fingerprints = { installation: installation.fingerprint, authority: authority.fingerprint, backup: saved.fingerprint,
        mirror: pair.mirror.fingerprint, archive: pair.external.fingerprint }
      review()
      stale(s.now() < grant.expiresAt && grant.epoch === this.epoch() && !this.closed)
      s.tx(() => {
        docs.commit(file, p)
        s.run(`INSERT INTO memory_resolutions(id,contact_id,doc_id,version,at,choice,archive_id,backup_id,fingerprint,stage)
          VALUES(?,?,?,?,?,?,?,?,?,'pending')`, id, p.contactId, file.docId, file.version, s.now(), op.choice,
        archiveId(pair.archive.name), backupId, JSON.stringify(fingerprint))
        invalidate(s, { contactId: p.contactId, queuedOnly: true })
      })
      s.options.fault?.('pointer-committed')
      const row = pending(s, 'pending').find(entry => entry.id === id)
      stale(row)
      const remaining = complete(s, docs, row)
      return { memory, remaining, rev: docs.persona(p.contactId).rev }
    })
  })
}
