import { ErrorCode, HISTORY_PAGE_SIZE, HISTORY_RADIUS, type ApiV3, type ApiView, type EndpointHealth,
  type HistoryPage, type Onboarding, type SnapshotV3 } from '@shared/contracts'
import { request, validPayload } from '../ipc/requests'
import { cliViews, fresh, type DataWindow } from '../onboarding'
import { windowGuard } from '../onboarding/window'
import type { DocumentStore } from '../storage/documents'
import type { EndpointStore } from '../storage/endpoints'
import { authorized, check, parse, result } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { chatById } from './conversations'
import { around, before, quotedSource, type Selection } from './page'
import { archived, pageBody, SnapshotService } from './snapshot'

export interface HistoryPorts extends DataWindow {
  visible: (chatId: string) => boolean
  cliFresh: (health: EndpointHealth) => boolean
  state: () => Onboarding
  list: () => ApiView[]
  selectChat: (chatId: string) => void
  grantAvatar: (assetId: string) => void
}

export function createHistory(s: YxinStore, docs: DocumentStore, cli: EndpointStore,
  ports: HistoryPorts): Pick<ApiV3, 'snapshot' | 'messages'> {
  const guard = windowGuard(s, ports)
  const snapshots = new SnapshotService(s, docs, cli, ports.visible)
  let generation = 0
  let active: string | undefined
  let cursor: number | null = null
  const quotes = new Map<number, Map<string, string>>()
  function reset() {
    generation++
    active = undefined
    cursor = null
    quotes.clear()
  }
  ports.signal.addEventListener('abort', reset, { once: true })
  function grant(page: Pick<HistoryPage, 'messages' | 'archivedContacts'>) {
    for (const c of page.archivedContacts) if (c.avatarAssetId) ports.grantAvatar(c.avatarAssetId)
    for (const { id, quote } of page.messages) if (quote) {
      const refs = quotes.get(quote.sourceMsgSeq) ?? new Map<string, string>()
      refs.set(id, quote.sourceMessageId)
      quotes.set(quote.sourceMsgSeq, refs)
    }
  }
  const snapshot: ApiV3['snapshot'] = input => result(async () => {
    check(validPayload([input]))
    const { chatId, limit } = parse(request.snapshot, input)
    guard()
    if (chatId) reset()
    const token = generation
    const live = () => {
      guard()
      authorized(token === generation && (!chatId || ports.visible(chatId)))
    }
    let page: Selection
    const data = await snapshots.read(chatId, () => {
      page = before(s, chatId!, limit ?? HISTORY_PAGE_SIZE)
      return page.ids
    }, (base): SnapshotV3 => {
      live()
      const endpoints = [...cliViews(s), ...ports.list()]
      const current = new Set(endpoints.map(e => e.id))
      return { ...base, endpoints, onboarding: ports.state(),
        contacts: base.contacts.map(c => ({ ...c, endpointRemoved: !current.has(c.endpointId) })),
        health: base.health.map(h => ports.cliFresh(h) && fresh(s.now(), h.checkedAt) ? h :
          { ...h, auth: 'unknown', protocol: 'unknown', capabilities: [], checkedAt: null }),
        timeline: base.timeline && { ...base.timeline, ...page.bounds } }
    }, live)
    live()
    if (data.timeline) {
      active = data.timeline.chat.id
      cursor = data.timeline.oldestLoadedMsgSeq
      ports.selectChat(active)
    }
    grant({ messages: data.timeline?.messages ?? [], archivedContacts: data.archivedContacts })
    return data
  })

  function history(chatId: string, select: () => Selection, advance: boolean) {
    const token = generation
    const live = () => {
      guard()
      if (active === chatId && !ports.visible(chatId)) reset()
      authorized(active === chatId && generation === token)
    }
    live()
    return s.enqueue(() => {
      live()
      const page = s.tx((): HistoryPage => {
        const { ids, bounds } = select()
        const body = pageBody(s, chatId, ids)
        const throughEventSeq = chatById(s, chatId).nextEventSeq - 1
        return { chatId, ...body, ...bounds, throughEventSeq, archivedContacts: archived(s, [], body) }
      }, true)
      live()
      if (advance) cursor = page.oldestLoadedMsgSeq
      grant(page)
      return page
    })
  }
  return { snapshot, messages: {
    listBefore: input => result(() => {
      check(validPayload([input]))
      const { chatId, beforeMsgSeq, limit } = parse(request.listBefore, input)
      return history(chatId, () => {
        authorized(cursor === beforeMsgSeq)
        return before(s, chatId, limit ?? HISTORY_PAGE_SIZE, beforeMsgSeq)
      }, true)
    }),
    loadAround: input => result(() => {
      check(validPayload([input]))
      const { chatId, targetMsgSeq, radius } = parse(request.loadAround, input)
      return history(chatId, () => {
        const refs = quotes.get(targetMsgSeq)
        const source = refs && [...refs].find(([id, source]) => quotedSource(s, chatId, id, source, targetMsgSeq))
        check(source, ErrorCode.QUOTE_UNAVAILABLE)
        return around(s, chatId, targetMsgSeq, radius ?? HISTORY_RADIUS, source[1])
      }, false)
    }),
  } }
}
