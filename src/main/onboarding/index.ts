import { randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ErrorCode, type ApiV3, type CliView, type Completed, type EndpointHealth, type Onboarding,
  type Result, type Scan } from '@shared/contracts'
import { request, validPayload } from '../ipc/requests'
import type { DocumentStore } from '../storage/documents'
import { check, fail, parse, result } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { bounded, windowGuard, type DataWindow } from './window'

export type { DataWindow }
export type DetectCli = (signal: AbortSignal) => Promise<Result<Scan>>

const labels = { codex: 'Codex', antigravity: 'Antigravity', 'claude-code': 'Claude Code' }
export function cliViews(s: YxinStore): CliView[] {
  return s.all<Pick<CliView, 'id' | 'provider' | 'model' | 'configRev' | 'rev'> & { verified: number }>(`
    SELECT id,provider,model,config_rev,rev,EXISTS(SELECT 1 FROM endpoint_health
      WHERE endpoint_id=e.id AND auth='verified' AND protocol='ok') verified FROM endpoints e
    WHERE provider IN ('codex','antigravity','claude-code')
    ORDER BY CASE provider WHEN 'codex' THEN 1 WHEN 'antigravity' THEN 2 ELSE 3 END,model<>'default',id`)
    .map(({ verified, ...e }) => ({ ...e, label: labels[e.provider], billingKind: 'local_subscription',
      optional: true, previouslyVerified: !!verified }))
}

export function fresh(now: number, at: number | null) {
  return at !== null && at <= now && now - at < 300_000
}

export function cliReady(now: number, h: EndpointHealth) {
  return fresh(now, h.checkedAt) && h.cli === 'present' && h.auth === 'verified' &&
    h.protocol === 'ok' && h.capabilities.includes('read') && !h.probeIssue
}

// Called inside the caller's transaction, including first API creation.
export function finishOnboarding(s: YxinStore) {
  const changed = s.run(`UPDATE app_state SET onboarding_completed_at=?,onboarding_version=1
    WHERE singleton=1 AND onboarding_completed_at IS NULL`, s.now())
  if (changed) s.effects.directory = true
  return changed
}

function required(s: YxinStore) {
  if (!s.get('SELECT 1 FROM app_state WHERE singleton=1 AND onboarding_completed_at IS NULL')) return false
  if (!s.get('SELECT 1 WHERE EXISTS(SELECT 1 FROM contacts) OR EXISTS(SELECT 1 FROM conversations)')) return true
  check(finishOnboarding(s) === 1, ErrorCode.REV_CONFLICT)
  return false
}

const samples = [
  ['开发', '按需求给出可执行的实现，并说明验证步骤。'],
  ['审查', '检查实现的边界条件与风险，给出具体修改建议。'],
] as const

type Staged = ReturnType<DocumentStore['stage']>
function addSamples(s: YxinStore, docs: DocumentStore, endpoint: () => string): Completed {
  const ids: [string, string] = [randomUUID(), randomUUID()]
  const files: Staged[] = []
  const selected = endpoint()
  let committed = false
  try {
    const pair = samples.map(([name, instructions], i) => {
      const id = ids[i]!
      const profile = docs.stage(id, 'profile', JSON.stringify({ instructions }))
      files.push(profile)
      const memory = docs.stage(id, 'memory', '')
      files.push(memory)
      return { id, name, profile, memory }
    })
    committed = s.tx(() => {
      if (!required(s)) return false
      check(endpoint() === selected, ErrorCode.ENDPOINT_UNAVAILABLE)
      const avatars = s.all<{ id: string }>("SELECT id FROM avatar_assets WHERE kind='preset' ORDER BY id LIMIT 2")
      check(avatars.length === 2, ErrorCode.INTERNAL)
      pair.forEach(({ id, name, profile, memory }, i) => {
        s.run(`INSERT INTO contacts(id,endpoint_id,display_name,avatar_asset_id,sort_key)
          VALUES(?,?,?,?,?)`, id, selected, name, avatars[i]!.id, (i + 1) * 1024)
        docs.commit(profile)
        docs.commit(memory)
        s.run(`INSERT INTO personas(contact_id,profile_doc,profile_version,memory_doc,memory_version)
          VALUES(?,?,1,?,1)`, id, profile.docId, memory.docId)
      })
      check(finishOnboarding(s) === 1, ErrorCode.REV_CONFLICT)
      return true
    })
    if (!committed) return { completed: true }
    try { docs.refresh(...files) } catch { /* committed mirror_status drives repairPending */ }
    return { completed: true, createdContactIds: ids }
  } finally {
    if (!committed) for (const file of files) {
      try {
        if (s.get('SELECT 1 FROM document_versions WHERE doc_id=?', file.docId)) continue
        const path = join(s.root, file.relativePath)
        if (docs.inspect(path)?.hash === file.sha256) unlinkSync(path)
      } catch { /* leave unverified staging isolated */ }
    }
  }
}

