import type {
  EventV2,
  HistoryPage,
  MessageV2,
  SnapshotV3,
  TimelineV3,
} from '@shared/contracts'

export type TimelineData = TimelineV3
export type TimelineRunView = TimelineData['runs'][number]

export type ApplyEventOutcome =
  | { status: 'ignored'; timeline: TimelineData; lastAppliedEventSeq: number }
  | { status: 'applied'; timeline: TimelineData; lastAppliedEventSeq: number }
  | { status: 'resync'; reason: 'gap' | 'chat_changed' | 'missing_projection' | 'rev_jump' }

/**
 * Pure event projection conforming to contracts.md §5.1–§5.2 and Phase 2/3:
 * - Deduplicates by `(chatId, eventSeq)` (frames <= lastAppliedEventSeq are ignored)
 * - Detects gaps (`eventSeq > lastAppliedEventSeq + 1`) and requests resync
 * - `chat.changed(reason='execution')` merges `executionSummary` in place by `replyId` & monotonic `rev`
 * - Other `chat.changed` reasons invalidate projection and request resync
 * - `reply.delta` appends text at `pos`, enforces contiguous `rev = prevRev + 1`, flips pending -> streaming
 * - `run.finished` maps `succeeded -> complete`, keeps partial text on failed/cancelled
 */
export function applyRunEventToTimeline(
  timeline: TimelineData,
  lastAppliedEventSeq: number,
  event: EventV2,
): ApplyEventOutcome {
  if (event.chatId !== timeline.chat.id) {
    return { status: 'ignored', timeline, lastAppliedEventSeq }
  }
  if (event.eventSeq <= lastAppliedEventSeq) {
    return { status: 'ignored', timeline, lastAppliedEventSeq }
  }
  if (event.eventSeq > lastAppliedEventSeq + 1) {
    return { status: 'resync', reason: 'gap' }
  }

  if (event.kind === 'chat.changed') {
    const payload = event.payload
    if (payload.reason === 'execution') {
      const msgIdx = timeline.messages.findIndex((m) => m.id === payload.replyId)
      const existingMsg = msgIdx >= 0 ? timeline.messages[msgIdx] : undefined
      if (!existingMsg) {
        return { status: 'resync', reason: 'missing_projection' }
      }
      const prevRev = existingMsg.executionSummary?.rev ?? 0
      const nextSummary =
        payload.executionSummary.rev >= prevRev
          ? payload.executionSummary
          : existingMsg.executionSummary
      const nextMessages = [...timeline.messages]
      nextMessages[msgIdx] = {
        ...existingMsg,
        executionSummary: nextSummary,
      }
      return {
        status: 'applied',
        timeline: {
          ...timeline,
          messages: nextMessages,
          throughEventSeq: event.eventSeq,
        },
        lastAppliedEventSeq: event.eventSeq,
      }
    }
    return { status: 'resync', reason: 'chat_changed' }
  }

  const runIdx = timeline.runs.findIndex(
    (r) => r.id === event.runId && r.generation === event.generation,
  )
  if (runIdx === -1) {
    return { status: 'resync', reason: 'missing_projection' }
  }

  if (event.kind === 'run.state') {
    const existingRun = timeline.runs[runIdx]
    if (!existingRun) return { status: 'resync', reason: 'missing_projection' }
    const nextRun: TimelineRunView = {
      ...existingRun,
      state: event.payload.state,
      error: event.payload.error,
    }
    const nextRuns = [...timeline.runs]
    nextRuns[runIdx] = nextRun
    return {
      status: 'applied',
      timeline: { ...timeline, runs: nextRuns, throughEventSeq: event.eventSeq },
      lastAppliedEventSeq: event.eventSeq,
    }
  }

  if (event.kind === 'reply.delta') {
    const msgIdx = timeline.messages.findIndex((m) => m.id === event.payload.replyId)
    const existingMsg = msgIdx >= 0 ? timeline.messages[msgIdx] : undefined
    if (!existingMsg) {
      return { status: 'resync', reason: 'missing_projection' }
    }
    if (event.payload.rev !== existingMsg.rev + 1) {
      return { status: 'resync', reason: 'rev_jump' }
    }

    const nextParts = existingMsg.parts.map((p) => ({ ...p }))
    const target = nextParts[event.payload.pos]
    if (!target) {
      if (event.payload.pos !== nextParts.length) {
        return { status: 'resync', reason: 'rev_jump' }
      }
      nextParts.push({ kind: 'text', text: event.payload.append })
    } else if (target.kind === 'text') {
      nextParts[event.payload.pos] = { kind: 'text', text: target.text + event.payload.append }
    } else {
      return { status: 'resync', reason: 'rev_jump' }
    }

    const nextMsg: MessageV2 = {
      ...existingMsg,
      rev: event.payload.rev,
      state: existingMsg.state === 'pending' ? 'streaming' : existingMsg.state,
      parts: nextParts,
    }
    const nextMessages = [...timeline.messages]
    nextMessages[msgIdx] = nextMsg

    return {
      status: 'applied',
      timeline: { ...timeline, messages: nextMessages, throughEventSeq: event.eventSeq },
      lastAppliedEventSeq: event.eventSeq,
    }
  }

  // event.kind === 'run.finished'
  const existingRun = timeline.runs[runIdx]
  const msgIdx = timeline.messages.findIndex((m) => m.id === event.payload.replyId)
  const existingMsg = msgIdx >= 0 ? timeline.messages[msgIdx] : undefined
  if (!existingRun || !existingMsg) {
    return { status: 'resync', reason: 'missing_projection' }
  }
  if (event.payload.rev !== existingMsg.rev + 1) {
    return { status: 'resync', reason: 'rev_jump' }
  }

  const nextMsgState: MessageV2['state'] =
    event.payload.state === 'succeeded' ? 'complete' : event.payload.state

  const nextRun: TimelineRunView = {
    ...existingRun,
    state: event.payload.state,
    error: event.payload.error,
    outputVersionId: event.payload.outputVersionId,
  }
  const nextRuns = [...timeline.runs]
  nextRuns[runIdx] = nextRun

  const nextMsg: MessageV2 = {
    ...existingMsg,
    rev: event.payload.rev,
    state: nextMsgState,
  }
  const nextMessages = [...timeline.messages]
  nextMessages[msgIdx] = nextMsg

  return {
    status: 'applied',
    timeline: {
      ...timeline,
      runs: nextRuns,
      messages: nextMessages,
      throughEventSeq: event.eventSeq,
    },
    lastAppliedEventSeq: event.eventSeq,
  }
}

