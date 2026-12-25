import { expect, it } from 'vitest'
import { avatarUrl, isAvatarUrl, parseAvatarUrl } from '@shared/contracts'

const id = '9b7d1000-bffa-4000-8000-abcdef123456'
const prefix = 'yxin-asset://avatar/'
const url = prefix + id

it('round trips only a lowercase asset UUID', () => {
  expect(avatarUrl(id)).toBe(url)
  expect(parseAvatarUrl(url)).toBe(id)
  expect(isAvatarUrl(url)).toBe(true)
})

it.each([
  '', '.', '..', '../' + id, 'file:///tmp/x', '/tmp/x', 'a/../' + id, '\\' + id,
  id.toUpperCase(), id.slice(1), id + '/', id + '\n', id + '\0', id + '?v=1', id + '#x',
  '%2e%2e/' + id, '%39' + id.slice(1), id + '%2f', id.replace('b', 'g'), '头像.png',
])('rejects untrusted raw ID %j without normalization', raw => {
  expect(() => avatarUrl(raw)).toThrow()
  expect(parseAvatarUrl(prefix + raw)).toBeNull()
})

it.each([
  'https://avatar/', 'file://avatar/', 'yxin-asset://other/', 'yxin-asset://AVATAR/',
  'yxin-asset://avatar:443/', 'yxin-asset://user@avatar/', 'yxin-asset://avatar@evil/',
  'yxin-asset://avatar.evil/', 'yxin-asset://avatar//', 'yxin-asset:/avatar/', 'YXIN-ASSET://avatar/',
])('rejects a noncanonical URL prefix %s', raw => {
  expect(isAvatarUrl(raw + id)).toBe(false)
})
