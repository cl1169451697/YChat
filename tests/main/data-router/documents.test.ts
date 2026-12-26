import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, ftruncateSync, linkSync, openSync, readdirSync, readFileSync, renameSync,
  symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { providers, YxinStore, type PublishPoint } from '@main/storage'
import type { ContactInput, ContactView } from '@shared/contracts'
import { endpointId, fixture, mention, ok, text } from './fixture'

function edit(c: ContactView, changes: Partial<ContactInput>) {
  const { displayName, groupId, avatarAssetId, endpointId, sortKey, instructions } = c
  return { op: 'update', id: c.id, expectedRev: c.rev,
    value: { displayName, groupId, avatarAssetId, endpointId, sortKey, instructions, ...changes } } as const
}

it('keeps three stable endpoints, scoped health, disk WAL and one owner over restarts', async () => {
  const f = fixture()
  const snapshot = await f.snapshot()
  expect(snapshot.endpoints.map(e => e.provider)).toEqual(['codex', 'antigravity', 'claude-code'])
  expect(snapshot.health.map(h => [h.cli, h.auth, h.checkedAt])).toEqual(Array(3).fill(['unknown', 'unknown', null]))
  expect(providers['claude-code']).toMatchObject({ enabled: true, command: ['claude'], displayName: 'Claude Code' })
  expect(providers['gemini-cli'].enabled).toBe(false)
  expect(() => new YxinStore(f.root)).toThrow(/复用当前连接/)
  const health = await f.ready()
  await f.restart()
  expect(f.s.get('PRAGMA journal_mode')).toEqual({ journalMode: 'wal' })
  expect(f.s.get('PRAGMA foreign_keys')).toEqual({ foreignKeys: 1 })
  expect(f.s.get('PRAGMA busy_timeout')).toEqual({ timeout: 5000 })
  expect((await f.snapshot()).health[0]).toEqual(health)
  await f.data.endpoints.configure(endpointId, 2, resolve('/mock/other'))
  await expect(f.data.endpoints.record(health)).rejects.toMatchObject({ detail: { code: 'REV_CONFLICT' } })
  expect((await f.snapshot()).health[0]?.checkedAt).toBeNull()
  await f.data.close()
  expect(() => new YxinStore(f.root, { localUser: randomUUID() })).toThrow()
})

it('normalizes names, rejects duplicates and re-spaces exhausted integer keys with CAS', async () => {
  const f = fixture()
  const a = (await f.group('  Ａ　 组 ', 1)).group!
  expect(a.nameKey).toBe('a 组')
  const create = (name: string) => f.api.groups.apply({ op: 'create', expectedRev: 0, value: { name, sortKey: 4 } })
  expect(await create('a  组')).toMatchObject({ error: { code: 'DUPLICATE_NAME' } })
  expect(await create('未分组')).toMatchObject({ error: { code: 'INVALID' } })
  await f.group('C', 2)
  await f.group('B', 1)
  const list = (await f.snapshot()).groups
  expect(list.map(g => g.sortKey)).toEqual([1024, 2048, 3072])
  expect(list.map(g => g.name)).toEqual(['A 组', 'B', 'C'])
  const update = { op: 'update', id: a.id, expectedRev: 1, value: { name: '新组', sortKey: 5000 } } as const
  expect(await f.api.groups.apply(update)).toMatchObject({ error: { code: 'REV_CONFLICT', currentRev: 2 } })
  await ok(f.api.groups.apply({ ...update, expectedRev: 2 }))
  expect((await f.snapshot()).groups.at(-1)?.name).toBe('新组')
})

