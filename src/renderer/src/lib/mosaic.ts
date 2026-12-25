import type { Id } from '@shared/contracts'

export type MosaicTile = {
  contactId: Id
  size: number
  row: number
  col: number
}

export type MosaicLayout = {
  rows: readonly (readonly Id[])[]
  tileSize: number
  count: number
}

/**
 * Deterministic 1–9 WeChat group avatar mosaic layout per docs/phase0/ui-spec.md §2.2.2.
 * Outer box: 36x36px, padding: 2px (inner 32x32px), gap: 1.5px.
 * - K=1: 1x1 (32px)
 * - K=2: [2] (15.25px)
 * - K=3: [1, 2] (15.25px)
 * - K=4: [2, 2] (15.25px)
 * - K=5: [2, 3] (9.67px)
 * - K=6: [3, 3] (9.67px)
 * - K=7: [1, 3, 3] (9.67px)
 * - K=8: [2, 3, 3] (9.67px)
 * - K=9: [3, 3, 3] (9.67px)
 */
export function computeGroupAvatarGrid(memberIds: readonly Id[]): MosaicLayout {
  const capped = memberIds.slice(0, 9)
  const k = capped.length

  if (k === 0) {
    return { rows: [], tileSize: 32, count: 0 }
  }
  if (k === 1) {
    return { rows: [capped], tileSize: 32, count: 1 }
  }
  if (k === 2) {
    return { rows: [capped], tileSize: 15.25, count: 2 }
  }
  if (k === 3) {
    return { rows: [capped.slice(0, 1), capped.slice(1, 3)], tileSize: 15.25, count: 3 }
  }
  if (k === 4) {
    return { rows: [capped.slice(0, 2), capped.slice(2, 4)], tileSize: 15.25, count: 4 }
  }
  if (k === 5) {
    return { rows: [capped.slice(0, 2), capped.slice(2, 5)], tileSize: 9.67, count: 5 }
  }
  if (k === 6) {
    return { rows: [capped.slice(0, 3), capped.slice(3, 6)], tileSize: 9.67, count: 6 }
  }
  if (k === 7) {
    return {
      rows: [capped.slice(0, 1), capped.slice(1, 4), capped.slice(4, 7)],
      tileSize: 9.67,
      count: 7,
    }
  }
  if (k === 8) {
    return {
      rows: [capped.slice(0, 2), capped.slice(2, 5), capped.slice(5, 8)],
      tileSize: 9.67,
      count: 8,
    }
  }
  return {
    rows: [capped.slice(0, 3), capped.slice(3, 6), capped.slice(6, 9)],
    tileSize: 9.67,
    count: 9,
  }
}

const MORANDI_PALETTE = [
  '#5C8A8A',
  '#6E8299',
  '#7B8C6E',
  '#9A7B6C',
  '#7F7492',
  '#5E8B7E',
  '#8C7A5B',
  '#6B7B8C',
] as const

export function getAvatarFallbackColor(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const index = (hash >>> 0) % MORANDI_PALETTE.length
  return MORANDI_PALETTE[index] ?? MORANDI_PALETTE[0]
}

export function getAvatarInitial(displayName: string): string {
  const trimmed = displayName.trim()
  if (!trimmed) return 'AI'
  return Array.from(trimmed)[0]?.toUpperCase() ?? 'A'
}
