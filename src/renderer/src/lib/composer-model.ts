import type { Id, MessagePart } from '@shared/contracts'

export type ComposerSegment =
  | { id: string; type: 'text'; text: string }
  | { id: string; type: 'mention'; contactId: Id; displayName: string }

let segmentSeq = 1
function nextSegId(): string {
  segmentSeq += 1
  return `seg_${segmentSeq}`
}

export function createEmptySegments(): ComposerSegment[] {
  return [{ id: nextSegId(), type: 'text', text: '' }]
}

/**
 * Converts structured composer segments into contracts.md `MessagePart[]`.
 * Crucially, raw `@name` typed or pasted inside a `text` segment is NEVER upgraded
 * to a `{ kind: 'mention' }` part — only tokens inserted from the `@` member picker
 * become structured mention parts.
 */
export function segmentsToMessageParts(segments: readonly ComposerSegment[]): MessagePart[] {
  const parts: MessagePart[] = []
  for (const seg of segments) {
    if (seg.type === 'mention') {
      parts.push({ kind: 'mention', contactId: seg.contactId })
    } else if (seg.text.length > 0) {
      const prev = parts[parts.length - 1]
      if (prev && prev.kind === 'text') {
        prev.text += seg.text
      } else {
        parts.push({ kind: 'text', text: seg.text })
      }
    }
  }
  return parts
}

export function hasComposerContent(segments: readonly ComposerSegment[]): boolean {
  return segments.some((seg) => seg.type === 'mention' || seg.text.trim().length > 0)
}

export function extractMentionContactIds(segments: readonly ComposerSegment[]): Id[] {
  const seen = new Set<Id>()
  const ordered: Id[] = []
  for (const seg of segments) {
    if (seg.type === 'mention' && !seen.has(seg.contactId)) {
      seen.add(seg.contactId)
      ordered.push(seg.contactId)
    }
  }
  return ordered
}

export type MentionTrigger = {
  startOffset: number
  query: string
}

const VALID_BEFORE_AT = /[\s,，。！？!?:：;；()（）[\]【】]$/

/**
 * Detects an active `@query` trigger immediately before the caret inside a plain text string.
 * Triggered when `@` is at offset 0 or preceded by whitespace/punctuation, with no whitespace
 * between `@` and the caret.
 */
export function detectMentionTrigger(text: string, caretOffset: number): MentionTrigger | null {
  const before = text.slice(0, caretOffset)
  const atIndex = before.lastIndexOf('@')
  if (atIndex === -1) return null

  if (atIndex > 0) {
    const prevChar = before.slice(0, atIndex)
    if (!VALID_BEFORE_AT.test(prevChar)) return null
  }

  const query = before.slice(atIndex + 1)
  if (/\s/.test(query)) return null
  if (query.length > 24) return null

  return { startOffset: atIndex, query }
}

/**
 * Replaces the `@query` range in `segments` (at the trailing or active text segment) with a
 * structured mention pill plus a trailing text segment starting with a space.
 */
export function insertStructuredMention(
  segments: readonly ComposerSegment[],
  contactId: Id,
  displayName: string,
  trigger?: { startOffset: number; caretOffset: number },
): { segments: ComposerSegment[]; focusText: string } {
  const copy = [...segments]
  const lastIndex = copy.length - 1
  const last = copy[lastIndex]

  if (last && last.type === 'text') {
    const before = trigger
      ? last.text.slice(0, trigger.startOffset)
      : last.text
    const after = trigger
      ? last.text.slice(trigger.caretOffset)
      : ''

    const next: ComposerSegment[] = copy.slice(0, lastIndex)
    if (before.length > 0) {
      next.push({ id: last.id, type: 'text', text: before })
    }
    next.push({ id: nextSegId(), type: 'mention', contactId, displayName })
    const trailingText = after.startsWith(' ') ? after : ` ${after}`
    next.push({ id: nextSegId(), type: 'text', text: trailingText })
    return { segments: next, focusText: trailingText }
  }

  const next: ComposerSegment[] = [
    ...copy,
    { id: nextSegId(), type: 'mention', contactId, displayName },
    { id: nextSegId(), type: 'text', text: ' ' },
  ]
  return { segments: next, focusText: ' ' }
}

