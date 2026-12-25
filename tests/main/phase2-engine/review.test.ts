import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { marker } from '@main/runner/background'
import { ExitProofs } from '@main/runner/recovery'
import { StopReviewService } from '@main/runner/review'
import { ok } from '../data-router/fixture'
import { setup } from './project'

async function review() {
  const p = await setup(null)
  const { key, s, snapshots, f, locks, access, chat, workspace } = p
  const proofs = new ExitProofs(f.data, access, snapshots)
  const target = { runId: key.runId, generation: key.generation }
  const group = spawn(process.execPath, ['-e', ''], { detached: true, stdio: 'ignore', env: {} })
  await once(group, 'exit')
  const audit = { ...target, pid: group.pid, code: 0, signal: null, signals: [], timedOut: false, drained: true,
    spawnFailed: false, signalledDescendants: [], stopRequested: true, backgroundStopped: false,
    pendingJobs: 0, delivery: 'acknowledged' as const, requested: 'cancelled' as const, identities: [] }
  proofs.audit(audit)
  await ok(f.api.run.cancel(target))
  await f.data.ledger.unverified(target)
  locks.block(p.lease)
  const confirmStop = vi.fn(async () => true)
  const released = vi.fn()
  const service = new StopReviewService(s, snapshots, locks, {
    live: () => true, visible: () => true, epoch: '1', gesture: () => true, confirmStop,
  }, { active: () => undefined, released })
  const root = { chatId: chat.id, workspaceId: workspace.id, expectedBindingRev: workspace.bindingRev }
  const inspect = () => ok(service.workspace.inspectBlock({ ...root, mode: 'inspect' }))
  const recheck = () => ok(service.workspace.inspectBlock({ ...root, ...target, mode: 'recheck' }))
  const verify = (reviewId: string) => service.run.verifyStop({ ...root, ...target, reviewId })
  const survivor = async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore',
      env: { YXIN_RUN_MARKER: marker(target) } })
    await once(child, 'spawn')
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit')
        child.kill()
        await exit
      }
    }
    onTestFinished(stop)
    return stop
  }
  return { ...p, verify, recheck, inspect, audit, proofs, survivor, confirmStop, released }
}

it('rejects live escaped workers, burns the ticket, then rechecks twice and releases only the verified run', async () => {
  const p = await review()
  expect(await p.inspect()).toMatchObject({ canConfirm: false, reason: 'pending', blocked: true })
  const stop = await p.survivor()
  expect(await p.recheck()).toMatchObject({ reason: 'alive', processState: 'alive', canConfirm: false })
  expect(await p.verify(randomUUID())).toMatchObject({ error: { code: 'STOP_UNVERIFIED' } })
  await stop()
  const good = await p.recheck()
  if (!good.canConfirm) throw Error(good.reason)
  const late = await p.survivor()
  expect(await p.verify(good.reviewId)).toMatchObject({ error: { code: 'STOP_UNVERIFIED' } })
  expect(p.confirmStop).not.toHaveBeenCalled()
  expect(p.locks.state(p.root)).toBe('blocked')
  await late()
  expect(await p.verify(good.reviewId)).toMatchObject({ ok: false })
  const next = await p.recheck()
  if (!next.canConfirm) throw Error(next.reason)
  expect(await ok(p.verify(next.reviewId))).toEqual({ state: 'cancelled', lockState: 'idle' })
  expect(await p.inspect()).toMatchObject({ reason: 'clear', blocked: false })
  expect(p.released).toHaveBeenCalledTimes(1)
  expect(p.s.all<{ phase: string }>('SELECT phase FROM stop_reviews ORDER BY seq').slice(-4).map(r => r.phase))
    .toEqual(['started', 'checked', 'manual_attestation', 'released'])
  expect(() => p.s.run("UPDATE stop_reviews SET evidence='{}'")).toThrow()
  expect(p.s.get('SELECT * FROM exit_proofs')).toBeUndefined()
  expect(p.s.get("SELECT json_extract(evidence,'$.backgroundStopped') stopped FROM shutdown_audits"))
    .toEqual({ stopped: 0 })
  expect(p.locks.state(p.root)).toBe('idle')
  const accepted = await p.f.send(p.chat, [{ kind: 'mention', contactId: p.key.contactId }], { write: { createPath: 'next.md' } })
  expect(await p.f.data.ledger.claim(accepted.inputId)).toMatchObject([{ mode: 'write', fence: 2 }])
}, 15000)

it('refuses missing evidence, delivery uncertainty and workspace drift, including during native confirmation', async () => {
  const p = await review()
  p.proofs.audit({ ...p.audit, drained: false })
  expect(await p.recheck()).toMatchObject({ reason: 'evidence_missing' })
  p.proofs.audit({ ...p.audit, delivery: 'sending' })
  expect(await p.recheck()).toMatchObject({ reason: 'evidence_missing' })
  p.proofs.audit(p.audit)
  const ticket = await p.recheck()
  if (!ticket.canConfirm) throw Error(ticket.reason)
  p.confirmStop.mockImplementation(async () => { writeFileSync(join(p.dir, 'outside.md'), 'changed'); return true })
  expect(await p.verify(ticket.reviewId)).toMatchObject({ error: { code: 'STOP_UNVERIFIED' } })
  expect(await p.recheck()).toMatchObject({ reason: 'drift', canConfirm: false })
  expect(p.locks.state(p.root)).toBe('blocked')
}, 10000)
