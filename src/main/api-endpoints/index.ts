import { randomUUID } from 'node:crypto'
import { metadataContainsKey } from '@shared/contracts/phase3-input'
import { ErrorCode, SKIP_METADATA_MESSAGE, type ApiTest, type ApiChange, type ApiConfig, type ApiHealth, type ApiIssue,
  type DeleteReview, type Phase3Additions, type Result, type TestResult } from '@shared/contracts'
import type { CredentialVault } from '../credentials'
import { request, validPayload } from '../ipc/requests'
import { cliReady, cliViews, finishOnboarding, fresh, type DataWindow } from '../onboarding'
import { bounded, windowGuard } from '../onboarding/window'
import type { EndpointStore } from '../storage/endpoints'
import { authorized, check, DataError, fail, parse, result, revision } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { deletion } from './deletion'
import { config, current, records, save, validateDraft, view, type Stored, type ValidateBase } from './records'

export type { ValidateBase }
export type ResolveKey = () => Promise<string>
export type Target = ApiConfig & { resolveKey?: ResolveKey }
export type ProbeMetadata = (target: Target, signal: AbortSignal) => Promise<Result<TestResult>>
export type StreamChat = (target: Target, input: readonly {
  role: 'system' | 'user' | 'assistant'; text: string
}[], signal: AbortSignal, onText: (text: string) => Promise<void>) => Promise<Result<void>>

export interface ApiPorts extends DataWindow {
  validateBase: ValidateBase
  probeMetadata: ProbeMetadata
  confirmDelete: (review: DeleteReview) => Promise<boolean>
  cliFresh: (health: ReturnType<EndpointStore['cached']>) => boolean
}

const issues = new Set<ApiIssue>(['AUTH_REQUIRED', 'NETWORK_ERROR', 'RATE_LIMITED', 'INVALID_URL',
  'KEYCHAIN_UNAVAILABLE', 'PROBE_TIMEOUT', 'PROTOCOL_ERROR', 'MODEL_NOT_FOUND', 'QUOTA_EXHAUSTED'])
function issue(code: ErrorCode) {
  return issues.has(code as ApiIssue) ? code as ErrorCode & ApiIssue : ErrorCode.PROTOCOL_ERROR
}

// Only a fresh check of this saved revision can open the ordinary
// confirmation flow. Unsupported metadata proves neither auth nor readiness.
function canConfirm(state: ApiHealth['state']) {
  return state === 'metadata-ok' || state === 'ready' || state === 'unsupported'
}

