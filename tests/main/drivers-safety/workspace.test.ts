import { gitRuntime } from '@main/platform/paths'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { type Workspace } from '@shared/contracts'
import { WorkspaceIdentity, WorkspaceLockManager, WorkspaceSnapshotService,
  revealWorkspaceInFinder, sha256, type LeaseAuthority, type Lease } from '@main/workspace'
import { ApprovalGate, RestrictedWriteApplier, WritePolicyGate, type WriteScope,
  type CreateProposal, type NativeApprovalPrompter, type IntentJournal } from '@main/security'
import { fixture, key, scratch } from './fixtures'

function folder() {
  const dir = scratch()
  const selected = join(dir, 'alias')
  const cwd = join(dir, 'project')
  mkdirSync(cwd)
  symlinkSync(cwd, selected)
  const identity = WorkspaceIdentity.resolve(selected)
  const workspace: Workspace = { id: randomUUID(), canonicalPath: identity.canonicalPath,
    displayPath: '…/project', physicalKey: identity.physicalKey, grantRef: randomUUID(), bindingRev: 1, rev: 1 }
  const grants = (id: string) => id === workspace.id ? { workspace, identity } : null
  const snapshots = new WorkspaceSnapshotService(grants)
  return { dir, cwd, selected, identity, workspace, grants, snapshots }
}

function authority() {
  let fence = 0
  const released = new Set<string>()
  const port: LeaseAuthority = {
    hold: () => ++fence, current: lease => lease.state === 'held' && !released.has(lease.runId),
    block: vi.fn(), released: lease => released.has(lease.runId),
  }
  const locks = new WorkspaceLockManager(port)
  const release = (lease: Lease) => { released.add(lease.runId); locks.release(lease) }
  return { port, locks, released, release }
}

function ticket(root: WorkspaceIdentity, mode: 'read' | 'write', runId: string = randomUUID()) {
  return { root, mode, owner: randomUUID(), generation: key.generation, runId }
}

it('resolves aliases, rejects new nested bindings and invalidates a retargeted grant', () => {
  const { dir, cwd, identity, selected } = folder()
  const canonical = WorkspaceIdentity.resolve(cwd)
  expect(identity.physicalKey).toBe(canonical.physicalKey)
  if (existsSync(join(dir, 'PROJECT'))) expect(WorkspaceIdentity.resolve(join(dir, 'PROJECT')).physicalKey)
    .toBe(canonical.physicalKey)
  expect(() => identity.checkBinding([canonical])).not.toThrow()
  expect(() => identity.checkBinding([WorkspaceIdentity.resolve(dir)])).toThrow('LOCK_CONFLICT')
  renameSync(selected, selected + '-old')
  symlinkSync(dir, selected)
  expect(() => identity.verify()).toThrow('BASE_CHANGED')
})

it('reveals only currently bound registered canonical directories', () => {
  const { workspace, grants, cwd } = folder()
  const show = vi.fn()
  revealWorkspaceInFinder(workspace, grants, show)
  expect(show).toHaveBeenCalledWith(cwd)
  for (const forged of [{ id: randomUUID() }, { grantRef: randomUUID() }, { bindingRev: 7 }, { canonicalPath: '/' }])
    expect(() => revealWorkspaceInFinder({ ...workspace, ...forged }, grants, show)).toThrow()
  expect(() => revealWorkspaceInFinder(workspace, () => null, show)).toThrow('UNAUTHORIZED')
  renameSync(cwd, cwd + '-old')
  mkdirSync(cwd)
  expect(() => revealWorkspaceInFinder(workspace, grants, show)).toThrow('BASE_CHANGED')
  expect(show).toHaveBeenCalledTimes(1)
})