it('isolates same-name roles, serializes memory CAS, preserves history and identity through moves, deletion and restart', async () => {
  const f = fixture()
  const g = await f.group()
  const a = await f.contact('小林', { groupId: g.id, initialMemory: 'A 独有' })
  const b = await f.contact('小林', { instructions: '审查' })
  const dm = await f.dm(a.id)
  expect((await f.dm(a.id)).id).toBe(dm.id)
  expect(dm.workspaceId).toBeNull()
  const group = await f.project(a.id, b.id)
  await f.send(group, [mention(a.id), text('hi')])
  const contacts = f.api.contacts
  const read = (contactId: string) => ok(f.api.contacts.readMemory({ contactId }))
  expect(await read(b.id)).toEqual({ conflict: null, memory: '', rev: 1 })
  const concurrent = await Promise.all(['B 独有', '过期草稿'].map(memory =>
    contacts.writeMemory({ contactId: b.id, expectedRev: 1, memory })))
  expect(concurrent[0]).toEqual({ ok: true, data: { rev: 2 } })
  expect(concurrent[1]).toMatchObject({ error: { code: 'REV_CONFLICT', currentRev: 2 } })
  const avatarAssetId = (await ok(f.api.avatar.presets()))[1]!
  const moved = await ok(contacts.apply(edit(b, { displayName: '老张', groupId: g.id, avatarAssetId, sortKey: 3000 })))
  expect((await read(b.id)).rev).toBe(2)
  await ok(contacts.apply(edit(moved, { instructions: '核对行号' })))
  expect(f.data.groups.impact(g.id)).toBe(2)
  await ok(f.api.groups.apply({ op: 'delete', id: g.id, expectedRev: 1 }))
  await f.restart()
  expect(await read(a.id)).toEqual({ conflict: null, memory: 'A 独有', rev: 1 })
  expect(await read(b.id)).toEqual({ conflict: null, memory: 'B 独有', rev: 3 })
  expect((await f.dm(a.id)).id).toBe(dm.id)
  const snap = await f.snapshot(group)
  expect(snap.timeline?.messages).toHaveLength(2)
  expect(snap.timeline?.members).toHaveLength(2)
  expect(snap.contacts).toMatchObject([{ id: a.id, groupId: null, rev: 2 }, {
    id: b.id, groupId: null, instructions: '核对行号', avatarAssetId, rev: 4,
  }])
  expect(JSON.stringify(snap)).not.toContain('独有')
  expect(f.s.all('PRAGMA foreign_key_check')).toEqual([])
})

it.each(['version-synced', 'pointer-committed'] as const)('recovers the committed pointer after interruption at %s', async point => {
  let crash: PublishPoint | null = null
  const f = fixture({ fault: step => { if (crash === step) throw new Error('simulated exit') } })
  const { id: contactId } = await f.contact('甲', { initialMemory: '旧版' })
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  crash = point
  expect((await f.api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '新版' })).ok).toBe(false)
  expect(readFileSync(path, 'utf8')).toBe('旧版')
  crash = null
  await f.restart()
  const [rev, memory] = point === 'version-synced' ? [1, '旧版'] as const : [2, '新版'] as const
  expect(await ok(f.api.contacts.readMemory({ contactId }))).toEqual({ rev, memory, conflict: null })
  expect(readFileSync(path, 'utf8')).toBe(memory)
  await ok(f.api.contacts.writeMemory({ contactId, expectedRev: rev, memory: '下一版' }))
  expect(readFileSync(path, 'utf8')).toBe('下一版')
})

it('retains external edits and fails closed on missing immutable files or injected paths', async () => {
  const f = fixture()
  const { id: contactId } = await f.contact('甲', { initialMemory: '已提交' })
  const b = await f.contact('乙', { initialMemory: '乙的秘密' })
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  const version = join(f.root, f.s.one<{ relativePath: string }>(`SELECT relative_path FROM document_versions d
    JOIN personas p ON p.memory_doc=d.doc_id WHERE p.contact_id=?`, contactId).relativePath)
  writeFileSync(path, '外部')
  const api = f.api.contacts
  expect(await api.writeMemory({ contactId, expectedRev: 1, memory: '覆盖' })).toMatchObject({ error: { code: 'BASE_CHANGED' } })
  expect(readFileSync(path, 'utf8')).toBe('外部')
  expect(readFileSync(version, 'utf8')).toBe('已提交')
  renameSync(path, path + '.external')
  await ok(api.readMemory({ contactId }))
  expect(existsSync(path)).toBe(true)
  expect(await api.readMemory({ contactId, ...{ path: '/etc' } })).toMatchObject({ error: { code: 'INVALID' } })
  renameSync(version, version + '.missing')
  expect(await api.readMemory({ contactId })).toMatchObject({ error: { code: 'INTERNAL' } })
  expect(await ok(api.readMemory({ contactId: b.id }))).toMatchObject({ memory: '乙的秘密' })
})