/**
 * Prepends an older history page (`messages.listBefore`) onto the active timeline.
 * - Deduplicates messages by id, keeping the higher `rev`
 * - Deduplicates dispatches by id and runs by `(id, generation)`
 * - Never advances `throughEventSeq` (architecture-and-contracts.md §7.1)
 */
export function prependHistoryPage(
  current: TimelineData,
  page: HistoryPage,
): TimelineData {
  if (page.chatId !== current.chat.id) return current

  const msgMap = new Map<string, MessageV2>()
  for (const m of page.messages) {
    msgMap.set(m.id, m)
  }
  for (const m of current.messages) {
    const existing = msgMap.get(m.id)
    if (!existing || m.rev >= existing.rev) {
      msgMap.set(m.id, m)
    }
  }
  const mergedMessages = [...msgMap.values()].sort(
    (a, b) => a.msgSeq - b.msgSeq || a.id.localeCompare(b.id),
  )

  const dispatchMap = new Map<string, TimelineData['dispatches'][number]>()
  for (const d of page.dispatches) dispatchMap.set(d.id, d)
  for (const d of current.dispatches) {
    const existing = dispatchMap.get(d.id)
    if (!existing || d.rev >= existing.rev) dispatchMap.set(d.id, d)
  }

  const runMap = new Map<string, TimelineRunView>()
  for (const r of page.runs) runMap.set(`${r.id}:${r.generation}`, r)
  for (const r of current.runs) runMap.set(`${r.id}:${r.generation}`, r)

  const oldest = mergedMessages[0]?.msgSeq ?? null
  const newest = mergedMessages[mergedMessages.length - 1]?.msgSeq ?? null

  return {
    ...current,
    messages: mergedMessages,
    dispatches: [...dispatchMap.values()],
    runs: [...runMap.values()],
    hasMoreBefore: page.hasMoreBefore,
    oldestLoadedMsgSeq: oldest,
    newestLoadedMsgSeq: newest,
    // Never advance live subscription watermark from a historical page
    throughEventSeq: current.throughEventSeq,
  }
}

/**
 * Switches the visible timeline window to a remote historical segment loaded via
 * `messages.loadAround` without fabricating continuity with the latest page or
 * advancing the live subscription watermark.
 */
export function applyLoadedAroundPage(
  current: TimelineData,
  page: HistoryPage,
): TimelineData {
  if (page.chatId !== current.chat.id) return current
  const sortedMessages = [...page.messages].sort(
    (a, b) => a.msgSeq - b.msgSeq || a.id.localeCompare(b.id),
  )
  return {
    ...current,
    messages: sortedMessages,
    dispatches: [...page.dispatches],
    runs: [...page.runs],
    hasMoreBefore: page.hasMoreBefore,
    hasMoreAfter: page.hasMoreAfter,
    oldestLoadedMsgSeq: page.oldestLoadedMsgSeq,
    newestLoadedMsgSeq: page.newestLoadedMsgSeq,
    throughEventSeq: current.throughEventSeq,
  }
}

/**
 * Merges a left-panel `snapshot({})` refresh without clobbering the active timeline,
 * while syncing `ChatSummaryV2.lockState` onto the open workspace banner per contracts.md §5.2.
 */
export function mergeLeftSnapshot(
  currentTimeline: TimelineData | null,
  leftSnapshot: SnapshotV3,
): TimelineData | null {
  if (!currentTimeline) return null
  const matchingSummary = leftSnapshot.chats.find(
    (c) => c.chat.id === currentTimeline.chat.id,
  )
  if (!matchingSummary) return currentTimeline

  const nextWorkspace =
    currentTimeline.workspace && matchingSummary.lockState !== null
      ? { ...currentTimeline.workspace, lockState: matchingSummary.lockState }
      : currentTimeline.workspace

  return {
    ...currentTimeline,
    workspace: nextWorkspace,
  }
}