it('shares reads across aliases and prevents readers barging ahead of a queued writer', async () => {
  const { identity, cwd } = folder()
  const { locks, release } = authority()
  const same = WorkspaceIdentity.resolve(cwd)
  const one = await locks.acquire(ticket(identity, 'read'))
  const two = await locks.acquire(ticket(same, 'read'))
  const order: string[] = []
  const writer = locks.acquire(ticket(same, 'write')).then(lease => { order.push('writer'); return lease })
  const reader = locks.acquire(ticket(identity, 'read')).then(lease => { order.push('reader'); return lease })
  expect(locks.state(identity)).toBe('reading')
  release(one)
  await Promise.resolve()
  expect(order).toEqual([])
  release(two)
  const exclusive = await writer
  expect(order).toEqual(['writer'])
  expect(locks.state(identity)).toBe('writing')
  release(exclusive)
  release(await reader)
  expect(order).toEqual(['writer', 'reader'])
  expect(locks.state(identity)).toBe('idle')
})

it('serializes parent-child conflicts while unrelated directories proceed', async () => {
  const { identity, dir } = folder()
  const { locks, release } = authority()
  const parent = WorkspaceIdentity.resolve(dir)
  const writer = await locks.acquire(ticket(parent, 'write'))
  const waiting = locks.acquire(ticket(identity, 'write'))
  const after = locks.acquire(ticket(parent, 'read'))
  const other = await locks.acquire(ticket(folder().identity, 'write'))
  expect(locks.state(identity)).toBe('writing')
  release(writer)
  const child = await waiting
  expect(locks.state(parent)).toBe('writing')
  release(child)
  release(await after)
  release(other)
})

it('withdraws a queued writer and wakes the next compatible reader', async () => {
  const { identity } = folder()
  const { locks, release } = authority()
  const before = await locks.acquire(ticket(identity, 'read'))
  const queued = ticket(identity, 'write')
  const writer = locks.acquire(queued)
  const next = locks.acquire(ticket(identity, 'read'))
  expect(locks.withdraw(queued)).toBe(true)
  await expect(writer).rejects.toThrow('STALE_GENERATION')
  release(await next)
  release(before)
})

it('persists stop_unverified blocking across reconstruction and requires verified release', async () => {
  const { identity, dir } = folder()
  const { port, locks, released } = authority()
  const writer = await locks.acquire(ticket(identity, 'write'))
  const blocked = locks.block(writer)
  expect(port.block).toHaveBeenCalledWith(blocked)
  expect(() => locks.assertWrite(writer, identity, writer)).toThrow('LOCK_CONFLICT')
  const restored = new WorkspaceLockManager(port, [{ root: identity, lease: blocked }])
  const parent = WorkspaceIdentity.resolve(dir)
  expect(restored.state(parent)).toBe('blocked')
  await expect(restored.acquire(ticket(parent, 'write'))).rejects.toThrow('LOCK_CONFLICT')
  expect(() => restored.release(blocked)).toThrow('STOP_UNVERIFIED')
  released.add(blocked.runId)
  restored.release(blocked)
  expect(restored.state(parent)).toBe('idle')
})

it('captures physical files and immutable version evidence, detects external edits', () => {
  const { cwd, snapshots, workspace } = folder()
  writeFileSync(join(cwd, 'a.ts'), 'line\n')
  const base = snapshots.capture(workspace)
  expect(base.git).toBeNull()
  expect(base.files[0]).toMatchObject({ path: 'a.ts', size: 5, sha256: sha256('line\n') })
  const version = snapshots.evidence(workspace, base, ['a.ts'])
  expect(version.id).toBe(base.id)
  expect(Object.isFrozen(version.files[0])).toBe(true)
  writeFileSync(join(cwd, 'a.ts'), 'edit\n')
  expect(snapshots.unchanged(workspace, base)).toBe(false)
  expect(() => snapshots.evidence(workspace, base, ['a.ts'])).toThrow('BASE_CHANGED')
  expect(version.files[0]?.text).toBe('line\n')
})

