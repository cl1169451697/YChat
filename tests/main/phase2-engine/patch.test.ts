import { closeSync, existsSync, renameSync, openSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import * as exchanges from '@main/security/exchange'
import { ReplacementLocked } from '@main/security/node-exchange'
import { sha256 } from '@main/workspace'
import { protectedName } from '@main/storage/content'
import { ExitProofs } from '@main/runner/recovery'
import { ApprovalGate, diffPage, diffSummary, normalizeScope, parseProposal, preserved, storedFiles, unifiedDiff } from '@main/security'
import { ok } from '../data-router/fixture'
import { patch } from './project'

it('journals all preimages, publishes under one native approval, and restores bytes and mode with new fences', async () => {
  const p = await patch()
  const originalMode = statSync(join(p.dir, 'b.ts')).mode & 0o777
  const ref = await p.publish()
  expect(p.review).toHaveBeenCalledTimes(1)
  expect(diffSummary(p.s, p.key.runId)).toMatchObject({ state: 'applied', fileCount: 3, added: 3, deleted: 2, canRollback: true })
  expect(storedFiles(p.s, ref.diffId).map(row => !!row.beforeId)).toEqual([false, true, true])
  const detail = await ok(p.diff.getDetail({ ...ref, index: 1, offset: 0 }))
  expect(detail.hunks[0]?.lines.map(l => l.kind)).toEqual(['context', 'remove', 'add'])
  expect(readFileSync(join(p.dir, 'b.ts'), 'utf8')).toBe('one\r\nthree\r\n')
  const check = await ok(p.diff.checkRollback(ref))
  expect(p.locks.state(p.root)).toBe('idle')
  if (!check.canRollback) throw Error(JSON.stringify(check))
  const args = { ...ref, checkId: check.checkId }
  expect(await ok(p.diff.rollback(args))).toMatchObject({ state: 'rolled_back' })
  await ok(p.diff.rollback(args))
  expect(p.confirmRollback).toHaveBeenCalledTimes(1)
  expect(existsSync(join(p.dir, 'a.md'))).toBe(false)
  expect(readFileSync(join(p.dir, 'b.ts'), 'utf8')).toBe('one\r\ntwo\r\n')
  expect(statSync(join(p.dir, 'b.ts')).mode & 0o777).toBe(originalMode)
  expect(readFileSync(join(p.dir, 'c.md'), 'utf8')).toBe('末行')
  expect(p.s.all('SELECT fence,stage FROM rollbacks ORDER BY fence')).toEqual([
    { fence: 2, stage: 'prechecked' }, { fence: 3, stage: 'rolled_back' }])
  expect(p.s.all("SELECT * FROM change_log WHERE phase='after_step'")).toHaveLength(6)
  expect(() => p.s.run("UPDATE change_log SET evidence='{}'")).toThrow()
}, process.platform === 'win32' ? 180_000 : 20_000)

it.each(['../escape.md', 'dev.env.local', 'dev.env.local.md', 'file.pem', '.git/a.ts', 'my-service-account.md',
  'mySecrets.md', 'a.key', 'file%2fnew.ts', 'package.json', 'node_modules/a.ts', 'lib/.envrc'])('rejects %s', path => {
  expect(() => normalizeScope([{ path: 'a.md', op: 'create' }, { path, op: 'modify' }])).toThrow()
})
it('hard rejects delete, duplicate keys, aliases, stray operations and empty modifications', async () => {
  expect(() => normalizeScope([{ op: 'delete', path: 'a.md' }])).toThrow('PATCH_INVALID')
  expect(() => normalizeScope([{ op: 'modify', path: 'a.md' }, { op: 'create', path: 'A.md' }])).toThrow()
  const p = await patch()
  for (const value of ['{"files":[],"files":[]}', '{"files":[{"op":"delete","path":"b.ts","text":"x"}]}',
    JSON.stringify(p.proposal) + ' prose']) expect(() => parseProposal(value, p.scope.files, 'proposal')).toThrow('PATCH_INVALID')
  p.proposal.files[1]!.text = ''
  await expect(p.apply()).rejects.toThrow('PATCH_INVALID')
  expect(p.review).not.toHaveBeenCalled()
})

const privateFiles = ['demo.auth.json', 'cookies.json', 'prod.api-key.json', 'prod.private-key.json']

it('uses one normalized segment rule for mixed patches, snapshots and attachment material', async () => {
  const p = await patch()
  const names = [...privateFiles, 'OauthCache.json', 'clientCookieJar.json', 'myApiKey.ts',
    'private_key_note.md', 'someSecretValue.ts', 'UserCredentials.json', 'sessionTokenCache.ts',
    'myService_AccountData.json', 'prod.access-key.json', 'config.passwd.txt', 'prod.ＡＵＴＨ.json',
    '.env', 'dev.env', 'dev.env.local', 'id_rsa2', 'id_ed25519backup', 'id_dsa', 'id_ecdsa',
    '.npmrc', '.netrc', '.git', '.config', '.ssh', '.aws', 'cert.pem', 'test.key', 'test.p12', 'test.pfx']
  for (const name of names) {
    expect(protectedName(name), name).toBe(true)
    expect(() => normalizeScope([{ op: 'modify', path: name + '/safe.ts' }])).toThrow()
    if (name !== '.git') writeFileSync(join(p.dir, name), 'sensitive')
  }
  const base = p.snapshots.capture(p.workspace)
  for (const name of names.filter(n => n !== '.git'))
    expect(base.files.find(file => file.path === name)?.sha256, name).toBeNull()
  for (const path of privateFiles) {
    p.scope.files[0]!.path = p.proposal.files[0]!.path = path
    await expect(p.apply()).rejects.toThrow('UNSAFE_PATH')
    expect(readFileSync(join(p.dir, path), 'utf8')).toBe('sensitive')
  }
  expect(p.review).not.toHaveBeenCalled()
  expect(diffSummary(p.s, p.key.runId)).toBeNull()
  expect(readFileSync(join(p.dir, 'b.ts'), 'utf8')).toBe('one\r\ntwo\r\n')
  expect(protectedName('regular.json')).toBe(false)
})

it('withholds paths and frozen bytes of historical sensitive files even when their hashes verify', async () => {
  const p = await patch()
  const ref = await p.publish()
  // Append fixture rows with genuine private version bytes to represent a
  // legacy card created before enforcement. Leave immutable triggers intact.
  for (const [i, path] of privateFiles.entries()) {
    const body = 'historical content ' + i
    p.s.run('INSERT INTO patch_files(patch_id,pos,path,path_key,op,candidate_id,candidate_hash,added,deleted) VALUES(?,?,?,?,?,?,?,?,?)',
      ref.diffId, i + 3, path, path, 'create', exchanges.saveVersion(p.s.root, body), sha256(body), 1, 0)
    expect(await p.diff.getDetail({ ...ref, index: i + 3, offset: 0 }))
      .toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } })
  }
  const card = diffSummary(p.s, ref.runId)!
  expect(card.files.slice(3)).toEqual(privateFiles.map((_, i) => ({ index: i + 3, restricted: true })))
  expect(card.canRollback).toBe(false)
  expect(JSON.stringify(card)).not.toContain('historical content')
}, 60000)

