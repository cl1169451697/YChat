import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { vi } from 'vitest'
import { fixture, mention, text } from '../data-router/fixture'
import { scratch } from '../drivers-safety/fixtures'
import { WorkspaceAccess } from '@main/ipc/workspaces'
import { WorkspaceIdentity, WorkspaceLockManager, WorkspaceSnapshotService } from '@main/workspace'
import { ApprovalGate, diffSummary, RestrictedWriteApplier, RollbackService, WritePolicyGate,
  type BatchScope } from '@main/security'
import type { PathRequest, Proposal } from '@shared/contracts'

export async function setup(files: PathRequest[] | null) {
  const dir = scratch()
  const f = fixture({}, { confirmWrite: async () => true })
  const root = WorkspaceIdentity.resolve(dir)
  Object.assign(f.grant, { canonicalPath: dir, physicalKey: root.physicalKey })
  await f.ready()
  const member = await f.contact()
  const chat = await f.project(member.id)
  const accepted = await f.send(chat, [mention(member.id), text('test')], files ? { write: { createPath: 'a.md' } } : {})
  const key = accepted.targets[0]!
  const { s } = f
  // Simulate Track A's v3 acceptance in the isolated v1 branch.
  if (files) {
    s.run("UPDATE dispatches SET create_path=':patch:v3:', mode='write' WHERE id=?", key.dispatchId)
  }
  const access = new WorkspaceAccess(f.data)
  const workspace = access.bound(chat.workspaceId!).workspace
  const [ticket] = await f.data.ledger.claim(accepted.inputId)
  const snapshots = new WorkspaceSnapshotService(access.grants)
  writeFileSync(join(dir, 'b.ts'), 'one\r\ntwo\r\n', { mode: 0o640 })
  writeFileSync(join(dir, 'c.md'), '末行')
  const baseline = snapshots.capture(workspace)
  if (!files) await f.data.diffs.bindBaseline(key, baseline.fingerprint)
  else s.run(`INSERT INTO run_contexts(run_id,chat_id,generation,patch_scope,baseline_hash) VALUES(?,?,?,?,?)`,
    key.runId, chat.id, key.generation, files && JSON.stringify(files), baseline.fingerprint)
  s.run("UPDATE outbox SET stage='sending' WHERE run_id=?", key.runId)
  await f.data.ledger.acknowledge(key, 'acknowledged')
  const locks = new WorkspaceLockManager({
    hold: () => ticket!.fence!, current: () => true, released: () => true,
    block: l => { s.run("UPDATE leases SET status='blocked',rev=rev+1 WHERE run_id=? AND status='held'", l.runId) },
  })
  const lease = await locks.acquire({ ...ticket!, root, owner: s.localUser })
  return { f, s, dir, key, root, chat, workspace, locks, access, snapshots, baseline, lease }
}

export async function patch(scopeType: 'mixed' | 'modify-only' = 'mixed') {
  const proposal: Proposal = { files: [{ path: 'a.md', op: 'create', text: 'new\n' },
    { path: 'b.ts', op: 'modify', text: 'one\r\nthree\r\n' }, { path: 'c.md', op: 'modify', text: '末行\n' }] }
  if (scopeType === 'modify-only') proposal.files = proposal.files.filter(file => file.op === 'modify')
  const files = proposal.files.map(({ path, op }) => ({ path, op }))
  const p = await setup(files)
  const { f, s, key, chat, workspace, locks, snapshots, baseline, lease, access } = p
  const scope: BatchScope = { runId: key.runId, generation: key.generation, workspace, baseline,
    providerCode: 'codex', createPath: ':patch:v3:', mode: 'write', patchId: randomUUID(),
    owner: s.localUser, windowEpoch: '1', chatId: chat.id, inputId: s.one<{ inputId: string }>(
      'SELECT input_id FROM dispatches WHERE id=?', key.dispatchId).inputId, contactId: key.contactId,
    ...s.one<{ endpointId: string; configRev: number }>(`SELECT endpoint_id,config_rev FROM sessions t JOIN runs r
      ON r.session_id=t.id WHERE r.id=?`, key.runId), files, fence: lease.fence }
  const review = vi.fn(async () => true)
  const approvals = new ApprovalGate(new WritePolicyGate(snapshots, () => true), { confirm: async () => false, review })
  const apply = () => new RestrictedWriteApplier(approvals, locks).applyBatch(s, scope, proposal, lease)
  const confirmRollback = vi.fn(async () => true)
  const rollback = new RollbackService(s, access.grants, locks, {
    live: () => true, epoch: '1', visible: () => true, gesture: () => true, confirmRollback })
  const publish = async () => {
    await apply()
    await f.data.ledger.settle(key, 'succeeded')
    locks.release(lease)
    const card = diffSummary(s, key.runId)!
    return { chatId: chat.id, runId: key.runId, generation: key.generation,
      diffId: card.id, expectedBindingRev: card.bindingRev, expectedRev: card.rev }
  }
  return { ...p, scope, proposal, review, approvals, apply, publish, confirmRollback, rollback, diff: rollback.diff }
}
