import { z } from 'zod'
import { isId } from './avatar'
import {
  API_PRESETS, HISTORY_PAGE_MAX, HISTORY_RADIUS_MAX, type ApiDraft, type CreateApi, type SnapshotInput,
} from './phase3'

const object = z.strictObject
const id = z.string().refine(isId)
const positive = z.int().positive()
const limit = positive.max(HISTORY_PAGE_MAX).exactOptional()
const credential = /(?:\bsk-|AIza|Bearer\s|api[_-]?key[=:]|token[=:])/i
const field = (max: number) => z.string().min(1).max(max * 2).refine(value =>
  value.trim() === value && [...value].length <= max && !credential.test(value) &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
const config = {
  label: field(64),
  model: field(128).refine(value => !/\s/u.test(value)),
  apiBase: field(2048).refine(value => /^[\x21-\x7e]{1,2048}$/.test(value)),
}
const protocol = z.enum(['openai-compatible', 'anthropic', 'gemini'])
const local = object({
  ...config, access: z.literal('loopback-none'), apiPreset: z.enum(['custom', 'ollama']),
  apiProtocol: z.literal('openai-compatible'), secret: object({ op: z.literal('none') }),
})
const replace = object({ op: z.literal('replace'), key: z.string().regex(/^[\x21-\x7e]{12,4096}$/) })
const cloud = <T extends z.ZodType>(secret: T) => {
  const base = { ...config, access: z.literal('https-key'), secret }
  return z.union([
    object({ ...base, apiPreset: z.literal('custom'), apiProtocol: protocol }),
    object({ ...base, apiPreset: z.literal('anthropic'), apiProtocol: z.literal('anthropic') }),
    object({ ...base, apiPreset: z.enum(['openai', 'deepseek', 'google-gemini', 'openrouter']),
      apiProtocol: z.literal('openai-compatible') }),
  ])
}

export function metadataContainsKey({ apiBase, label, model }: ApiDraft, key: string) {
  return [apiBase, label, model].some(value => value.includes(key))
}

// Syntax only. The main process must recheck DNS, destination, credentials,
// revisions and ownership before performing any operation.
function validDraft(input: ApiDraft): boolean {
  const { apiBase, apiPreset, apiProtocol, model, secret } = input
  if (secret.op === 'replace' && metadataContainsKey(input, secret.key)) return false
  if (apiProtocol === 'gemini' && !/^[\w-][\w.-]*$/.test(model)) return false
  const local = input.access === 'loopback-none'
  if (!local && apiPreset !== 'custom' && apiBase !== API_PRESETS[apiPreset].apiBase) return false
  const loopbackHttp =
    /^http:\/\/(?:localhost|127\.0\.0\.1):[1-9]\d{0,4}(?:\/|$)/i.test(apiBase)
  const lanHttp =
    /^http:\/\/(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}):[1-9]\d{0,4}(?:\/|$)/.test(apiBase)
  const publicHttps =
    /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[1-9]\d{0,4})?(?:\/|$)/i.test(apiBase)
  if (local && !loopbackHttp) return false
  if (!local && !lanHttp && !publicHttps) return false
  try {
    const url = new URL(apiBase)
    return !/[?#\\%]/.test(apiBase) && !/\.(localhost|local|internal|home|lan)$/.test(url.hostname) &&
      /^([/][a-zA-Z0-9_~-][a-zA-Z0-9_.~-]*)*[/]?$/.test(url.pathname) &&
      url.href === (apiBase === url.origin ? apiBase + '/' : apiBase)
  } catch { return false }
}
const create: z.ZodType<CreateApi> = z.union([local, cloud(replace)]).refine(validDraft)
const draft: z.ZodType<ApiDraft> = z.union([create, cloud(object({ op: z.literal('keep') }))]).refine(validDraft)
const snapshot: z.ZodType<SnapshotInput> = z.union([
  object({ chatId: id, limit }),
  object({}).transform((): { chatId?: never; limit?: never } => ({})),
])
export const phase3Input = {
  snapshot,
  detectCli: object({}).transform((): Record<string, never> => ({})),
  complete: object({ mode: z.enum(['enter', 'enter_with_samples', 'skip']) }),
  applyApi: z.discriminatedUnion('op', [
    object({ op: z.literal('create'), expectedRev: z.literal(0), value: create }),
    object({ op: z.literal('update'), id, expectedRev: positive, value: draft }),
  ]),
  testApi: z.union([
    object({ endpointId: id, configRev: positive }),
    object({ draft: create }),
    object({ draft, existingEndpointId: id, configRev: positive }),
  ]),
  inspectDelete: object({ endpointId: id }),
  deleteApi: object({ endpointId: id, expectedRev: positive, reviewId: id, disposition: z.enum(['archive', 'delete']) }),
  listBefore: object({ chatId: id, beforeMsgSeq: positive, limit }),
  loadAround: object({ chatId: id, targetMsgSeq: positive, radius: positive.max(HISTORY_RADIUS_MAX).exactOptional() }),
}
