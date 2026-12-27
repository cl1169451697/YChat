import type { Id } from '@shared/contracts'
import {
  areComposerSegmentsEqual,
  createEmptySegments,
  normalizeComposerSegments,
  reconcileMentionMembers,
  type ComposerSegment,
  type MentionMemberLike,
} from './composer-model'

function cloneSegments(segments: readonly ComposerSegment[]): ComposerSegment[] {
  return segments.map((seg) => ({ ...seg }))
}

function hasAnyDraftValue(segments: readonly ComposerSegment[]): boolean {
  return segments.some((seg) => seg.type === 'mention' || seg.text.length > 0)
}

/**
 * Strictly in-memory, per-App-instance composer draft store keyed by `chatId`.
 * Stores ONLY visible text + structured `@` mentions (never write authorizations,
 * pending attachments, or quotes; never touches localStorage/sessionStorage/disk).
 */
export type ComposerDraftStore = {
  subscribe: (listener: () => void) => () => void
  snapshot: (chatId: Id) => readonly ComposerSegment[] | undefined
  reconcile: (
    chatId: Id,
    chatKind: 'dm' | 'project',
    activeMembers: readonly MentionMemberLike[],
  ) => ComposerSegment[]
  save: (chatId: Id, segments: readonly ComposerSegment[]) => number
  getRev: (chatId: Id) => number
  clearIfUnchanged: (chatId: Id, expectedRev: number) => boolean
  pruneChats: (validChatIds: ReadonlySet<Id>) => void
}

export function createComposerDraftStore(): ComposerDraftStore {
  const drafts = new Map<Id, ComposerSegment[]>()
  const revs = new Map<Id, number>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((listener) => listener())

  const reconcileStored = (
    chatId: Id,
    chatKind: 'dm' | 'project',
    activeMembers: readonly MentionMemberLike[],
  ): ComposerSegment[] => {
    const stored = drafts.get(chatId)
    if (!stored) return createEmptySegments()

    const reconciled = reconcileMentionMembers(stored, chatKind, activeMembers)
    if (!areComposerSegmentsEqual(stored, reconciled)) {
      if (hasAnyDraftValue(reconciled)) {
        drafts.set(chatId, cloneSegments(reconciled))
      } else {
        drafts.delete(chatId)
      }
      notify()
    }
    return cloneSegments(reconciled)
  }

  return {
    reconcile: reconcileStored,

    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    snapshot: (chatId) => drafts.get(chatId),

    save(chatId, segments) {
      const normalized = normalizeComposerSegments(segments)
      const nextRev = (revs.get(chatId) ?? 0) + 1
      revs.set(chatId, nextRev)
      if (hasAnyDraftValue(normalized)) {
        drafts.set(chatId, cloneSegments(normalized))
      } else {
        drafts.delete(chatId)
      }
      notify()
      return nextRev
    },

    getRev(chatId) {
      return revs.get(chatId) ?? 0
    },

    clearIfUnchanged(chatId, expectedRev) {
      const currentRev = revs.get(chatId) ?? 0
      if (currentRev !== expectedRev) return false
      drafts.delete(chatId)
      revs.set(chatId, currentRev + 1)
      notify()
      return true
    },

    pruneChats(validChatIds) {
      const previousSize = drafts.size
      for (const id of drafts.keys()) {
        if (!validChatIds.has(id)) drafts.delete(id)
      }
      for (const id of revs.keys()) {
        if (!validChatIds.has(id)) revs.delete(id)
      }
      if (drafts.size !== previousSize) notify()
    },
  }
}