const active = new WeakMap<YxinStore, Set<string>>()
export function createApiEndpoints(s: YxinStore, cli: EndpointStore, vault: CredentialVault, ports: ApiPorts) {
  const guard = windowGuard(s, ports)
  const health = new Map<string, ApiHealth>()
  const busy = active.get(s) ?? new Set<string>()
  active.set(s, busy)
  let probing = false
  const get = (id: string) => current(s, ports.validateBase, id)
  const idle = (id: string) => {
    check(!busy.has(id) && !s.get(`SELECT 1 FROM sessions t JOIN runs r ON t.id=r.session_id
      WHERE t.endpoint_id=? AND r.state NOT IN ('succeeded','failed','cancelled')`, id), ErrorCode.ENDPOINT_IN_USE)
  }
  const project = (row: Stored) => {
    const prior = health.get(row.id)
    return view(row, prior && prior.configRev === row.configRev && fresh(s.now(), prior.checkedAt) ? prior :
      { endpointId: row.id, configRev: row.configRev, checkedAt: null, state: 'untested', issue: null })
  }
  const list = () => {
    guard()
    return records(s, ports.validateBase).map(project)
  }
  const alternative = (id: string) => list().some(e => e.id !== id &&
    (e.health.state === 'metadata-ok' || e.health.state === 'ready')) || cliViews(s).some(e => {
    const h = cli.cached(e)
    return ports.cliFresh(h) && cliReady(s.now(), h)
  })

  const apply: Phase3Additions['endpoint']['apply'] = input => result(async () => {
    check(validPayload([input]))
    const op = parse(request.applyApi, input)
    guard(true)
    const id = op.op === 'create' ? randomUUID() : op.id
    const recheck = () => {
      guard()
      if (op.op === 'create') return
      idle(id)
      const stored = get(id)
      revision(op.expectedRev, stored.rev)
      return stored
    }
    const old = recheck()
    const draft = op.value
    const value = validateDraft(draft, old, ports.validateBase)
    if (draft.secret.op === 'keep') {
      // Compare the raw fields before normalization, outside the store queue.
      // The transaction below rechecks the document and revision after OS access.
      check(old?.access === 'https-key')
      check(!metadataContainsKey(draft, await vault.read(old)))
    }
    const ref = draft.secret.op === 'replace' || !old || old.access !== value.access ? randomUUID() : old.credentialRef
    const binding = { ...value, id, credentialRef: ref }
    const staged = draft.secret.op === 'replace' ? await vault.stage(binding, draft.secret.key, recheck) : null
    let committed = false
    try {
      return await s.enqueue((): ApiChange => {
        staged?.verify()
        const change = s.tx(() => {
          const current = recheck()
          validateDraft(draft, current, ports.validateBase)
          save(s, id, draft, value, ref, current)
          if (op.op === 'create') finishOnboarding(s)
          return { op: op.op, endpoint: project(get(id)) }
        })
        committed = true
        if (old?.access === 'https-key' && ref !== old.credentialRef) vault.discard(old.credentialRef)
        return change
      })
    } finally { staged?.finish(committed) }
  })

  // The transport gets only a frozen destination and a single-use callback.
  // Neither the database reference nor an unrestricted reader crosses the port.
  async function withTarget<T>(value: ApiConfig, row: Stored | undefined, key: string | undefined,
    signal: AbortSignal, authorize: () => boolean, work: (target: Target) => Promise<T>) {
    let open = true, used = false
    const revoke = () => { open = false; key = undefined }
    signal.addEventListener('abort', revoke, { once: true })
    const verify = () => {
      guard()
      authorized(open && !signal.aborted && authorize())
      if (row) {
        const live = get(row.id)
        revision(row.configRev, live.configRev)
        authorized(row.credentialRef === live.credentialRef && live.apiBase === row.apiBase &&
          live.apiProtocol === row.apiProtocol && live.access === row.access)
      }
    }
    const resolveKey = async () => {
      verify()
      authorized(!used)
      used = true
      const secret = key ?? await vault.read(row!)
      verify()
      return secret
    }
    try {
      verify()
      const target = Object.freeze(value.access === 'https-key' ? { ...value, resolveKey } : { ...value })
      const response = await work(target)
      verify()
      return response
    } finally {
      signal.removeEventListener('abort', revoke)
      revoke()
    }
  }

  function record(row: Stored, state: ApiHealth['state'], failure: ApiIssue | null = null) {
    guard()
    revision(row.configRev, get(row.id).configRev)
    health.set(row.id, { endpointId: row.id, configRev: row.configRev, checkedAt: s.now(), state, issue: failure })
    s.tx(() => { s.effects.directory = true }, true)
  }

  const testApi: Phase3Additions['endpoint']['testApi'] = input => result(async () => {
    check(validPayload([input]))
    const op: ApiTest = parse(request.testApi, input)
    guard(true)
    const id = op.endpointId ?? op.existingEndpointId
    const row = id ? get(id) : undefined
    if (row) revision(op.configRev!, row.configRev)
    const value = op.draft ? validateDraft(op.draft, row, ports.validateBase) : config(row!)
    const key = op.draft?.secret.op === 'replace' ? op.draft.secret.key : undefined
    check(!probing && (!id || !busy.has(id)), ErrorCode.ENDPOINT_IN_USE)
    probing = true
    if (id) busy.add(id)
    const start = performance.now()
    try {
      const response = await bounded(ports.signal, 10_000, signal =>
        withTarget(value, row, key, signal, () => true, target => ports.probeMetadata(target, signal)))
      if (!response.ok) fail(issue(response.error.code), '服务检测失败。')
      const checkedAt = s.now()
      const { status } = response.data
      check(status === 'metadata_ok' || status === 'skipped_unsupported', ErrorCode.PROTOCOL_ERROR)
      if (row && op.endpointId) record(row, status === 'metadata_ok' ? 'metadata-ok' : 'unsupported')
      return status === 'metadata_ok'
        ? { status, checkedAt, latencyMs: Math.max(0, Math.round(performance.now() - start)) } as const
        : { status, checkedAt, message: SKIP_METADATA_MESSAGE } as const
    } catch (e) {
      guard()
      if (row) revision(row.configRev, get(row.id).configRev)
      const code = e instanceof DataError ? issue(e.detail.code) : ErrorCode.NETWORK_ERROR
      if (row && op.endpointId) record(row, 'failed', code)
      fail(code, '服务检测失败。')
    } finally {
      probing = false
      if (id) busy.delete(id)
    }
  })

  function readyApi(id: string, configRev: number) {
    guard()
    const endpoint = list().find(e => e.id === id)
    check(endpoint && canConfirm(endpoint.health.state),
      ErrorCode.ENDPOINT_UNAVAILABLE, '请先检测服务或在名片中重新选择服务。')
    revision(configRev, endpoint.configRev)
    return endpoint
  }

  // Main process only. Stage 3 supplies a live, lease-bound authorization
  // check and calls B's streamChat inside the callback after native approval.
  function withChatTarget(id: string, configRev: number, cancel: AbortSignal, authorize: () => boolean,
    send: (target: Target, signal: AbortSignal) => Promise<Result<void>>): Promise<Result<void>> {
    return result(async () => {
      guard()
      const row = get(id)
      revision(configRev, row.configRev)
      const { state } = project(row).health
      check(canConfirm(state), ErrorCode.ENDPOINT_UNAVAILABLE)
      const response = await bounded(AbortSignal.any([ports.signal, cancel]), 180_000, signal =>
        withTarget(config(row), row, undefined, signal, authorize, target => send(target, signal)))
      authorized(!cancel.aborted && authorize())
      if (!response.ok) {
        if (response.error.code === ErrorCode.OUTPUT_TRUNCATED)
          fail(ErrorCode.OUTPUT_TRUNCATED, '回复达到长度上限。')
        const code = issue(response.error.code)
        record(row, 'failed', code)
        fail(code, '请求未完成。')
      }
      record(row, 'ready')
    })
  }

  const endpoint: Phase3Additions['endpoint'] = {
    apply, testApi, listApi: () => result(() => s.enqueue(list)),
    ...deletion(s, vault, guard, get, idle, alternative, review => ports.confirmDelete(review)),
  }
  return { endpoint, list, readyApi, withChatTarget }
}
