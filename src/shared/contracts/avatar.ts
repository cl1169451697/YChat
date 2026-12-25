import type { Id } from './domain'

export const AVATAR_SCHEME = 'yxin-asset'
const prefix = `${AVATAR_SCHEME}://avatar/`
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export function isId(value: unknown): value is Id {
  return typeof value === 'string' && uuid.test(value)
}

export function avatarUrl(id: Id): string {
  if (!isId(id)) throw new TypeError('Invalid avatar ID')
  return prefix + id
}

// Inspect the original string. URL parsing would normalize dot segments and the host.
export function parseAvatarUrl(raw: unknown): Id | null {
  if (typeof raw !== 'string' || !raw.startsWith(prefix)) return null
  const id = raw.slice(prefix.length)
  return isId(id) ? id : null
}

export function isAvatarUrl(raw: unknown): boolean {
  return parseAvatarUrl(raw) !== null
}
