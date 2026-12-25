import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { WriteTicket } from '@main/conversations'
import { sha256 } from '@main/storage'
import type { DiffRef, PackV2, Proposal } from '@shared/contracts'
import { budget, fakeRunner, fixture, mention, ok, send } from '../data-router/fixture'

const old = 'old\r\nend\n', updated = 'old\nnew\nend\n'
const meta = (text: string) => ({ mode: 0o600, dev: '1', ino: '2', mtimeNs: '99', size: Buffer.byteLength(text) })
const frozen = (path: string, text: string) => ({ path, text, sha256: sha256(text) })
async function propose(created = 'hello\n') {
  const confirmPatch = vi.fn(async () => true)
  const f = fixture({}, { confirmPatch, phase2: true })
  await f.ready()
  const a = await f.contact()
  const chat = await f.project(a.id)
  const files: Proposal['files'] = [{ path: 'a.ts', op: 'create', text: created }, { path: 'b.ts', op: 'modify', text: updated }]
  const req = { ...send(chat, [mention(a.id)]), write: { files: files.map(({ path, op }) => ({ path, op })) } }
  const task = await ok(f.api.message.send(req))
  expect(await ok(f.api.message.send(req))).toEqual(task)
  expect(confirmPatch).toHaveBeenCalledOnce()
  const [ticket] = await f.data.ledger.claim(task.inputId) as [WriteTicket]
  const ledger = f.data.diffs
  await ledger.bindBaseline(ticket, sha256('physical root'))
  const base = { id: randomUUID(), bindingRev: 1, workspaceId: ticket.workspaceId, files: [frozen('b.ts', old)] }
  const received = vi.fn(async (_pack: PackV2) => {})
  await f.data.ledger.deliver(ticket, { runner: fakeRunner(), budget, evidence: base, sendV2: received,
    authorize: async () => true })
  expect(received.mock.calls[0]?.[0].policy).toMatchObject({ mode: 'write', response: 'proposal', writeEvidence: base })
  await f.data.ledger.acknowledge(ticket, 'offline')
  expect(await f.data.ledger.delta(ticket, 4, JSON.stringify({ files }))).toBe(false)
  const card = await ledger.propose(ticket, base, { files }, { 'b.ts': meta(old) })
  const ref: DiffRef = { chatId: chat.id, runId: ticket.runId, generation: ticket.generation, diffId: card.id,
    expectedBindingRev: 1, expectedRev: 1 }
  return { f, chat, ticket, card, ledger, ref, files }
}

it('projects only safe metadata, fetches hunks by index, checks ownership, rev, frozen contents and page limits', async () => {
  const long = 'x'.repeat(6000)
  const { f, chat, ref, card } = await propose(long + '\n' + 'hello\n'.repeat(160))
  expect(card).toMatchObject({ fileCount: 2, added: 163, deleted: 1, state: 'proposed', canRollback: false })
  const snap = await f.snapshot(chat)
  expect(snap.timeline?.dispatches[0]).toMatchObject({ patch: true, createPath: null })
  expect(snap.timeline?.messages.at(-1)?.diffSummary).toEqual(card)
  expect(JSON.stringify(snap)).not.toContain('hello')
  const detail = f.api.diff.getDetail
  const page = await ok(detail({ ...ref, index: 0, offset: 0 }))
  expect(page).toMatchObject({ truncated: true, next: 120, hunks: [{ oldStart: 0, newStart: 1 }] })
  expect(page.hunks[0]!.lines[0]).toMatchObject({ kind: 'omitted', text: '…' })
  expect(JSON.stringify(page)).not.toContain('xxxxx')
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(16384)
  const more = await ok(detail({ ...ref, index: 0, offset: page.next! }))
  expect(more.next).toBeNull()
  expect(more.hunks[0]!.lines[0]?.newLine).toBe(121)
  const second = await ok(detail({ ...ref, index: 1, offset: 0 }))
  expect(second.hunks[0]?.lines.map(l => l.kind)).toEqual(['remove', 'add', 'add', 'context'])
  for (const extra of [{ index: 2 }, { expectedRev: 3 }, { expectedBindingRev: 2 }, { chatId: randomUUID() },
    { generation: 3 }, { path: 'a.ts' }]) {
    expect((await detail({ ...ref, index: 0, offset: 0, ...extra })).ok).toBe(false)
  }
  f.s.run("UPDATE diff_details SET spans='[]' WHERE pos=0")
  expect((await detail({ ...ref, index: 0, offset: 0 })).ok).toBe(false)
  expect(await ok(detail({ ...ref, index: 1, offset: 0 }))).toEqual(second)
})

