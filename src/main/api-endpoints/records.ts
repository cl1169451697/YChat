import { ErrorCode, isId, type ApiConfig, type ApiDraft, type ApiHealth, type ApiView } from '@shared/contracts'
import { request } from '../ipc/requests'
import { authorized, check } from '../storage/errors'
import type { YxinStore } from '../storage/store'

export type Stored = ApiConfig & Pick<ApiView, 'id' | 'configRev' | 'rev' | 'secretPreview'> & { credentialRef: string }
export type ValidateBase = (config: ApiConfig) => import('@shared/contracts').Result<void>

export function config({ apiPreset, apiProtocol, apiBase, label, model, access }: ApiConfig): ApiConfig {
  return { apiPreset, apiProtocol, apiBase: apiBase.replace(/\/$/, ''), label, model, access }
}

export function sameOriginAndPath(a: ApiConfig, b: ApiConfig) {
  return a.apiProtocol === b.apiProtocol && a.apiBase === b.apiBase && a.access === b.access
}

export function validateDraft(draft: ApiDraft, old: Stored | undefined, validate: ValidateBase) {
  const value = config(draft)
  if (draft.secret.op === 'keep') check(old && sameOriginAndPath(value, old))
  check(validate(value).ok, ErrorCode.INVALID_URL)
  return value
}

const query = `SELECT e.id,e.rev,e.config_rev,e.model,e.api_base,e.credential_ref,a.label,a.api_preset,
  CASE a.family WHEN 'openai' THEN 'openai-compatible' ELSE a.family END api_protocol,a.access,a.secret_preview
  FROM endpoints e JOIN api_endpoint_settings a ON e.id=a.endpoint_id
  WHERE e.provider='api' AND a.archived_at IS NULL`

export function records(s: YxinStore, validate: ValidateBase, id?: string) {
  const rows = id === undefined ? s.all<Stored>(query + ' ORDER BY a.label,e.id') :
    s.all<Stored>(query + ' AND e.id=?', id)
  return rows.filter(row => {
    if (!isId(row.id) || !isId(row.credentialRef) || config(row).apiBase !== row.apiBase) return false
    const secret = row.access === 'https-key' ? { op: 'keep' } : { op: 'none' }
    return request.applyApi.safeParse({ op: 'update', id: row.id, expectedRev: row.rev,
      value: { ...config(row), secret } }).success && validate(config(row)).ok
  })
}

export function current(s: YxinStore, validate: ValidateBase, id: string) {
  const row = records(s, validate, id)[0]
  authorized(row)
  return row
}

export function view(row: Stored, health: ApiHealth): ApiView {
  const { id, rev, configRev, secretPreview } = row
  const base = { ...config(row), id, rev, configRev, provider: 'api' as const, archivedAt: null, health: { ...health } }
  return row.access === 'loopback-none'
    ? { ...base, access: 'loopback-none', billingKind: 'local_model', hasKey: false, secretPreview: null }
    : { ...base, access: 'https-key', billingKind: 'api_payg', hasKey: true, secretPreview }
}

export function save(s: YxinStore, id: string, draft: ApiDraft, value: ApiConfig, ref: string, old?: Stored) {
  const preview = draft.secret.op === 'replace' ? '…' + draft.secret.key.slice(-4) :
    draft.secret.op === 'keep' ? old!.secretPreview : null
  const family = value.apiProtocol === 'openai-compatible' ? 'openai' : value.apiProtocol
  if (old) {
    const changed = !sameOriginAndPath(value, old) || old.apiPreset !== value.apiPreset ||
      old.model !== value.model || ref !== old.credentialRef
    check(s.run(`UPDATE endpoints SET model=?,api_base=?,credential_ref=?,rev=rev+1,config_rev=config_rev+?
      WHERE id=? AND rev=? AND provider='api'`, value.model, value.apiBase, ref, Number(changed), id, old.rev) === 1,
    ErrorCode.REV_CONFLICT)
    check(s.run(`UPDATE api_endpoint_settings SET label=?,api_preset=?,family=?,access=?,secret_preview=?
      WHERE endpoint_id=? AND archived_at IS NULL`, value.label, value.apiPreset, family, value.access, preview, id) === 1)
  } else {
    s.run(`INSERT INTO endpoints(id,provider,model,api_base,credential_ref) VALUES(?,'api',?,?,?)`,
      id, value.model, value.apiBase, ref)
    s.run(`INSERT INTO api_endpoint_settings(endpoint_id,label,api_preset,family,access,secret_preview)
      VALUES(?,?,?,?,?,?)`, id, value.label, value.apiPreset, family, value.access, preview)
  }
  s.effects.directory = true
}
