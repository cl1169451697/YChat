import {
  HISTORY_PAGE_SIZE, phase2Unavailable as unavailable, type ApiV2, type ApiV3,
  type ArchivedContactView, type ContactChange, type ContactViewV3, type Phase3Additions,
  type Remove, type Result, type SnapshotV2, type SnapshotV3,
} from '@shared/contracts'
import type { YxinStore } from '../storage/store'

export function phase3Stubs(): Phase3Additions {
  return {
    onboarding: { read: unavailable, detectCli: unavailable, complete: unavailable },
    endpoint: {
      listApi: unavailable, apply: unavailable, testApi: unavailable,
      inspectDelete: unavailable, deleteApi: unavailable,
    },
    messages: { listBefore: unavailable, loadAround: unavailable },
    app: { info: unavailable, onMenuAction: unavailable },
    window: {
      minimize: unavailable, toggleMaximize: unavailable, close: unavailable, onStateChanged: unavailable,
    },
  }
}

// Temporary projection for the existing CLI-only runtime. Track A supplies
// bounded SQL reads, service state and the full endpoint directory in Stage 3.
function project(s: YxinStore, data: SnapshotV2, limit = HISTORY_PAGE_SIZE): SnapshotV3 {
  const labels = { codex: 'Codex', antigravity: 'Antigravity', 'claude-code': 'Claude Code' }
  const endpoints = data.endpoints.flatMap(e => {
    if (e.provider === 'api' || e.provider === 'gemini-cli') return []
    const { rev, verified } = s.one<{ rev: number; verified: number }>(`SELECT rev,
      EXISTS(SELECT 1 FROM endpoint_health WHERE endpoint_id=? AND auth='verified' AND protocol='ok') verified
      FROM endpoints WHERE id=?`, e.id, e.id)
    return [{ id: e.id, provider: e.provider, model: e.model, configRev: e.configRev, rev,
      label: labels[e.provider], optional: true, previouslyVerified: !!verified, billingKind: 'local_subscription' } as const]
  })
  const state = s.one<{ completedAt: number | null; version: number; used: number }>(`
    SELECT onboarding_completed_at completed_at, onboarding_version version,
      EXISTS(SELECT 1 FROM contacts) OR EXISTS(SELECT 1 FROM conversations) used FROM app_state`)
  const timeline = data.timeline
  const messages = timeline?.messages.slice(-limit) ?? []
  const ids = new Set(messages.map(m => m.id))
  const dispatches = timeline?.dispatches.filter(d => ids.has(d.replyId)) ?? []
  const included = new Set(dispatches.map(d => d.id))
  return {
    ...data, endpoints,
    onboarding: { required: !state.used && state.completedAt === null, completedAt: state.completedAt,
      version: state.version, scan: { status: 'idle', items: [] } },
    contacts: data.contacts.map(c => ({ ...c, endpointRemoved: !endpoints.some(e => e.id === c.endpointId) })),
    timeline: timeline && {
      ...timeline, messages, dispatches, runs: timeline.runs.filter(r => included.has(r.dispatchId)),
      hasMoreBefore: timeline.messages.length > limit, hasMoreAfter: false,
      oldestLoadedMsgSeq: messages[0]?.msgSeq ?? null, newestLoadedMsgSeq: messages.at(-1)?.msgSeq ?? null,
    },
  }
}

export function extendServices(legacy: ApiV2, store: YxinStore): ApiV3 {
  const stubs = phase3Stubs()
  function apply(input: ContactChange): Promise<Result<ContactViewV3>>
  function apply(input: Remove): Promise<Result<ArchivedContactView>>
  async function apply(input: ContactChange | Remove): Promise<Result<ContactViewV3 | ArchivedContactView>> {
    if (input.op === 'delete') return legacy.contacts.apply(input)
    const res = await legacy.contacts.apply(input)
    return res.ok ? { ok: true, data: { ...res.data, endpointRemoved: false } } : res
  }
  return {
    ...legacy, ...stubs,
    contacts: { ...legacy.contacts, apply },
    endpoint: { ...legacy.endpoint, ...stubs.endpoint },
    async snapshot(input) {
      const res = await legacy.snapshot(input)
      return res.ok ? { ok: true, data: project(store, res.data, input.limit) } : res
    },
  }
}
