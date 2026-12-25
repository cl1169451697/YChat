import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { EndpointHealthProbe, StructuredDriverRegistry } from '@main/drivers'
import { DispatchQueue } from '@main/runner/dispatch'
import { WorkspaceAccess } from '@main/ipc/workspaces'
import { WorkspaceIdentity } from '@main/workspace'
import { diffSummary } from '@main/security'
import { randomUUID } from 'node:crypto'
import { fixture, mention, ok, text } from '../data-router/fixture'
import { scratch } from '../drivers-safety/fixtures'

it('drives queued Claude proposals through real SQLite and blocks rollback after a later round, even after undo', async () => {
  const cwd = scratch(), dir = scratch()
  const cli = join(cwd, 'claude')
  writeFileSync(cli, '#!' + process.execPath + '\n' + readFileSync(new URL('./agent.cjs', import.meta.url)), { mode: 0o700 })
  writeFileSync(join(dir, 'b.ts'), 'original')
  const f = fixture({}, { confirmWrite: async () => true })
  Object.assign(f.grant, { canonicalPath: dir, physicalKey: WorkspaceIdentity.resolve(dir).physicalKey })
  const { s, data } = f
  const id = s.one<{ id: string }>("SELECT id FROM endpoints WHERE provider='claude-code'").id
  const endpoint = await data.endpoints.configure(id, 1, cli, false, null)
  const health = new EndpointHealthProbe(() => ({ auth: 'verified', protocol: 'ok', capabilities:
    ['stream', 'read', 'cancel', 'write'] }), async (_, args) => args[0] === '--version' ? '2.1.90' :
    '--input-format --output-format stream-json')
  await data.endpoints.record(await health.probe(endpoint))
  const member = await f.contact('Claude', { endpointId: id })
  const chat = await f.project(member.id)
  const registry = new StructuredDriverRegistry()
  const step = vi.fn()
  const queue = new DispatchQueue(data, new WorkspaceAccess(data), {
    health, resolve: () => cli, create: options => registry.create(options),
    isolate: () => ({ permit: { isolated: true, billing: 'membership', grant: ['stream','cancel','read','write'],
      cwd, home: cwd }, dispose() {} }), async dispose() {},
  }, { step, timeouts: { interruptMs: 200, termMs: 150, killMs: 2000 } })
  const review = vi.fn(async () => true)
  const disclose = vi.fn(async () => true)
  const confirmRollback = vi.fn(async () => true)
  const { diff, run: lifecycle, workspace } = queue.window({ epoch: '1', visible: () => true, gesture: () => true, live: () => true,
    confirmRollback, confirmStop: async () => true })
  const run = async (mode: 'patch' | 'later') => {
    writeFileSync(join(cwd, 'mode'), mode)
    const accepted = await f.send(chat, [mention(member.id), text('change')], { write: { createPath: 'a.md' } })
    const key = accepted.targets[0]!
    const files = [{ path: 'b.ts', op: 'modify' }]
    if (mode === 'patch') files.push({ path: 'a.md', op: 'create' })
    s.run("UPDATE dispatches SET create_path=':patch:v3:' WHERE id=?", key.dispatchId)
    s.run(`INSERT INTO run_contexts(run_id,chat_id,generation,patch_scope) VALUES(?,?,?,?)`,
      key.runId, chat.id, key.generation, JSON.stringify(files))
    queue.enqueue(accepted, { epoch: '1', live: () => true, disclose, approval: () => ({
      confirm: async () => false, review }) })
    await vi.waitFor(() => expect(s.one('SELECT state,error FROM runs WHERE id=?', key.runId))
      .toEqual({ state: 'succeeded', error: null }), { timeout: 5000 })
    const summary = diffSummary(s, key.runId)!
    expect(summary.canRollback).toBe(true)
    expect(s.one('SELECT text FROM message_parts WHERE message_id=?', key.replyId))
      .toEqual({ text: '已应用 ' + files.length + ' 项文件改动。' })
    return { chatId: chat.id, runId: key.runId, generation: key.generation,
      diffId: summary.id, expectedBindingRev: summary.bindingRev, expectedRev: summary.rev }
  }
  try {
    const first = await run('patch')
    expect(readFileSync(join(dir, 'b.ts'), 'utf8')).toBe('updated')
    expect(existsSync(join(dir, 'a.md'))).toBe(true)
    expect(disclose).toHaveBeenCalledOnce()
    expect(review).toHaveBeenCalledOnce()
    expect(step).toHaveBeenCalled()
    const later = await run('later')
    expect(readFileSync(join(dir, 'b.ts'), 'utf8')).toBe('later')
    const check = await ok(diff.checkRollback(later))
    if (!check.canRollback) throw Error(JSON.stringify(check))
    await ok(diff.rollback({ ...later, checkId: check.checkId }))
    expect(readFileSync(join(dir, 'b.ts'), 'utf8')).toBe('updated')
    expect(await ok(diff.checkRollback(first))).toEqual({ canRollback: false, driftedFiles: [{ index: 1, reason: 'later' }] })
    expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe('new')
    expect(s.all("SELECT * FROM write_intents")).toHaveLength(0)
    // Actual queued hung process, no synthetic shutdown certificate.
    writeFileSync(join(cwd, 'mode'), 'hang')
    const accepted = await f.send(chat, [mention(member.id), text('wait')], { clientMsgId: randomUUID() })
    const { runId, generation } = accepted.targets[0]!
    queue.enqueue(accepted, { epoch: '1', live: () => true, approval: () => ({ confirm: async () => false }) })
    const state = () => s.one<{ state: string }>('SELECT state FROM runs WHERE id=?', runId).state
    await vi.waitFor(() => expect(state()).toBe('running'), { timeout: 3000 })
    await ok(f.api.run.cancel({ runId, generation }))
    await vi.waitFor(() => expect(state()).toBe('stop_unverified'), { timeout: 5000 })
    const target = { chatId: chat.id, workspaceId: chat.workspaceId!, expectedBindingRev: 1, runId, generation }
    const result = await ok(workspace.inspectBlock({ ...target, mode: 'recheck' }))
    if (!result.canConfirm) throw Error(result.reason)
    expect(await ok(lifecycle.verifyStop({ ...target, reviewId: result.reviewId })))
      .toEqual({ state: 'cancelled', lockState: 'idle' })
    expect(s.all('PRAGMA foreign_key_check')).toEqual([])
  } finally { await queue.dispose() }
}, 20000)
