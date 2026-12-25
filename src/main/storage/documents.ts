import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { ErrorCode, isId, type DocPin, type Persona, type QuoteSnapshot } from '@shared/contracts'
import { authorized, check, DataError, fail, revision, sha256, validText } from './errors'
import type { YxinStore } from './store'

type Kind = 'profile' | 'memory' | 'announcement' | 'quote'
type Stored = DocPin & { relativePath: string }
type Staged = Stored & { owner: string; kind: Kind }
const names = { profile: 'profile.json', memory: 'memory.md', announcement: 'announcement.md', quote: 'quote.json' }

export function conflictName(kind: Kind, id: string = randomUUID()) {
  intact(isId(id))
  return kind + '.conflict-' + id + (names[kind].endsWith('.md') ? '.md' : '.json')
}

export class MirrorConflict extends DataError {
  constructor(readonly archive: string) {
    super({ code: ErrorCode.BASE_CHANGED, message: '检测到外部编辑，已保留冲突副本和已提交版本，请核对。', retryable: false })
  }
}
function reportConflict(name: string): never { throw new MirrorConflict(name) }

function intact(value: unknown): asserts value {
  check(value, ErrorCode.INTERNAL, '文档缺失或损坏，已暂停使用。')
}

export function syncDir(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

/** Committed pointers are authoritative. File I/O is outside SQLite transactions.
 * Call stage/commit/read helpers on the store queue. Never accept a renderer path. */
export class DocumentStore {
  constructor(private readonly s: YxinStore) {}

  dir(...segments: string[]) {
    let parent = this.s.root
    const root = lstatSync(parent)
    intact(root.isDirectory() && realpathSync(parent) === parent)
    for (const segment of segments) {
      intact(isId(segment) || ['contacts', 'chats', 'versions', 'quotes'].includes(segment))
      const path = join(parent, segment)
      if (!lstatSync(path, { throwIfNoEntry: false })) {
        mkdirSync(path, { mode: 0o700 })
        syncDir(parent)
      }
      const info = lstatSync(path)
      intact(info.isDirectory() && info.dev === root.dev && realpathSync(path) === path)
      parent = path
    }
    return parent
  }

  inspect(path: string) {
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!info) return
    intact(info.dev === lstatSync(this.s.root, { bigint: true }).dev && info.isFile() && info.nlink === 1n && info.size <= 16n * 1024n * 1024n)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const opened = fstatSync(fd, { bigint: true })
      intact(opened.dev === info.dev && opened.ino === info.ino && opened.nlink === 1n && opened.isFile())
      const bytes = readFileSync(fd)
      const after = fstatSync(fd, { bigint: true })
      const entry = lstatSync(path, { bigint: true })
      intact(after.ctimeNs === opened.ctimeNs && BigInt(bytes.length) === opened.size &&
        entry.dev === after.dev && entry.ino === after.ino && entry.ctimeNs === after.ctimeNs)
      const hash = sha256(bytes)
      return { bytes, hash, fingerprint: JSON.stringify({ dev: String(after.dev), ino: String(after.ino),
        size: bytes.length, mtimeNs: String(after.mtimeNs), sha256: hash }) }
    } finally { closeSync(fd) }
  }

  private bytes(path: string) { return this.inspect(path)?.bytes }

  temp(directory: string, bytes: Buffer) {
    const path = join(directory, '.' + randomUUID() + '.tmp')
    const fd = openSync(path, 'wx', 0o600)
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    intact(this.bytes(path)?.equals(bytes))
    return path
  }

  stage(owner: string, kind: Kind, text: string, previous?: DocPin, messageId?: string): Staged {
    check(isId(owner))
    const docId = previous?.docId ?? (kind === 'quote' ? messageId : randomUUID())
    check(isId(docId))
    const version = (previous?.version ?? 0) + 1
    const bytes = Buffer.from(validText(text, kind === 'quote' ? 16 * 1024 * 1024 : 1024 * 1024))
    const parent = this.dir('versions', docId)
    // Reserve a fresh directory exclusively so even a retry of the same version
    // after a crash cannot replace an existing immutable file.
    const nonce = randomUUID()
    const dir = join(parent, nonce)
    mkdirSync(dir, { mode: 0o700 })
    syncDir(parent)
    const name = version + '-' + names[kind]
    const tmp = this.temp(dir, bytes)
    renameSync(tmp, join(dir, name))
    syncDir(dir)
    this.s.options.fault?.('version-synced')
    return { owner, kind, docId, version, sha256: sha256(bytes), relativePath: join('versions', docId, nonce, name) }
  }

  private pending(docId: string, issue: 'damaged' | 'io' | 'conflict' | null = null) {
    this.s.run(`INSERT INTO mirror_status(doc_id,issue) VALUES(?,?) ON CONFLICT(doc_id)
      DO UPDATE SET issue=excluded.issue,mirror_pending_repair=1`, docId, issue)
  }

  recordConflict(docId: string, name: string, updatedAt: number | null = null, installation = false) {
    if (name.startsWith('memory.conflict-')) this.s.run(
      'INSERT INTO memory_archives(doc_id,name,updated_at,installation) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
      docId, name, updatedAt, Number(installation))
    // archive stores an evacuation UUID while installing, and the actual
    // visible filename for a conflict. Never join an unchecked database path.
    this.s.run(`INSERT INTO mirror_status(doc_id,issue,archive) VALUES(?,'conflict',?)
      ON CONFLICT(doc_id) DO UPDATE SET issue='conflict',archive=excluded.archive,mirror_pending_repair=1`,
    docId, name)
  }

  private promote(docId: string, kind: Kind, dir: string, versions: string, previous: string) {
    const name = conflictName(kind)
    this.recordConflict(docId, name, lstatSync(join(versions, previous)).mtime.getTime(), true)
    renameSync(join(versions, previous), join(dir, name))
    syncDir(dir)
    syncDir(versions)
    return name
  }

  // The displaced inode belongs to the PRECEDING immutable version. Check
  // even clean watermarks: an editor may have held an fd through shutdown,
  // or an earlier build may have crashed after the second rename.
  recoverPrevious() {
    const rows = this.s.all<Stored & { contactId: string; kind: 'memory' | 'profile' | 'announcement'; expectedHash: string }>(
      `SELECT v.*,d.contact_id,d.kind,p.sha256 expected_hash FROM document_versions v
       JOIN documents d ON d.id=v.doc_id JOIN document_versions p ON p.doc_id=v.doc_id AND p.version=v.version-1
       WHERE d.kind IN ('memory','profile')
       UNION ALL SELECT v.doc_id,v.version,v.sha256,v.relative_path,v.chat_id,v.kind,p.sha256
       FROM chat_files v JOIN chat_files p ON p.doc_id=v.doc_id AND p.version=v.version-1
       AND p.chat_id=v.chat_id AND p.kind=v.kind WHERE v.kind='announcement' ORDER BY version`)
    for (const row of rows) {
      try {
        const nonce = row.relativePath.split('/')[2]
        intact(isId(nonce) && row.relativePath === join('versions', row.docId, nonce, row.version + '-' + names[row.kind]))
        const versions = this.dir('versions', row.docId, nonce)
        for (const name of readdirSync(versions)) {
          if (!name.startsWith('.previous-')) continue
          const prior = this.inspect(join(versions, name))
          intact(prior)
          if (prior.hash !== row.expectedHash)
            this.promote(row.docId, row.kind, this.dir(row.kind === 'announcement' ? 'chats' : 'contacts', row.contactId), versions, name)
        }
      } catch (error) {
        this.pending(row.docId, error instanceof DataError ? 'damaged' : 'io')
      }
    }
  }

  // Repair only committed pointers, never replay an edit or broadcast memory.
  repairPending() {
    for (const { chatId } of this.s.all<{ chatId: string }>(`SELECT chat_id FROM announcement_state
      JOIN mirror_status USING(doc_id) WHERE mirror_pending_repair=1 AND (issue IS NULL OR issue='io')`)) {
      try { this.readAnnouncement(chatId) } catch { /* keep pending until verified */ }
    }
    for (const row of this.s.all<{ contactId: string; kind: 'memory' | 'profile' }>(
      `SELECT contact_id,kind FROM mirror_status m JOIN documents d ON d.id=m.doc_id
       WHERE mirror_pending_repair=1 AND (issue IS NULL OR issue='io')`)) {
      try { this.read(this.persona(row.contactId), row.kind) }
      catch { /* The persisted issue remains visible on explicit read. */ }
    }
  }

  private readFile(owner: string, kind: Kind, pin: Stored) {
    try { return this.mirror(owner, kind, pin) }
    catch (error) {
      if (error instanceof DataError) {
        this.pending(pin.docId, error.detail.code === ErrorCode.BASE_CHANGED ? 'conflict' : 'damaged')
        throw error
      }
      this.pending(pin.docId, 'io')
      fail(ErrorCode.INTERNAL, '文档副本读写失败，已标记待修复，请重新打开后核对版本。')
    }
  }

  private mirror(owner: string, kind: Kind, pin: Stored) {
    const nonce = pin.relativePath.split('/')[2]
    intact(isId(owner) && isId(pin.docId) && isId(nonce))
    const name = pin.version + '-' + names[kind]
    intact(pin.relativePath === join('versions', pin.docId, nonce, name))
    const versions = this.dir('versions', pin.docId, nonce)
    const bytes = this.bytes(join(versions, name))
    intact(bytes && sha256(bytes) === pin.sha256)
    const dir = kind === 'quote' ? this.dir('chats', owner, 'quotes') :
      kind === 'announcement' ? this.dir('chats', owner) : this.dir('contacts', owner)
    const copy = join(dir, kind === 'quote' ? pin.docId + '.json' : names[kind])
    const watermark = this.s.get<{ version: number; sha256: string }>(
      'SELECT version,sha256 FROM copy_watermarks WHERE doc_id=?', pin.docId)
    const status = this.s.get<{ fingerprint: string | null; issue: string | null; archive: string | null;
      mirrorPendingRepair: number }>(
      'SELECT fingerprint,issue,archive,mirror_pending_repair FROM mirror_status WHERE doc_id=?', pin.docId)
    const expected = (file: NonNullable<ReturnType<DocumentStore['inspect']>>) =>
      file.hash === watermark?.sha256 && (!status?.fingerprint || file.fingerprint === status.fingerprint)
    const install = (path: string, content: Buffer) => {
      const tmp = this.temp(dir, content)
      try {
        const staged = this.inspect(tmp)
        intact(staged && staged.bytes.equals(content))
        // Exclusive link, never rename over a path an editor may have recreated.
        linkSync(tmp, path)
        return staged.fingerprint
      } finally {
        unlinkSync(tmp)
        syncDir(dir)
      }
    }
    let installed: string | undefined
    const conflict = (external: Buffer, archived?: string): never => {
      const name = archived ? basename(archived) : conflictName(kind)
      if (!archived) {
        install(join(dir, name), external)
        // If another editor recreated the mirror, retain the already displaced
        // previous inode for late-write checks, distinct from the new conflict.
        if (archive) {
          const previous = '.previous-' + randomUUID()
          renameSync(archive, join(versions, previous))
          syncDir(dir)
          syncDir(versions)
          const moved = this.inspect(join(versions, previous))
          intact(moved)
          if (!expected(moved)) this.promote(pin.docId, kind, dir, versions, previous)
        }
      }
      const mtime = archived ? lstatSync(archived).mtime.getTime() :
        current && Number(BigInt(JSON.parse(current.fingerprint).mtimeNs) / 1_000_000n)
      this.recordConflict(pin.docId, name, mtime ?? null, watermark?.version !== pin.version || !!installed)
      if (archived && !lstatSync(copy, { throwIfNoEntry: false })) install(copy, external)
      reportConflict(name)
    }

    // contacts/<contactId>/{profile.json,memory.md} are human-readable
    // mirrors. versions/<docId>/<nonce>/... holds the immutable authority.
    if (kind === 'memory') {
      intact(!this.s.get("SELECT 1 FROM memory_resolutions WHERE doc_id=? AND stage='pending'", pin.docId))
      // Unknown conflict files cannot be silently consumed, overwritten or used as authority.
      for (const file of readdirSync(dir).filter(name => name.startsWith('memory.conflict-'))) {
        intact(status?.archive === file || (status?.archive && isId(status.archive) && conflictName(kind, status.archive) === file) ||
          this.s.get('SELECT 1 FROM memory_archives WHERE doc_id=? AND name=? AND resolved=0', pin.docId, file))
      }
    }
    let current = this.inspect(copy)
    let archive: string | undefined
    if (status?.archive?.startsWith(kind + '.conflict-')) {
      const storedName = status.archive
      const id = storedName.slice((kind + '.conflict-').length, storedName.lastIndexOf('.'))
      intact(storedName === conflictName(kind, id))
      // Even a byte-perfect new mirror must not conceal an old-fd conflict.
      const saved = this.inspect(join(dir, storedName))
      intact(saved)
      if (!current) install(copy, bytes)
      reportConflict(storedName)
    } else if (status?.archive) {
      archive = join(dir, conflictName(kind, status.archive))
      const prior = this.inspect(archive)
      if (prior && !expected(prior)) conflict(prior.bytes, archive)
      if (!prior) archive = undefined
    }
    if (current && !current.bytes.equals(bytes)) {
      if (!expected(current) || watermark!.version >= pin.version) conflict(current.bytes)
      // Evacuate the exact directory entry atomically. Inspect the inode
      // actually moved, not just the bytes observed before rename. Keep it
      // until installation has been checked, including across process death.
      const id = randomUUID()
      archive = join(dir, conflictName(kind, id))
      this.s.run('UPDATE mirror_status SET archive=?,mirror_pending_repair=1 WHERE doc_id=?', id, pin.docId)
      this.s.options.fault?.('mirror-before-archive')
      renameSync(copy, archive)
      syncDir(dir)
      const prior = this.inspect(archive)
      intact(prior)
      if (!expected(prior)) conflict(prior.bytes, archive)
      current = undefined
    }
    if (!current) {
      this.s.options.fault?.('mirror-before-link')
      try { installed = install(copy, bytes) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const external = this.inspect(copy)
        intact(external)
        conflict(external.bytes)
      }
      current = this.inspect(copy)
      intact(current)
      if (current.fingerprint !== installed || !current.bytes.equals(bytes)) conflict(current.bytes)
    }
    if (archive) {
      const prior = this.inspect(archive)
      intact(prior)
      if (!expected(prior)) conflict(prior.bytes, archive)
      const previous = '.previous-' + randomUUID()
      this.s.options.fault?.('mirror-before-previous')
      renameSync(archive, join(versions, previous))
      archive = undefined
      syncDir(dir)
      syncDir(versions)
      this.s.options.fault?.('mirror-after-previous')
      // Reopen the inode after the second rename. An already-open editor
      // can still modify it even though the old pathname is gone.
      const displaced = this.inspect(join(versions, previous))
      intact(displaced)
      if (!expected(displaced)) reportConflict(this.promote(pin.docId, kind, dir, versions, previous))
    }
    if (watermark?.version !== pin.version || watermark.sha256 !== pin.sha256 ||
      status?.fingerprint !== current.fingerprint || status.issue || status.archive || status.mirrorPendingRepair) {
      this.s.tx(() => {
        this.s.run(`INSERT INTO copy_watermarks VALUES(?,?,?) ON CONFLICT(doc_id)
          DO UPDATE SET version=excluded.version,sha256=excluded.sha256`, pin.docId, pin.version, pin.sha256)
        this.s.run(`INSERT INTO mirror_status(doc_id,fingerprint,mirror_pending_repair) VALUES(?,?,0)
          ON CONFLICT(doc_id) DO UPDATE SET fingerprint=excluded.fingerprint,mirror_pending_repair=0,
          issue=NULL,archive=NULL`, pin.docId, current.fingerprint)
      })
    }
    if (installed || archive) {
      // Validate the staged inode and bytes on the pathname the user sees,
      // after the last rename and watermark commit, not just after link().
      const final = this.inspect(copy)
      intact(final)
      if (final.fingerprint !== (installed ?? current.fingerprint) || !final.bytes.equals(bytes)) conflict(final.bytes)
    }
    return bytes.toString('utf8')
  }

  persona(contactId: string): Persona {
    authorized(isId(contactId) && this.s.get('SELECT 1 FROM contacts WHERE id=? AND archived_at IS NULL', contactId))
    const row = this.s.get<{ rev: number; profileDoc: string; profileVersion: number; memoryDoc: string;
      memoryVersion: number; profileHash: string; memoryHash: string }>(
      `SELECT p.*,a.sha256 profile_hash,b.sha256 memory_hash FROM personas p
       JOIN document_versions a ON a.doc_id=p.profile_doc AND a.version=p.profile_version
       JOIN document_versions b ON b.doc_id=p.memory_doc AND b.version=p.memory_version WHERE contact_id=?`, contactId)
    intact(row)
    return { contactId, rev: row.rev,
      profile: { docId: row.profileDoc, version: row.profileVersion, sha256: row.profileHash },
      memory: { docId: row.memoryDoc, version: row.memoryVersion, sha256: row.memoryHash } }
  }

  read(persona: Persona, kind: 'memory' | 'profile') {
    const pin = persona[kind]
    const stored = this.s.get<Stored>(`SELECT v.* FROM document_versions v JOIN documents d ON d.id=v.doc_id
      WHERE d.contact_id=? AND d.kind=? AND v.doc_id=? AND version=? AND sha256=?`,
    persona.contactId, kind, pin.docId, pin.version, pin.sha256)
    intact(stored)
    const text = this.readFile(persona.contactId, kind, stored)
    revision(persona.rev, this.persona(persona.contactId).rev)
    if (kind === 'memory') return text
    const parsed = JSON.parse(text)
    intact(typeof parsed?.instructions === 'string' && JSON.stringify({ instructions: parsed.instructions }) === text)
    return parsed.instructions as string
  }

  commit(file: Staged, previous?: Persona) {
    const { owner, kind, docId, version, sha256: hash, relativePath } = file
    check(kind === 'profile' || kind === 'memory')
    if (!previous) {
      this.s.run('INSERT INTO documents VALUES(?,?,?)', docId, owner, kind)
    } else {
      const active = this.persona(owner)
      revision(previous.rev, active.rev)
      intact(active[kind].docId === docId && active[kind].sha256 === previous[kind].sha256)
    }
    this.pending(docId)
    this.s.run('INSERT INTO document_versions VALUES(?,?,?,?)', docId, version, hash, relativePath)
    if (kind === 'memory') this.s.run('INSERT INTO memory_version_times VALUES(?,?,?)', docId, version, this.s.now())
    if (previous) {
      const count = this.s.run(`UPDATE personas SET ${kind}_version=${kind}_version+1,rev=rev+1
        WHERE contact_id=? AND rev=? AND ${kind}_version=?`, owner, previous.rev, version - 1)
      check(count === 1, ErrorCode.REV_CONFLICT)
    }
  }

  refresh(...files: Staged[]) {
    this.s.options.fault?.('pointer-committed')
    for (const file of files) this.readFile(file.owner, file.kind, file)
  }

  commitChat(file: Staged) {
    this.pending(file.docId)
    this.s.run('INSERT INTO chat_files VALUES(?,?,?,?,?,?)',
      file.owner, file.kind, file.docId, file.version, file.sha256, file.relativePath)
  }

  verifyQuote(chatId: string, messageId: string, quote: QuoteSnapshot) {
    const row = this.s.get<Stored>("SELECT * FROM chat_files WHERE chat_id=? AND kind='quote' AND doc_id=?", chatId, messageId)
    intact(row && this.readFile(chatId, 'quote', row) === JSON.stringify(quote))
  }

  announcement(chatId: string) {
    return this.s.get<Stored>(`SELECT * FROM chat_files WHERE chat_id=? AND kind='announcement'
      ORDER BY version DESC LIMIT 1`, chatId)
  }

  readAnnouncement(chatId: string) {
    const pin = this.announcement(chatId)
    const state = this.s.get<{ docId: string; version: number }>('SELECT doc_id,version FROM announcement_state WHERE chat_id=?', chatId)
    intact(!state || (pin?.docId === state.docId && pin.version === state.version))
    return pin ? { text: this.readFile(chatId, 'announcement', pin), rev: pin.version } : { text: '', rev: 0 }
  }

  // Legacy document-only import. A published announcement always requires both CAS checks.
  writeAnnouncement(chatId: string, expectedRev: number, text: string) {
    return this.s.enqueue(() => {
      check(this.s.get("SELECT 1 FROM conversations WHERE id=? AND kind='project'", chatId))
      authorized(!this.s.get('SELECT 1 FROM announcement_state WHERE chat_id=?', chatId))
      const previous = this.announcement(chatId)
      revision(expectedRev, previous?.version ?? 0)
      if (previous) this.readFile(chatId, 'announcement', previous)
      const file = this.stage(chatId, 'announcement', text, previous)
      this.s.tx(() => {
        revision(expectedRev, this.announcement(chatId)?.version ?? 0)
        this.commitChat(file)
      })
      this.refresh(file)
      return file.version
    })
  }
}