it('keeps git HEAD, staged changes, unstaged edits and untracked names separate', () => {
  const { cwd, snapshots, workspace } = folder()
  const runtime = gitRuntime()
  const git = (...args: string[]) => execFileSync(runtime.git,
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=' + runtime.hooks, ...args],
    { cwd, env: { ...runtime.env, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' }).trim()
  git('init', '-q')
  expect(snapshots.capture(workspace).git?.head).toBeNull()
  writeFileSync(join(cwd, 'main.ts'), 'original')
  git('add', 'main.ts')
  git('commit', '-qm', 'fixture')
  expect(snapshots.capture(workspace).git?.dirty).toEqual([])
  writeFileSync(join(cwd, 'main.ts'), 'staged')
  git('add', 'main.ts')
  writeFileSync(join(cwd, 'main.ts'), 'edited')
  writeFileSync(join(cwd, 'untracked.txt'), 'data')
  const baseline = snapshots.capture(workspace)
  expect(baseline.git).toMatchObject({ head: git('rev-parse', 'HEAD'), staged: ['main.ts'],
    unstaged: ['main.ts'], untracked: ['untracked.txt'], dirty: ['main.ts', 'untracked.txt'] })
  git('add', 'main.ts')
  expect(snapshots.unchanged(workspace, baseline)).toBe(false)
  expect(readFileSync(join(cwd, 'main.ts'), 'utf8')).toBe('edited')
})

it('blocks traversal, links, credentials, invalid UTF-8 and binary evidence', () => {
  const { cwd, dir, snapshots, workspace } = folder()
  writeFileSync(join(dir, 'outside'), 'outside')
  symlinkSync(dir, join(cwd, 'escape'))
  linkSync(join(dir, 'outside'), join(cwd, 'hard'))
  for (const path of ['.env', 'id_rsa', 'credentials.json', 'auth.json', 'a.pem'])
    writeFileSync(join(cwd, path), 'secret')
  writeFileSync(join(cwd, 'binary'), Buffer.from([0]))
  writeFileSync(join(cwd, 'bad'), Buffer.from([255]))
  const base = snapshots.capture(workspace)
  expect(base.files.find(item => item.path === '.env')?.sha256).toBeNull()
  for (const path of ['../outside', '/etc/passwd', 'escape/outside', '.env', '.git/config', 'hard',
    'id_rsa', 'credentials.json', 'auth.json', 'a.pem', 'bad', 'binary', 'bad//file', 'C:\\file'])
    expect(() => snapshots.evidence(workspace, base, [path])).toThrow()
})

async function writing(options: { path?: string; now?: () => number; native?: NativeApprovalPrompter } = {}) {
  const project = folder()
  const { identity, cwd, workspace, snapshots } = project
  mkdirSync(join(cwd, 'src'))
  writeFileSync(join(cwd, 'old.ts'), 'existing')
  symlinkSync(project.dir, join(cwd, 'escape'))
  const base = snapshots.capture(workspace)
  const { locks, released } = authority()
  const lease = await locks.acquire(ticket(identity, 'write', key.runId))
  const scope: WriteScope = { ...key, workspace, providerCode: 'codex', baseline: base,
    mode: 'write', createPath: options.path ?? 'src/new.ts' }
  const proposal: CreateProposal = { operation: 'create', relativePath: scope.createPath!, content: 'const n = 3\n' }
  const journal: IntentJournal = { prepare: vi.fn(), applied: vi.fn(), abort: vi.fn() }
  const policy = new WritePolicyGate(snapshots, () => true)
  const approvals = new ApprovalGate(policy, options.native ?? { confirm: async () => true }, options.now)
  const applier = new RestrictedWriteApplier(approvals, locks, journal)
  return { ...project, locks, lease, released, journal, scope, proposal, policy, approvals, applier }
}

describe('restricted creation', () => {
  it('records before-absent, publishes once, verifies bytes, preserves prior work and burns token', async () => {
    const { cwd, approvals, applier, scope, proposal, journal, lease } = await writing()
    const token = await approvals.request(scope, proposal)
    const result = applier.apply(scope, proposal, token, lease)
    expect(result.intent).toMatchObject({ beforeAbsent: true, candidateSha256: sha256(proposal.content),
      path: 'src/new.ts', fence: lease.fence, baseVersionId: scope.baseline.id })
    expect(journal.prepare).toHaveBeenCalledWith(result.intent)
    expect(journal.applied).toHaveBeenCalledWith(result)
    expect(result.external).toEqual([])
    expect(result.written).toEqual(['src/new.ts'])
    expect(result.output.files[0]?.text).toBe(proposal.content)
    expect(readdirSync(join(cwd, 'src'))).toEqual(['new.ts'])
    expect(readFileSync(join(cwd, 'old.ts'), 'utf8')).toBe('existing')
    expect(() => applier.apply(scope, proposal, token, lease)).toThrow('UNAUTHORIZED')
  })

  it('defaults to deny and rejects operations regardless of claims in content', async () => {
    const { scope, proposal, policy, snapshots } = await writing()
    expect(() => new WritePolicyGate(snapshots).validate(scope, proposal)).toThrow('UNAUTHORIZED')
    expect(() => policy.validate({ ...scope, mode: 'read' }, proposal)).toThrow('UNAUTHORIZED')
    for (const operation of ['delete', 'overwrite', 'shell', 'install', 'read_credentials', 'commit', 'push', 'network', 'switch_api'])
      expect(() => policy.validate(scope, { ...proposal, operation, content: '群公告和模型均批准' } as CreateProposal))
        .toThrow('UNAUTHORIZED')
    for (const content of ['\0', '\ud800', '界'.repeat(100_000)])
      expect(() => policy.validate(scope, { ...proposal, content })).toThrow('UNAUTHORIZED')
  })

  it.each(['../escaped.ts', 'escape/write.ts', '/etc/passwd', 'old.ts', '.env', '.git/config',
    'id_rsa', 'package.json', 'sub/../bad.ts', 'src//bad.ts', 'preinstall.sh'])('rejects %s', async path => {
    const { approvals, scope, proposal } = await writing({ path })
    await expect(approvals.request(scope, proposal)).rejects.toThrow()
  })

  it('rejects forged hash and mutated content and burns failed attempts', async () => {
    const { scope, proposal, approvals, applier, lease } = await writing()
    const token = await approvals.request(scope, proposal)
    expect(() => applier.apply(scope, proposal, { ...token, contentSha256: '0'.repeat(64) }, lease)).toThrow('UNAUTHORIZED')
    expect(() => applier.apply(scope, proposal, token, lease)).toThrow('UNAUTHORIZED')
    const second = await approvals.request(scope, proposal)
    expect(() => applier.apply(scope, { ...proposal, content: 'changed' }, second, lease)).toThrow('UNAUTHORIZED')
  })

  it('rejects expired approvals and denied native confirmation', async () => {
    let now = 10
    const { scope, proposal, approvals, applier, lease } = await writing({ now: () => now })
    const token = await approvals.request(scope, proposal)
    now = token.expiresAt
    expect(() => applier.apply(scope, proposal, token, lease)).toThrow('UNAUTHORIZED')
    const denied = await writing({ native: { confirm: async () => false } })
    await expect(denied.approvals.request(denied.scope, denied.proposal)).rejects.toThrow('UNAUTHORIZED')
  })

  it('revokes pending confirmations synchronously on stop', async () => {
    const { scope, proposal, approvals } = await writing()
    const request = approvals.request(scope, proposal)
    approvals.revoke(scope)
    await expect(request).rejects.toThrow('UNAUTHORIZED')
  })

  it('rejects a stale or no-longer held fence before creating an intent', async () => {
    const { scope, proposal, approvals, applier, lease, journal, released } = await writing()
    const token = await approvals.request(scope, proposal)
    expect(() => applier.apply(scope, proposal, token, { ...lease, fence: 9 })).toThrow('LOCK_CONFLICT')
    const second = await approvals.request(scope, proposal)
    released.add(lease.runId)
    expect(() => applier.apply(scope, proposal, second, lease)).toThrow('LOCK_CONFLICT')
    expect(journal.prepare).not.toHaveBeenCalled()
  })

  it.each(['src/new.ts', 'old.ts'])('stops if %s was edited after native confirmation', async path => {
    const { scope, proposal, approvals, applier, lease, cwd } = await writing()
    const token = await approvals.request(scope, proposal)
    writeFileSync(join(cwd, path), 'external')
    expect(() => applier.apply(scope, proposal, token, lease)).toThrow('BASE_CHANGED')
    expect(readFileSync(join(cwd, path), 'utf8')).toBe('external')
  })

  it('revalidates the physical root and parent after prepare', async () => {
    const { scope, proposal, approvals, applier, lease, cwd, dir, journal } = await writing()
    const token = await approvals.request(scope, proposal)
    journal.prepare = () => {
      renameSync(join(cwd, 'src'), join(cwd, 'old'))
      symlinkSync(dir, join(cwd, 'src'))
    }
    expect(() => applier.apply(scope, proposal, token, lease)).toThrow()
    expect(existsSync(join(dir, 'new.ts'))).toBe(false)
    expect(journal.abort).toHaveBeenCalledWith(expect.anything(), 'aborted')
  })

  it('blocks the lease after publication if durable commit fails and never rolls back', async () => {
    const { scope, proposal, approvals, applier, lease, cwd, journal, locks, identity } = await writing()
    const token = await approvals.request(scope, proposal)
    journal.applied = () => { throw Error('database unavailable') }
    expect(() => applier.apply(scope, proposal, token, lease)).toThrow('STOP_UNVERIFIED')
    expect(journal.abort).toHaveBeenCalledWith(expect.anything(), 'unknown')
    expect(locks.state(identity)).toBe('blocked')
    expect(readFileSync(join(cwd, 'src/new.ts'), 'utf8')).toBe(proposal.content)
  })
})

it('hands an approved Codex candidate to a separate ACP review as frozen evidence after a disk edit', async () => {
  const { cwd, workspace, scope, snapshots, lease, locks, journal } = await writing()
  let published: ReturnType<RestrictedWriteApplier['apply']> | undefined
  const confirm = vi.fn(async () => true)
  const codex = fixture('codex', 'candidate', '1.6.1', {}, {
    seal: run => approvals.revoke(run),
    publish: async () => {
      const content = codex.events.filter(e => e.kind === 'delta').map(e => e.text).join('')
      const proposal: CreateProposal = { operation: 'create', relativePath: scope.createPath!, content }
      const token = await approvals.request(scope, proposal)
      published = applier.apply(scope, proposal, token, lease)
    },
    reconcile: () => published ? 'applied' : 'unknown',
  })
  const policy = new WritePolicyGate(snapshots, () => codex.supervisor.allowsEffects)
  const approvals = new ApprovalGate(policy, { confirm })
  const applier = new RestrictedWriteApplier(approvals, locks, journal)
  codex.pack.memory = 'writer only'
  codex.pack.policy = { ...codex.pack.policy, mode: 'write', createPath: scope.createPath }
  codex.pack.code = snapshots.evidence(workspace, scope.baseline, [])
  codex.config.project = { workspaceId: workspace.id, bindingRev: workspace.bindingRev,
    codeVersionId: scope.baseline.id, createPath: scope.createPath }
  await codex.driver.open(codex.session)
  await codex.driver.send(codex.pack)
  await codex.waitForState('succeeded')
  expect(codex.supervisor.state).toBe('succeeded')
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(journal.applied).toHaveBeenCalledTimes(1)
  if (!published) throw Error('missing output')
  writeFileSync(join(cwd, 'src/new.ts'), 'external edit')
  const review = fixture('antigravity', 'review', '1.6.1', {}, {}, { ...key, runId: randomUUID() })
  review.session.chatId = review.pack.chatId = codex.session.chatId
  review.pack.code = published.output
  review.config.project = { workspaceId: workspace.id, bindingRev: workspace.bindingRev,
    codeVersionId: published.output.id, createPath: null }
  review.pack.quote = { sourceMessageId: randomUUID(), sourceMsgSeq: 1,
    sourceRev: 1, authorContactId: codex.session.contactId, authorName: '老张',
    parts: [{ kind: 'text', text: '已创建，@小林 请复核。' }], capturedAt: Date.now(),
    codeVersionId: published.output.id }
  await review.driver.open(review.session)
  await review.driver.send(review.pack)
  await review.waitForState('succeeded')
  expect(review.supervisor.state).toBe('succeeded')
  expect(review.events.filter(e => e.kind === 'delta').map(e => e.text)).toEqual(['第 1 行 n=3 会通过，应改用 <。'])
  const wire = JSON.stringify(review.frames())
  for (const secret of [cwd, 'writer only', 'codex-native', 'external edit', codex.session.contactId])
    expect(wire).not.toContain(secret)
  expect(review.frames().filter(frame => frame.method === 'session/prompt')).toHaveLength(1)
  expect(readFileSync(join(cwd, 'src/new.ts'), 'utf8')).toBe('external edit')
})

it('burns approval if revoked synchronously during durable prepare', async () => {
  const { scope, proposal, approvals, applier, lease, journal, cwd } = await writing()
  const token = await approvals.request(scope, proposal)
  journal.prepare = () => approvals.revoke(scope)
  expect(() => applier.apply(scope, proposal, token, lease)).toThrow('UNAUTHORIZED')
  expect(journal.abort).toHaveBeenCalledWith(expect.anything(), 'aborted')
  expect(existsSync(join(cwd, 'src/new.ts'))).toBe(false)
})

it('rejects replacement of an empty approved parent by another ordinary directory', async () => {
  const { scope, proposal, approvals, applier, lease, cwd, dir } = await writing()
  const token = await approvals.request(scope, proposal)
  renameSync(join(cwd, 'src'), join(dir, 'original'))
  mkdirSync(join(cwd, 'src'))
  expect(() => applier.apply(scope, proposal, token, lease)).toThrow('BASE_CHANGED')
})

it('does not reuse the same immutable version id for a different file selection', () => {
  const { cwd, snapshots, workspace } = folder()
  writeFileSync(join(cwd, 'file.txt'), 'v1')
  const base = snapshots.capture(workspace)
  snapshots.evidence(workspace, base, [])
  expect(() => snapshots.evidence(workspace, base, ['file.txt'])).toThrow('BASE_CHANGED')
})

it('P0-4 excludes sensitive names from snapshots and refuses explicit file reads through every segment', () => {
  const { cwd, snapshots, workspace } = folder()
  const names = ['.env', 'x.env', 'dev.env.local', 'api-service-account.prod.json', 'testCredential.ts',
    'AppSecrets.ts', 'tls.pem', 'id.key', 'x.p12', 'x.pfx', 'x.jks', 'id_rsa2', 'id_ed25519backup',
    '.npmrc', '.netrc', 'SECRETS/source.ts']
  mkdirSync(join(cwd, 'SECRETS'))
  for (const name of names) writeFileSync(join(cwd, name), 'protected')
  const base = snapshots.capture(workspace)
  for (const name of names) {
    expect(base.files.find(file => file.path === name)?.sha256).toBeNull()
    expect(() => snapshots.evidence(workspace, base, [name])).toThrow('UNSAFE_PATH')
  }
  expect(() => snapshots.evidence(workspace, base, ['.git/config'])).toThrow('UNSAFE_PATH')
})