/**
 * Updates the trailing text segment (the live editable text after any leading mention chips).
 */
export function updateTrailingText(
  segments: readonly ComposerSegment[],
  newText: string,
): ComposerSegment[] {
  if (segments.length === 0) {
    return [{ id: nextSegId(), type: 'text', text: newText }]
  }
  const last = segments[segments.length - 1]
  if (last && last.type === 'text') {
    return [...segments.slice(0, -1), { ...last, text: newText }]
  }
  return [...segments, { id: nextSegId(), type: 'text', text: newText }]
}

/**
 * Removes the immediately preceding mention pill when the user hits Backspace at offset 0
 * of the trailing text segment.
 */
export function removeLastMention(segments: readonly ComposerSegment[]): ComposerSegment[] {
  const idx = [...segments].reverse().findIndex((s) => s.type === 'mention')
  if (idx === -1) return [...segments]
  const targetIdx = segments.length - 1 - idx
  const next = segments.filter((_, i) => i !== targetIdx)
  if (next.length === 0) return createEmptySegments()
  // Ensure there is always a trailing text segment
  const last = next[next.length - 1]
  if (!last || last.type !== 'text') {
    next.push({ id: nextSegId(), type: 'text', text: '' })
  }
  return next
}

export function removeMentionById(
  segments: readonly ComposerSegment[],
  segmentId: string,
): ComposerSegment[] {
  const next = segments.filter((s) => s.id !== segmentId)
  if (next.length === 0) return createEmptySegments()
  const last = next[next.length - 1]
  if (!last || last.type !== 'text') {
    next.push({ id: nextSegId(), type: 'text', text: '' })
  }
  return next
}

export type MentionMemberLike = {
  id: Id
  displayName: string
}

/**
 * Returns 100% of the plain text across all text segments so no text can ever be hidden
 * behind a leading text segment when mention chips are present.
 */
export function getVisibleText(segments: readonly ComposerSegment[]): string {
  let out = ''
  for (const seg of segments) {
    if (seg.type === 'text') out += seg.text
  }
  return out
}

/**
 * Normalizes composer segments into `[...uniqueMentions, singleVisibleTextSegment]`.
 * Guarantees every character in the message body stays visible and editable in the textarea,
 * while preserving distinct `contactId`s (including duplicate-name members).
 */
export function normalizeComposerSegments(
  segments: readonly ComposerSegment[],
): ComposerSegment[] {
  const mentions: Extract<ComposerSegment, { type: 'mention' }>[] = []
  const indexByContactId = new Map<Id, number>()
  let text = ''
  let lastTextId: string | null = null

  for (const seg of segments) {
    if (seg.type === 'mention') {
      const existingIdx = indexByContactId.get(seg.contactId)
      if (existingIdx === undefined) {
        indexByContactId.set(seg.contactId, mentions.length)
        mentions.push({ ...seg })
      } else {
        mentions[existingIdx] = { ...mentions[existingIdx]!, displayName: seg.displayName }
      }
    } else {
      text += seg.text
      lastTextId = seg.id
    }
  }

  return [
    ...mentions,
    { id: lastTextId ?? nextSegId(), type: 'text', text },
  ]
}

export function setVisibleText(
  segments: readonly ComposerSegment[],
  newText: string,
): ComposerSegment[] {
  const normalized = normalizeComposerSegments(segments)
  const last = normalized[normalized.length - 1]
  if (last && last.type === 'text') {
    return [...normalized.slice(0, -1), { ...last, text: newText }]
  }
  return [...normalized, { id: nextSegId(), type: 'text', text: newText }]
}

/**
 * Explicitly inserts a structured mention chip (from the `@` picker or toolbar button)
 * while keeping all surrounding text visible and editable in the single text segment.
 * Removes only the active `@query` range when triggered inline; never upgrades raw `@name`.
 */