it.each(['symlink', 'hardlink'])('rejects %s copy redirection without touching the target', async kind => {
  const f = fixture()
  const { id: contactId } = await f.contact()
  const path = join(f.root, 'contacts', contactId, 'memory.md')
  renameSync(path, path + '.old')
  const target = join(f.root, 'outside')
  writeFileSync(target, 'untouched')
  if (kind === 'symlink') symlinkSync(target, path)
  else linkSync(target, path)
  expect((await f.api.contacts.writeMemory({ contactId, expectedRev: 1, memory: 'x' })).ok).toBe(false)
  expect(readFileSync(target, 'utf8')).toBe('untouched')
})

it.each(['mirror-before-archive', 'mirror-before-link'] as const)(
  'P0-6 preserves both versions if an editor wins at %s', async at => {
    let path = ''
    const f = fixture({ fault: point => { if (point === at && path) writeFileSync(path, '外编原文\r\n') } })
    const { id: contactId } = await f.contact('甲', { initialMemory: '原版' })
    const dir = join(f.root, 'contacts', contactId)
    path = join(dir, 'memory.md')
    const result = await f.api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '我的新版本' })
    expect(result).toMatchObject({ ok: false, error: { code: 'BASE_CHANGED' } })
    const backups = readdirSync(dir).filter(name => /^memory\.conflict-.*\.md$/.test(name))
    expect(backups.some(name => readFileSync(join(dir, name), 'utf8') === '外编原文\r\n')).toBe(true)
    const evidence = f.s.one<{ issue: string; relativePath: string; fingerprint: string }>(`SELECT m.*,v.relative_path
      FROM mirror_status m JOIN personas p ON p.memory_doc=m.doc_id
      JOIN document_versions v ON v.doc_id=m.doc_id AND v.version=p.memory_version WHERE p.contact_id=?`, contactId)
    expect(evidence.issue).toBe('conflict')
    expect(JSON.parse(evidence.fingerprint)).toMatchObject({ ino: expect.any(String), size: 6,
      mtimeNs: expect.any(String), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(readFileSync(join(f.root, evidence.relativePath), 'utf8')).toBe('我的新版本')
    path = ''
    await f.restart()
    expect(await f.api.contacts.readMemory({ contactId })).toMatchObject({ error: { code: 'BASE_CHANGED' } })
    expect(backups.some(name => readFileSync(join(dir, name), 'utf8') === '外编原文\r\n')).toBe(true)
  })

it.each(['snapshot', 'restart'])('P1-3 surfaces a real archive rename failure and repairs on %s', async retry => {
  let path = ''
  const f = fixture({ fault: point => {
    if (point === 'mirror-before-archive' && path) renameSync(path, path + '.moved')
  } })
  const { id: contactId } = await f.contact('甲', { initialMemory: '原版' })
  path = join(f.root, 'contacts', contactId, 'memory.md')
  expect(await f.api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '提交过的新版' }))
    .toMatchObject({ ok: false, error: { code: 'INTERNAL', message: expect.stringContaining('待修复') } })
  const status = () => f.s.one('SELECT mirror_pending_repair,issue FROM mirror_status m JOIN personas p ON p.memory_doc=m.doc_id')
  expect(status()).toEqual({ mirrorPendingRepair: 1, issue: 'io' })
  expect(readFileSync(path + '.moved', 'utf8')).toBe('原版')
  if (retry === 'snapshot') await f.snapshot()
  else await f.restart()
  expect(status()).toEqual({ mirrorPendingRepair: 0, issue: null })
  expect(readFileSync(path, 'utf8')).toBe('提交过的新版')
  expect(await ok(f.api.contacts.readMemory({ contactId }))).toEqual({ rev: 2, memory: '提交过的新版', conflict: null })
})

it('P1-3 reports damaged role instructions rather than silently returning empty text', async () => {
  const f = fixture()
  await f.contact('甲', { instructions: '职责' })
  const { relativePath } = f.s.one<{ relativePath: string }>(
    'SELECT relative_path FROM personas p JOIN document_versions v ON v.doc_id=p.profile_doc')
  writeFileSync(join(f.root, relativePath), 'broken')
  expect(await f.api.snapshot({})).toMatchObject({ ok: false, error: { code: 'INTERNAL', message: expect.stringContaining('损坏') } })
  expect(f.s.one("SELECT issue FROM mirror_status WHERE issue IS NOT NULL")).toEqual({ issue: 'damaged' })
})

