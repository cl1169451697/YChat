import { describe, expect, it } from 'vitest'
import {
  createEmptySegments,
  detectMentionTrigger,
  extractMentionContactIds,
  insertStructuredMention,
  removeLastMention,
  segmentsToMessageParts,
  shouldSendOnKeyDown,
  updateTrailingText,
} from '@renderer/lib/composer-model'
import { validateRelativeCreatePath } from '@renderer/lib/format'

const LAO_ZHANG_DEV = '00000000-0000-4000-8000-000000000031'
const LAO_ZHANG_REVIEW = '00000000-0000-4000-8000-000000000131'

describe('structured composer MessagePart construction', () => {
  it('never converts raw typed or pasted @name text into mention parts', () => {
    const segs = updateTrailingText(createEmptySegments(), '@小林 请复核这个改动，再抄送 @老张')
    const parts = segmentsToMessageParts(segs)
    expect(parts).toEqual([{ kind: 'text', text: '@小林 请复核这个改动，再抄送 @老张' }])
    expect(extractMentionContactIds(segs)).toEqual([])
  })

  it('produces structured mention(contactId) parts only when selected via @ picker, supporting duplicate names', () => {
    let segs = updateTrailingText(createEmptySegments(), '@老')
    const trigger1 = detectMentionTrigger('@老', 2)
    expect(trigger1).toEqual({ startOffset: 0, query: '老' })

    const r1 = insertStructuredMention(segs, LAO_ZHANG_DEV, '老张', {
      startOffset: trigger1!.startOffset,
      caretOffset: 2,
    })
    segs = updateTrailingText(r1.segments, ' 请看代码，也请 @老')
    const trigger2 = detectMentionTrigger(' 请看代码，也请 @老', 11)
    expect(trigger2).toEqual({ startOffset: 9, query: '老' })

    const r2 = insertStructuredMention(segs, LAO_ZHANG_REVIEW, '老张', {
      startOffset: trigger2!.startOffset,
      caretOffset: 11,
    })
    segs = updateTrailingText(r2.segments, ' 一起审查。')

    const parts = segmentsToMessageParts(segs)
    expect(parts).toEqual([
      { kind: 'mention', contactId: LAO_ZHANG_DEV },
      { kind: 'text', text: ' 请看代码，也请 ' },
      { kind: 'mention', contactId: LAO_ZHANG_REVIEW },
      { kind: 'text', text: ' 一起审查。' },
    ])
    expect(extractMentionContactIds(segs)).toEqual([LAO_ZHANG_DEV, LAO_ZHANG_REVIEW])

    const afterBackspace = removeLastMention(segs)
    expect(extractMentionContactIds(afterBackspace)).toEqual([LAO_ZHANG_DEV])
  })

  it('blocks Enter submission during Chinese IME composition and Shift+Enter', () => {
    const base = {
      key: 'Enter',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    }

    expect(shouldSendOnKeyDown(base, false, false)).toBe(true)
    expect(shouldSendOnKeyDown({ ...base, isComposing: true }, false, false)).toBe(false)
    expect(shouldSendOnKeyDown({ ...base, nativeEvent: { isComposing: true } }, false, false)).toBe(false)
    expect(shouldSendOnKeyDown({ ...base, keyCode: 229 }, false, false)).toBe(false)
    expect(shouldSendOnKeyDown({ ...base, nativeEvent: { keyCode: 229 } }, false, false)).toBe(false)
    expect(shouldSendOnKeyDown(base, false, true)).toBe(false)
    expect(shouldSendOnKeyDown({ ...base, shiftKey: true }, false, false)).toBe(false)
    expect(shouldSendOnKeyDown(base, true, false)).toBe(false)
  })

  it('validates restricted relative createPath inputs strictly', () => {
    expect(validateRelativeCreatePath('limit.ts')).toBeNull()
    expect(validateRelativeCreatePath('src/utils/limit.ts')).toBeNull()

    expect(validateRelativeCreatePath('')).not.toBeNull()
    expect(validateRelativeCreatePath('/etc/passwd')).not.toBeNull()
    expect(validateRelativeCreatePath('../limit.ts')).not.toBeNull()
    expect(validateRelativeCreatePath('src/../limit.ts')).not.toBeNull()
    expect(validateRelativeCreatePath('.env')).not.toBeNull()
    expect(validateRelativeCreatePath('src/.git/config')).not.toBeNull()
    expect(validateRelativeCreatePath('src\\limit.ts')).not.toBeNull()
  })
})