const started = new WeakSet<YxinStore>()
export function createOnboarding(s: YxinStore, docs: DocumentStore, win: DataWindow, detect: DetectCli,
  verified?: (id: string) => EndpointHealth | undefined) {
  const guard = windowGuard(s, win)
  let scan: Scan = { status: 'idle', items: [] }
  let pending: Promise<Result<Scan>> | undefined
  const state = (): Onboarding => {
    guard()
    const needed = required(s)
    const row = s.one<{ completedAt: number | null; version: number }>(
      'SELECT onboarding_completed_at completed_at,onboarding_version version FROM app_state WHERE singleton=1')
    const endpoints = cliViews(s)
    const items = scan.items.filter(h => endpoints.some(e => e.id === h.endpointId && e.configRev === h.configRev))
    for (const endpoint of endpoints) {
      const checked = verified?.(endpoint.id)
      if (!checked || checked.configRev !== endpoint.configRev) continue
      const i = items.findIndex(item => item.endpointId === endpoint.id)
      if (i >= 0) items[i] = checked
      else if (endpoint.model === 'default') items.push(checked)
    }
    return { ...row, required: needed, scan: { status: scan.status, items: structuredClone(items) } }
  }
  const read = () => result(() => s.write(state))
  const publish = (value: Scan) => {
    scan = value
    s.effects.directory = true
    return structuredClone(scan)
  }
  function start() {
    return pending ??= result(async () => {
      const before = await s.write(() => {
        guard()
        publish({ status: 'running', items: [] })
        return cliViews(s)
      })
      const valid = () => {
        const current = cliViews(s)
        return before.length === current.length && before.every(e =>
          current.some(c => c.id === e.id && c.configRev === e.configRev))
      }
      const cancel = new AbortController()
      const changed = () => { if (!valid()) cancel.abort() }
      s.listeners.add(changed)
      try {
        guard()
        const response = await bounded(AbortSignal.any([win.signal, cancel.signal]), 30_000, detect)
        return await s.write(() => {
          guard()
          check(valid(), ErrorCode.REV_CONFLICT)
          if (!response.ok) fail(response.error.code, '本机工具检测失败。')
          const { status, items } = response.data
          check(status === 'done' && items.length <= 3 && new Set(items.map(h => h.endpointId)).size === items.length)
          const projected = items.map(h => {
            check(before.some(e => e.id === h.endpointId && e.configRev === h.configRev))
            const { endpointId, configRev, checkedAt, version, cli, auth, protocol, capabilities, probeIssue } = h
            return { endpointId, configRev, checkedAt, version, cli, auth, protocol, capabilities: [...capabilities],
              ...(probeIssue ? { probeIssue } : {}) }
          })
          return publish({ status, items: projected })
        })
      } catch (error) {
        await s.write(() => publish({ status: 'idle', items: [] }))
        throw error
      } finally { s.listeners.delete(changed) }
    }).finally(() => { pending = undefined })
  }

  const onboarding: ApiV3['onboarding'] = {
    read,
    detectCli: input => result(async () => {
      check(validPayload([input]))
      parse(request.detectCli, input)
      guard(true)
      const res = await start()
      if (!res.ok) fail(res.error.code, '本机工具检测失败。')
      return res.data
    }),
    complete: input => result(() => {
      check(validPayload([input]))
      const { mode } = parse(request.complete, input)
      guard(true)
      return s.enqueue((): Completed => {
        guard()
        const samplesNeeded = s.tx(() => {
          if (!required(s)) return false
          if (mode === 'enter_with_samples') return true
          check(finishOnboarding(s) === 1, ErrorCode.REV_CONFLICT)
          return false
        })
        if (!samplesNeeded) return { completed: true }
        return addSamples(s, docs, () => {
          guard()
          const { items } = state().scan
          const ready = cliViews(s).find(e => items.some(h =>
            h.endpointId === e.id && h.configRev === e.configRev && cliReady(s.now(), h)))
          check(ready, ErrorCode.ENDPOINT_UNAVAILABLE)
          return ready.id
        })
      })
    }),
  }
  // Only the trusted main process calls this once the document is ready.
  async function onReady(): Promise<Result<Scan>> {
    const res = await read()
    if (!res.ok) return res
    if (!res.data.required || started.has(s)) return { ok: true, data: res.data.scan }
    started.add(s)
    return start()
  }
  return { onboarding, state, onReady, recheck: start }
}