export function insertMentionKeepingText(
  segments: readonly ComposerSegment[],
  contactId: Id,
  displayName: string,
  trigger?: { startOffset: number; caretOffset: number },
): { segments: ComposerSegment[]; visibleText: string; caretOffset: number } {
  const normalized = normalizeComposerSegments(segments)
  const currentText = getVisibleText(normalized)
  const mentions = normalized.filter(
    (seg): seg is Extract<ComposerSegment, { type: 'mention' }> => seg.type === 'mention',
  )
  const textSeg = normalized[normalized.length - 1]
  const textSegId = textSeg && textSeg.type === 'text' ? textSeg.id : nextSegId()

  let nextText = currentText
  let caretOffset = currentText.length

  if (trigger) {
    const start = Math.max(0, Math.min(trigger.startOffset, currentText.length))
    const end = Math.max(start, Math.min(trigger.caretOffset, currentText.length))
    const before = currentText.slice(0, start)
    const after = currentText.slice(end)
    if (before.endsWith(' ') && after.startsWith(' ')) {
      nextText = before + after.slice(1)
    } else {
      nextText = before + after
    }
    caretOffset = before.length
  }

  const existingIdx = mentions.findIndex((m) => m.contactId === contactId)
  const nextMentions =
    existingIdx === -1
      ? [...mentions, { id: nextSegId(), type: 'mention' as const, contactId, displayName }]
      : mentions.map((m, idx) => (idx === existingIdx ? { ...m, displayName } : m))

  return {
    segments: [...nextMentions, { id: textSegId, type: 'text', text: nextText }],
    visibleText: nextText,
    caretOffset,
  }
}

/**
 * Revalidates structured mentions against the current chat kind and active group members:
 * drops all mentions in DM, drops removed/archived members in project groups, refreshes renamed
 * member display names, and preserves 100% of visible text.
 */
export function reconcileMentionMembers(
  segments: readonly ComposerSegment[],
  chatKind: 'dm' | 'project',
  activeMembers: readonly MentionMemberLike[],
): ComposerSegment[] {
  const normalized = normalizeComposerSegments(segments)
  const textSeg = normalized[normalized.length - 1] as Extract<ComposerSegment, { type: 'text' }>
  if (chatKind !== 'project') {
    return [{ ...textSeg }]
  }

  const memberNames = new Map<Id, string>()
  for (const member of activeMembers) {
    memberNames.set(member.id, member.displayName)
  }

  const nextMentions: Extract<ComposerSegment, { type: 'mention' }>[] = []
  for (const seg of normalized) {
    if (seg.type !== 'mention') continue
    const liveName = memberNames.get(seg.contactId)
    if (liveName !== undefined) {
      nextMentions.push({ ...seg, displayName: liveName })
    }
  }

  return [...nextMentions, { ...textSeg }]
}

export function areComposerSegmentsEqual(
  a: readonly ComposerSegment[],
  b: readonly ComposerSegment[],
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (left.type !== right.type) return false
    if (left.type === 'text' && right.type === 'text') {
      if (left.text !== right.text) return false
    } else if (left.type === 'mention' && right.type === 'mention') {
      if (left.contactId !== right.contactId || left.displayName !== right.displayName) {
        return false
      }
    }
  }
  return true
}

export type ComposerKeyEventLike = {
  key: string
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
}

/**
 * Detects whether a keyboard event is part of an active IME composition (e.g. Chinese pinyin).
 * Must be checked BEFORE mention picker confirmation, Backspace chip deletion, and Enter send.
 */
export function isImeComposingEvent(
  event: Pick<ComposerKeyEventLike, 'isComposing' | 'keyCode' | 'nativeEvent'>,
  isImeComposingState = false,
): boolean {
  if (isImeComposingState) return true
  if (event.isComposing || event.nativeEvent?.isComposing) return true
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return true
  return false
}

/**
 * Determines whether a keydown event should submit the composer message.
 * Strictly blocks Enter during IME composition (Chinese/Japanese/Korean input methods).
 */
export function shouldSendOnKeyDown(
  event: ComposerKeyEventLike,
  mentionMenuOpen: boolean,
  isImeComposingState = false,
): boolean {
  if (isImeComposingEvent(event, isImeComposingState)) return false
  if (mentionMenuOpen) return false
  if (event.key !== 'Enter') return false
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
  return true
}