it('rejects symlink escape before approval and never installs another item', async () => {
  const p = await patch()
  symlinkSync(p.s.root, join(p.dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  p.scope.files[0]!.path = p.proposal.files[0]!.path = 'link/a.md'
  await expect(p.apply()).rejects.toThrow()
  expect(p.review).not.toHaveBeenCalled()
  expect(existsSync(join(p.s.root, 'a.md'))).toBe(false)
})

it('burns approval after a mismatched candidate and detects a concurrent edit during confirmation', async () => {
  const p = await patch()
  const token = await p.approvals.requestBatch(p.scope, p.proposal)
  const forged = structuredClone(p.proposal)
  forged.files[2]!.text = 'changed'
  expect(() => p.approvals.consumeBatch(token, p.scope, forged)).toThrow()
  expect(() => p.approvals.consumeBatch(token, p.scope, p.proposal)).toThrow('APPROVAL_EXPIRED')
  p.review.mockImplementation(async () => { writeFileSync(join(p.dir, 'b.ts'), 'mine'); return true })
  await expect(p.apply()).rejects.toThrow('BASE_CHANGED')
  expect(readFileSync(join(p.dir, 'b.ts'), 'utf8')).toBe('mine')
  expect(existsSync(join(p.dir, 'a.md'))).toBe(false)
})

it('blocks mid-publication without undoing or losing a concurrent external write', async () => {
  const p = await patch()
  // after_step commits are intentionally silent. Inject on the first post-swap scan.
  const capture = p.snapshots.capture.bind(p.snapshots)
  p.snapshots.capture = w => {
    if (existsSync(join(p.dir, 'a.md'))) writeFileSync(join(p.dir, 'c.md'), 'outside')
    return capture(w)
  }
  await expect(p.apply()).rejects.toThrow('PUBLICATION_UNCERTAIN')
  expect(p.locks.state(p.root)).toBe('blocked')
  expect(readFileSync(join(p.dir, 'c.md'), 'utf8')).toBe('outside')
  expect(readFileSync(join(p.dir, 'a.md'), 'utf8')).toBe('new\n')
  expect(diffSummary(p.s, p.key.runId)?.state).toBe('blocked')
})
it.each(['modify-only','mixed'] as const)('handles a locked replacement in a %s patch', async kind => {
  const p = await patch(kind)
  const target = join(p.dir, 'b.ts')
  const before = statSync(target, { bigint: true })
  const fd = openSync(target, 'r+')
  // Windows exercises the real rename. On POSIX inject the same verified
  // refusal only at the install step, after the normal preflight.
  const exchange = exchanges.exchange
  const mock = process.platform === 'win32' ? undefined : vi.spyOn(exchanges, 'exchange').mockImplementation((...args) => {
    if (args[2] === 'b.ts' && args[5]) throw new ReplacementLocked()
    return exchange(...args)
  })
  try {
    const partial = kind === 'mixed'
    await expect(p.apply()).rejects.toThrow(partial ? 'PUBLICATION_UNCERTAIN' : 'LOCK_CONFLICT')
    expect(p.review).toHaveBeenCalledOnce()
    expect(readFileSync(target, 'utf8')).toBe('one\r\ntwo\r\n')
    expect(statSync(target, { bigint: true })).toMatchObject({
      dev: before.dev, ino: before.ino, mtimeNs: before.mtimeNs, mode: before.mode, nlink: 1n,
    })
    expect(readFileSync(join(p.dir, 'c.md'), 'utf8')).toBe('末行')
    expect(existsSync(join(p.dir, 'a.md'))).toBe(partial)
    if (partial) expect(readFileSync(join(p.dir, 'a.md'), 'utf8')).toBe('new\n')
    expect(diffSummary(p.s, p.key.runId)?.state).toBe(partial ? 'blocked' : 'aborted')
    expect(p.locks.state(p.root)).toBe(partial ? 'blocked' : 'writing')
    new ExitProofs(p.f.data, p.access, p.snapshots).recoverChanges()
    expect(diffSummary(p.s, p.key.runId)?.state).toBe(partial ? 'blocked' : 'aborted')
  } finally { mock?.mockRestore(); closeSync(fd) }
})

// Windows cannot displace an open target. Exercise the same quarantine
// integrity checks by opening the actual saved inode after publication.
async function publishForLateWrite(p: Awaited<ReturnType<typeof patch>>) {
  if (process.platform !== 'win32') {
    const fd = openSync(join(p.dir, 'b.ts'), 'r+')
    try { return { ref: await p.publish(), fd } }
    catch (error) { closeSync(fd); throw error }
  }
  const ref = await p.publish()
  const { evidence } = p.s.one<{ evidence: string }>(
    "SELECT evidence FROM change_log WHERE patch_id=? AND phase='after_step' AND pos=1", ref.diffId)
  const dir = join(p.s.root, 'versions', JSON.parse(evidence).displaced.id)
  const saved = join(dir, readdirSync(dir)[0]!, 'entry')
  expect(readFileSync(saved, 'utf8')).toBe('one\r\ntwo\r\n')
  return { ref, fd: openSync(saved, 'r+') }
}

it('retains displaced inodes and detects late writes on old descriptors', async () => {
  const p = await patch()
  const { ref, fd } = await publishForLateWrite(p)
  try {
    writeSync(fd, 'outside')
    expect(() => preserved(p.s, ref.diffId)).toThrow()
    expect(await ok(p.diff.checkRollback(ref))).toMatchObject({ canRollback: false })
  } finally { closeSync(fd) }
})
it.each(['precheck', 'confirm', 'after-check'])('detects drift at %s with zero rollback writes', async phase => {
  const p = await patch()
  const ref = await p.publish()
  const edit = () => writeFileSync(join(p.dir, 'c.md'), 'external')
  if (phase === 'precheck') edit()
  const check = await ok(p.diff.checkRollback(ref))
  if (phase === 'precheck') expect(check).toMatchObject({ canRollback: false, driftedFiles: [{ index: 2, reason: 'changed' }] })
  else {
    if (!check.canRollback) throw Error()
    if (phase === 'confirm') p.confirmRollback.mockImplementation(async () => { edit(); return true })
    else edit()
    expect(await p.diff.rollback({ ...ref, checkId: check.checkId })).toMatchObject({
      ok: false, error: { code: 'ROLLBACK_CONFLICT', driftedFiles: [{ index: 2 }] } })
  }
  expect(readFileSync(join(p.dir, 'a.md'), 'utf8')).toBe('new\n')
  expect(readFileSync(join(p.dir, 'c.md'), 'utf8')).toBe('external')
  expect(p.locks.state(p.root)).toBe('idle')
})
it('rejects a stale maintenance fence and a blocked physical root', async () => {
  const p = await patch()
  const ref = await p.publish()
  p.s.run('UPDATE workspaces SET next_fence=1')
  expect(await p.diff.checkRollback(ref)).toMatchObject({ error: { code: 'LOCK_CONFLICT' } })
  p.s.run('UPDATE workspaces SET next_fence=2')
  p.s.run("UPDATE diff_summaries SET stage='blocked'")
  expect(await p.diff.checkRollback(ref)).toMatchObject({ ok: false })
})
it('handles independent hunks and final newline changes', () => {
  const middle = 'same\n'.repeat(10)
  expect(unifiedDiff('a\n' + middle + 'b', 'A\n' + middle + 'b\n')).toMatchObject({ added: 2, deleted: 2 })
  expect(unifiedDiff('a\n' + middle + 'b', 'A\n' + middle + 'b\n').hunks).toHaveLength(2)
})

it('blocks recovered late writes without changing the original terminal run', async () => {
  const p = await patch()
  const { ref, fd } = await publishForLateWrite(p)
  try {
    writeSync(fd, 'late')
    const proofs = new ExitProofs(p.f.data, p.access, p.snapshots)
    proofs.recoverChanges()
    expect(p.s.one('SELECT stage FROM diff_summaries WHERE id=?', ref.diffId)).toEqual({ stage: 'blocked' })
    expect(p.s.one('SELECT state FROM runs WHERE id=?', ref.runId)).toEqual({ state: 'succeeded' })
    expect(p.s.one('SELECT lock_state FROM root_locks')).toEqual({ lockState: 'blocked' })
  } finally { closeSync(fd) }
})

it('rejects a replaced physical root without following or revealing its new target', async () => {
  const p = await patch()
  const ref = await p.publish()
  const moved = p.dir + '-moved'
  renameSync(p.dir, moved)
  try {
    expect(await ok(p.diff.checkRollback(ref))).toMatchObject({
      canRollback: false, driftedFiles: [{ index: null, reason: 'unsafe' }] })
    expect(readFileSync(join(moved, 'a.md'), 'utf8')).toBe('new\n')
  } finally { renameSync(moved, p.dir) }
})

it('expires native approval, validates the aggregate byte cap and refuses a forged fence', async () => {
  const p = await patch()
  let now = 1
  const gate = new ApprovalGate(p.approvals.policy, { confirm: async () => false, review: p.review }, () => now)
  const first = await gate.requestBatch(p.scope, p.proposal)
  now += 60000
  expect(() => gate.consumeBatch(first, p.scope, p.proposal)).toThrow('APPROVAL_EXPIRED')
  const second = await gate.requestBatch(p.scope, p.proposal)
  expect(() => gate.consumeBatch(second, { ...p.scope, fence: 99 }, p.proposal)).toThrow('UNAUTHORIZED')
  p.proposal.files[0]!.text = 'x'.repeat(262144)
  await expect(p.apply()).rejects.toThrow('PATCH_INVALID')
})
it('paginates only bounded frozen hunks and omits oversized lines entirely', () => {
  const after = 'too long'.repeat(1024) + '\n' + 'more\n'.repeat(240)
  const first = diffPage('', after, 0, 3, 0)
  expect(first.next).toBe(120)
  expect(first.hunks[0]?.lines[0]?.kind).toBe('omitted')
  expect(JSON.stringify(first)).not.toContain('too long')
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(16384)
  expect(diffPage('', after, 0, 3, 240).next).toBeNull()
})
