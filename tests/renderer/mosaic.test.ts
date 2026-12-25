import { describe, expect, it } from 'vitest'
import {
  computeGroupAvatarGrid,
  getAvatarFallbackColor,
  getAvatarInitial,
} from '@renderer/lib/mosaic'

const ids = Array.from(
  { length: 12 },
  (_, i) => `00000000-0000-4000-8000-0000000000${String(i + 10).padStart(2, '0')}`,
)

describe('computeGroupAvatarGrid (WeChat 4.0 1–9 mosaic)', () => {
  it('handles empty group', () => {
    const res = computeGroupAvatarGrid([])
    expect(res.count).toBe(0)
    expect(res.rows).toEqual([])
  })

  it.each([
    [1, [1], 32],
    [2, [2], 15.25],
    [3, [1, 2], 15.25],
    [4, [2, 2], 15.25],
    [5, [2, 3], 9.67],
    [6, [3, 3], 9.67],
    [7, [1, 3, 3], 9.67],
    [8, [2, 3, 3], 9.67],
    [9, [3, 3, 3], 9.67],
    [12, [3, 3, 3], 9.67],
  ] as const)('computes exact row distribution and tile size for K=%i', (k, expectedShape, tileSize) => {
    const res = computeGroupAvatarGrid(ids.slice(0, k))
    expect(res.count).toBe(Math.min(k, 9))
    expect(res.tileSize).toBe(tileSize)
    expect(res.rows.map((r) => r.length)).toEqual(expectedShape)
    expect(res.rows.flat()).toEqual(ids.slice(0, Math.min(k, 9)))
  })

  it('produces deterministic fallback colors and initials', () => {
    const colorA = getAvatarFallbackColor('contact-a')
    const colorA2 = getAvatarFallbackColor('contact-a')
    expect(colorA).toBe(colorA2)
    expect(colorA).toMatch(/^#[0-9A-Fa-f]{6}$/)
    expect(getAvatarInitial('老张')).toBe('老')
    expect(getAvatarInitial('alice')).toBe('A')
    expect(getAvatarInitial('   ')).toBe('AI')
  })
})