it('blocks the entire file when even one line contains credentials and forbids preparing it', async () => {
  const { f, chat, ref, ledger } = await propose('ok\napi_key="do-not-show"\n')
  const summary = (await f.snapshot(chat)).timeline!.messages.at(-1)?.diffSummary!
  expect(summary.files[0]).toEqual({ index: 0, restricted: true })
  expect(JSON.stringify(summary)).not.toMatch(/a\.ts|do-not-show/)
  expect(await f.api.diff.getDetail({ ...ref, index: 0, offset: 0 })).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(() => f.s.tx(() => ledger.transitionInTransaction(ref, 'prepared'))).toThrow()
  expect(ledger.history(ref).audit).toHaveLength(1)
})

it('keeps private preimages, postimages, independent maintenance fences and append-only rollback audit across restart', async () => {
  const { f, chat, ref, ledger, ticket, files } = await propose()
  const s = f.s
  expect(ledger.snapshots(ref, 0).before).toBeNull()
  expect(ledger.snapshots(ref, 1)).toMatchObject({ before: old, candidate: updated })
  for (const stage of ['prepared', 'applying'] as const)
    ref.expectedRev = await s.write(() => ledger.transitionInTransaction(ref, stage)).then(card => card.rev)
  await expect(f.data.ledger.settle(ticket, 'succeeded')).rejects.toMatchObject({ detail: { code: 'PUBLICATION_UNCERTAIN' } })
  const output = { id: randomUUID(), workspaceId: ticket.workspaceId, bindingRev: 1, files: files.map(f => frozen(f.path, f.text)) }
  for (const [i, file] of files.entries()) {
    s.tx(() => ledger.stepInTransaction(ref, i))
    expect(() => s.tx(() => ledger.stepInTransaction(ref, i, { sha256: sha256('wrong'), meta: meta(file.text) }))).toThrow()
    s.tx(() => ledger.stepInTransaction(ref, i, { sha256: sha256(file.text), meta: meta(file.text) }))
  }
  ref.expectedRev = s.tx(() => ledger.appliedInTransaction(ref, output)).rev
  await f.data.ledger.settle(ticket, 'succeeded')
  const applied = await f.snapshot(chat)
  expect(applied.timeline?.messages.at(-1)?.diffSummary).toMatchObject({ state: 'applied', canRollback: true })
  const begin = (applying: boolean) => s.tx(() => {
    const { fence } = s.one<{ fence: number }>(
      'UPDATE workspaces SET next_fence=next_fence+1 WHERE id=? RETURNING next_fence-1 fence', ticket.workspaceId)
    return ledger.beginRollbackInTransaction(ref, fence, applying)
  })
  const check = begin(false)
  s.tx(() => ledger.rollbackInTransaction(check.id, 1, 'prechecked'))
  expect(ledger.history(ref).header.rev).toBe(ref.expectedRev)
  const undo = begin(true)
  expect(undo.fence).toBeGreaterThan(check.fence)
  ref.expectedRev++
  s.tx(() => ledger.rollbackInTransaction(undo.id, 1, 'prepared'))
  s.tx(() => ledger.rollbackInTransaction(undo.id, 2, 'applying'))
  expect(() => s.tx(() => ledger.rollbackInTransaction(undo.id, 3, 'rolled_back'))).toThrow()
  for (const i of [0, 1]) {
    s.tx(() => ledger.rollbackStepInTransaction(undo.id, i, 'before_step', output.files[i]!.sha256))
    s.tx(() => ledger.rollbackStepInTransaction(undo.id, i, 'after_step', sha256(i ? old : 'absent')))
  }
  s.tx(() => ledger.rollbackInTransaction(undo.id, 3, 'rolled_back'))
  ref.expectedRev++
  expect(() => s.tx(() => s.run("UPDATE change_log SET evidence='{}'"))).toThrow()
  const history = ledger.history(ref)
  expect(history.audit.at(-1)).toMatchObject({ phase: 'rolled_back', rollbackId: undo.id })
  expect(history.rollbacks.map(r => r.stage)).toEqual(['prechecked', 'rolled_back'])
  await f.restart()
  expect(f.data.diffs.history(ref)).toEqual(history)
  expect(f.data.diffs.snapshots(ref, 1).before).toBe(old)
  const timeline = (await f.snapshot(chat)).timeline!
  expect(timeline.messages.at(-1)?.diffSummary).toMatchObject({ state: 'rolled_back', canRollback: false })
  expect(timeline.runs).toEqual(applied.timeline!.runs)
  expect(f.s.all('PRAGMA foreign_key_check')).toEqual([])
})
