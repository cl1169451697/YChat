import { z } from 'zod'
import { API_PRESETS, ErrorCode, IPC, isId, SKIP_METADATA_MESSAGE, type Result } from '@shared/contracts'

const object = z.strictObject
const id = z.string().refine(isId)
const rev = z.int().positive()
const ms = z.int().nonnegative()
const health = object({
  endpointId: id, configRev: rev, checkedAt: ms.nullable(),
  state: z.enum(['untested', 'metadata-ok', 'ready', 'unsupported', 'failed']),
  issue: z.enum(['AUTH_REQUIRED', 'NETWORK_ERROR', 'RATE_LIMITED', 'INVALID_URL', 'KEYCHAIN_UNAVAILABLE',
    'PROBE_TIMEOUT', 'PROTOCOL_ERROR', 'MODEL_NOT_FOUND', 'QUOTA_EXHAUSTED']).nullable(),
})
const view = object({
  id, provider: z.literal('api'), rev, configRev: rev, health, archivedAt: z.null(),
  label: z.string().min(1).max(128), model: z.string().min(1).max(256),
  apiBase: z.string().max(2048), apiPreset: z.enum(Object.keys(API_PRESETS)),
  apiProtocol: z.enum(['openai-compatible', 'anthropic', 'gemini']),
  billingKind: z.enum(['api_payg', 'local_model']), access: z.enum(['https-key', 'loopback-none']),
  hasKey: z.boolean(), secretPreview: z.string().regex(/^…[\x21-\x7e]{4}$/).nullable(),
}).refine(v => v.id === v.health.endpointId && v.configRev === v.health.configRev &&
  (v.access === 'loopback-none' ? v.billingKind === 'local_model' && !v.hasKey && v.secretPreview === null :
    v.billingKind === 'api_payg' && v.hasKey && v.secretPreview !== null))

const outputs = new Map<string, z.ZodType>([
  [IPC.endpoint.apply, object({ op: z.enum(['create', 'update']), endpoint: view })],
  [IPC.endpoint.listApi, z.array(view)],
  [IPC.endpoint.testApi, z.union([
    object({ status: z.literal('metadata_ok'), latencyMs: ms, checkedAt: ms }),
    object({ status: z.literal('skipped_unsupported'), message: z.literal(SKIP_METADATA_MESSAGE), checkedAt: ms }),
  ])],
  [IPC.endpoint.inspectDelete, object({
    endpointId: id, rev, reviewId: id, expiresAt: ms, disposition: z.enum(['archive', 'delete']),
    affectedCount: z.int().nonnegative(), hasAlternativeReadyEndpoint: z.boolean(),
    affectedContacts: z.array(object({ id, displayName: z.string(), avatarAssetId: id.nullable() })).max(5),
  }).refine(r => r.affectedContacts.length === Math.min(5, r.affectedCount) &&
    (!r.affectedCount || r.disposition === 'archive'))],
  [IPC.endpoint.deleteApi, object({ op: z.enum(['archive', 'delete']), id, cleanup: z.enum(['done', 'pending']) })],
])

// A future service returning a stored record or an echoed input must fail closed.
// Never include validation errors, provider text or request fields in failures.
export function apiResult(channel: string, result: Result<unknown>, args: unknown[]): Result<unknown> {
  if (channel === IPC.snapshot && result.ok) {
    const snapshot = result.data as { endpoints: { provider: string }[] }
    for (const endpoint of snapshot.endpoints) if (endpoint.provider === 'api') view.parse(endpoint)
  }
  const output = outputs.get(channel)
  if (!output) return result
  if (!result.ok) {
    const { code, retryable, message } = result.error
    if (!Object.values(ErrorCode).includes(code) || code === ErrorCode.ROLLBACK_CONFLICT) throw Error()
    return { ok: false, error: {
      code, retryable: retryable === true,
      message: code === ErrorCode.INTERNAL && message === 'NOT_IMPLEMENTED' ? message : '服务操作未完成。',
    } }
  }
  const data = output.parse(result.data)
  const input = args[0] as { value?: { secret?: { key?: string } }; draft?: { secret?: { key?: string } } } | undefined
  const key = (input?.value ?? input?.draft)?.secret?.key
  if (key && JSON.stringify(data).includes(JSON.stringify(key).slice(1, -1))) throw Error()
  return { ok: true, data }
}