function memoryEvidence(f: ReturnType<typeof fixture>) {
  const evidence = f.s.one<{ issue: string | null; archive: string | null; relativePath: string }>(
    `SELECT m.issue,m.archive,v.relative_path FROM mirror_status m JOIN personas p ON p.memory_doc=m.doc_id
     JOIN document_versions v ON v.doc_id=m.doc_id AND v.version=p.memory_version`)
  const committed = join(f.root, evidence.relativePath)
  const versions = dirname(committed)
  return { ...evidence, committed, previous: readdirSync(versions)
    .filter(name => name.startsWith('.previous-')).map(name => join(versions, name)) }
}

it.each(['old-fd', 'new-mirror', 'same-bytes-new-inode'])(
  'P0-6 reports %s in the second rename window on this save and after restart', async scenario => {
    const external = scenario === 'same-bytes-new-inode' ? '新版本' : '外部编辑原文\r\n保留末尾\r\n'
    let fd = -1
    let path = ''
    const f = fixture({ fault: point => {
      if (point === 'mirror-before-previous' && scenario === 'old-fd') {
        ftruncateSync(fd, 0)
        writeFileSync(fd, external)
      }
      if (point === 'mirror-after-previous' && scenario === 'new-mirror') writeFileSync(path, external)
      if (point === 'mirror-after-previous' && scenario === 'same-bytes-new-inode') {
        writeFileSync(path + '.editor', external)
        renameSync(path + '.editor', path)
      }
    } })
    const { id: contactId } = await f.contact('甲', { initialMemory: '原版' })
    const dir = join(f.root, 'contacts', contactId)
    path = join(dir, 'memory.md')
    fd = openSync(path, 'r+')
    try {
      const result = await f.api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '新版本' })
      const { archive, issue, previous, committed } = memoryEvidence(f)
      expect(issue).toBe('conflict')
      expect(archive).toMatch(/^memory\.conflict-.*\.md$/)
      expect(result).toMatchObject({ ok: false, error: { code: 'BASE_CHANGED', message: expect.stringContaining(archive!) } })
      expect(readFileSync(committed, 'utf8')).toBe('新版本')
      expect(readFileSync(join(dir, archive!), 'utf8')).toBe(external)
      if (scenario === 'old-fd') {
        expect(previous).toEqual([])
        expect(readFileSync(path, 'utf8')).toBe('新版本')
      }
      await f.restart()
      expect(memoryEvidence(f)).toMatchObject({ issue: 'conflict', archive })
      expect(await f.api.contacts.readMemory({ contactId })).toMatchObject(result)
      expect(readFileSync(join(dir, archive!), 'utf8')).toBe(external)
      expect(readdirSync(dir).filter(name => name.startsWith('memory.conflict-'))).toEqual([archive])
    } finally { closeSync(fd) }
  })

it.each(['crash', 'clean'])('P0-6 promotes a divergent .previous inode on %s restart before any read', async state => {
  const f = fixture({ fault: point => {
    if (state === 'crash' && point === 'mirror-after-previous') throw Error('interrupted')
  } })
  const { id: contactId } = await f.contact('甲', { initialMemory: '旧版本' })
  const result = await f.api.contacts.writeMemory({ contactId, expectedRev: 1, memory: '新版本' })
  expect(result.ok).toBe(state === 'clean')
  const { previous } = memoryEvidence(f)
  expect(previous).toHaveLength(1)
  writeFileSync(previous[0]!, '旧文件的迟到编辑\r\n')
  await f.restart()
  const { issue, archive, committed } = memoryEvidence(f)
  expect(issue).toBe('conflict')
  expect(archive).toMatch(/^memory\.conflict-.*\.md$/)
  expect(existsSync(previous[0]!)).toBe(false)
  expect(readFileSync(join(f.root, 'contacts', contactId, archive!), 'utf8')).toBe('旧文件的迟到编辑\r\n')
  expect(readFileSync(committed, 'utf8')).toBe('新版本')
  expect(await f.api.contacts.readMemory({ contactId })).toMatchObject({
    ok: false, error: { code: 'BASE_CHANGED', message: expect.stringContaining(archive!) },
  })
})
