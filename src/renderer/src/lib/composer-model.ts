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
 * Determines whether a keydown event should submit the composer message.
 * Strictly blocks Enter during IME composition (Chinese/Japanese/Korean input methods).
 */
export function shouldSendOnKeyDown(
  event: ComposerKeyEventLike,
  mentionMenuOpen: boolean,
  isImeComposingState = false,
): boolean {
  if (mentionMenuOpen) return false
  if (event.key !== 'Enter') return false
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
  if (isImeComposingState) return false
  if (event.isComposing || event.nativeEvent?.isComposing) return false
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return false
  return true
}
