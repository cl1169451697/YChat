import { chmodSync, existsSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { EndpointHealthProbe } from '@main/drivers'
import { discoverMacCodex, nativeMacCodex } from '@main/drivers/codex/executable'
import { executable } from '@main/drivers/process'
import { endpoint, scratch } from './fixtures'

function candidate(data: string | Buffer) {
  const path = join(scratch(), 'codex')
  writeFileSync(path, data, { mode: 0o700 })
  return path
}

const thin = Buffer.from('cffaedfe0c0000010000000002000000', 'hex')

it('resolves a symlink to a logging wrapper through the trusted bundle without evaluating the script', () => {
  const marker = join(scratch(), 'ran')
  const unrelated = candidate(thin)
  const wrapper = candidate('#!/bin/sh\ntouch "' + marker + '"\nexec "' + unrelated + '" "$@"\n')
  const link = join(scratch(), 'codex')
  symlinkSync(wrapper, link)
  const bundle = candidate(thin)
  expect(discoverMacCodex([link], bundle)).toBe(bundle)
  expect(discoverMacCodex([link], join(scratch(), 'codex'))).toBeNull()
  expect(existsSync(marker)).toBe(false)
})

it('keeps native Codex first and distinguishes a universal binary from a Java class file', () => {
  const fat = candidate(Buffer.from('cafebabe000000020100000c00000000', 'hex'))
  const java = candidate(Buffer.from('cafebabe0000003d0100000c00000000', 'hex'))
  const normal = candidate(thin)
  expect(discoverMacCodex([fat, normal], normal)).toBe(fat)
  expect(discoverMacCodex([java], normal)).toBeNull()
  expect(discoverMacCodex([java, normal], normal)).toBe(normal)
})

it('rejects an indirect, writable or scripted bundle and checks the original file identity', () => {
  const wrapper = candidate('#!/bin/sh\nexit 1')
  const binary = candidate(thin)
  const redirected = join(scratch(), 'codex')
  symlinkSync(binary, redirected)
  expect(discoverMacCodex([wrapper], redirected)).toBeNull()
  expect(discoverMacCodex([wrapper], wrapper)).toBeNull()
  const first = executable(binary, 'codex')
  renameSync(candidate(thin), binary)
  expect(nativeMacCodex(first)).toBe(false)
  chmodSync(binary, 0o777)
  expect(discoverMacCodex([wrapper], binary)).toBeNull()
})

it('reports a diagnostic-only Codex wrapper as unsafe before any native probe', async () => {
  const wrapper = candidate('#!/bin/sh\necho codex-cli 1.2.3')
  const probe = new EndpointHealthProbe()
  const result = await probe.probe(endpoint('codex', wrapper))
  expect(result).toMatchObject(process.platform === 'darwin'
    ? { cli: 'unknown', probeIssue: 'unsafe_executable', version: null, capabilities: [] }
    : { protocol: 'failed', capabilities: [] })
})
