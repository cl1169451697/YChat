import type { EventV2, MessageV2, SnapshotV2 } from '@shared/contracts'

export type TimelineData = NonNullable<SnapshotV2['timeline']>
export type TimelineRunView = TimelineData['runs'][number]

export type ApplyEventOutcome =
  | { status: 'ignored'; timeline: TimelineData; lastAppliedEventSeq: number }
  | { status: 'applied'; timeline: TimelineData; lastAppliedEventSeq: number }
  | { status: 'resync'; reason: 'gap' | 'chat_changed' | 'missing_projection' | 'rev_jump' }

/**
 * Pure event projection conforming to contracts.md §5.1–§5.2 and Phase 2 C4/C5/C7:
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
 * Merges a left-panel `snapshot({})` refresh without clobbering the active timeline,
 * while syncing `ChatSummaryV2.lockState` onto the open workspace banner per contracts.md §5.2.
 */
export function mergeLeftSnapshot(
  currentTimeline: TimelineData | null,
  leftSnapshot: SnapshotV2,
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
