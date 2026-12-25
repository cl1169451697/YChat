import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { DriverError, EndpointHealthProbe, JsonLineTransport, discoverExecutable, supportsAgy } from '@main/drivers'
import { checkedLaunch, executable } from '@main/drivers/process'
import { endpoint, fixture, scratch } from './fixtures'

describe('JSON line transport', () => {
  it('handles UTF-8 split across bytes and combines multiple CRLF and LF lines', async () => {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const frames: unknown[] = []
    const errors: unknown[] = []
    const pipe = new JsonLineTransport({ stdout, stderr, stdin: new PassThrough() },
      frame => { frames.push(frame) }, error => errors.push(error), 64, 100)
    const bytes = Buffer.from('{"x":"中"}\r\n{"y":1}\n')
    stdout.write(bytes.subarray(0, 7))
    stderr.write('Authorization: Be')
    stderr.write('arer secret-value\napi_key=sk-test-token\ntoken:abc\n')
    stderr.end('a'.repeat(200))
    stdout.end(bytes.subarray(7))
    await pipe.drained
    expect(errors).toEqual([])
    expect(frames).toEqual([{ x: '中' }, { y: 1 }])
    expect(pipe.stderr).not.toMatch(/secret-value|sk-test-token|abc/)
    expect(pipe.stderr.length).toBeLessThanOrEqual(100)
  })

  it.each([Buffer.from([0xc0, 0xaf, 10]), Buffer.from('bad\n'), Buffer.from('[]\n'),
    Buffer.from('{"x":1,"\\u0078":2}\n'), Buffer.from('{"x":1}')])(
    'rejects malformed, ambiguous or incomplete frames', async bytes => {
      const stdout = new PassThrough()
      const error = vi.fn()
      const receive = vi.fn()
      const pipe = new JsonLineTransport({ stdout, stdin: new PassThrough(), stderr: new PassThrough() }, receive, error)
      stdout.end(bytes)
      await pipe.drained
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ status: 'PROTOCOL_ERROR' }))
      expect(receive).not.toHaveBeenCalled()
    })

  it('bounds a non-terminated input and oversized output by bytes, not character count', async () => {
    const stdout = new PassThrough()
    const error = vi.fn()
    const pipe = new JsonLineTransport({ stdout, stdin: new PassThrough(), stderr: new PassThrough() },
      () => {}, error, 10)
    await expect(pipe.send({ x: '文字' })).rejects.toMatchObject({ status: 'FRAME_LIMIT' })
    stdout.write('123456')
    stdout.end('78901')
    await pipe.drained
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ status: 'FRAME_LIMIT' }))
  })

  it('waits for writable progress and preserves call order under backpressure', async () => {
    const written: string[] = []
    const stdin = new Writable({ highWaterMark: 1, write(chunk, _encoding, next) {
      written.push(chunk.toString())
      setTimeout(next, 10)
    } })
    const stdout = new PassThrough()
    const pipe = new JsonLineTransport({ stdout, stdin, stderr: new PassThrough() }, () => {}, () => {})
    const both = Promise.all([pipe.send({ i: 1 }), pipe.send({ i: 2 })])
    await Promise.resolve()
    expect(written).toHaveLength(1)
    await both
    stdout.end()
    await pipe.drained
    expect(written).toEqual(['{"i":1}\n', '{"i":2}\n'])
  })
})

it('enforces executable identity, array-only argv and an environment allowlist', () => {
  expect(() => executable('node')).toThrow(DriverError)
  expect(() => executable('/bin/sh', 'codex')).toThrow(DriverError)
  const cwd = scratch()
  const launch = { file: executable(process.execPath), args: ['--version'], cwd, home: cwd }
  expect(() => checkedLaunch({ ...launch, args: 'bad' as unknown as string[] })).toThrow(DriverError)
  expect(() => checkedLaunch({ ...launch, args: ['bad\0'] })).toThrow(DriverError)
  expect(checkedLaunch(launch).env).not.toHaveProperty('OPENAI_API_KEY')
})

it('compares numeric versions', () => {
  expect(['1.5.5', '1.6.1', '1.10.0', '2.0.0'].every(supportsAgy)).toBe(true)
  expect(['1.5.4', '0.9.0', '1.5.5-rc1', null].some(supportsAgy)).toBe(false)
})

it('probes only version/help, caches five minutes and immediately invalidates on change', async () => {
  let now = 1
  const calls: string[][] = []
  const { cliPath } = fixture()
  const ep = endpoint('codex', cliPath)
  const health = new EndpointHealthProbe(undefined, async (_, args) => {
    calls.push([...args])
    return args[0] === '--version' ? 'codex-cli 0.179.0' : 'app-server --stdio'
  }, () => now)
  const result = await health.probe(ep)
  result.auth = 'verified'
  now += 299999
  expect((await health.probe(ep)).auth).toBe('unknown')
  expect(calls).toEqual([['--version'], ['app-server', '--help']])
  now++
  await health.probe(ep)
  await health.probe({ ...ep, configRev: 2 })
  expect(calls).toHaveLength(6)
  await expect(health.probe({ ...ep, provider: 'gemini-cli', apiBase: null, credentialRef: null })).rejects.toMatchObject({ status: 'DRIVER_UNAVAILABLE' })
  expect(calls).toHaveLength(6)
  expect((await health.probe(endpoint('codex', null))).cli).toBe('unknown')
  expect((await health.probe(endpoint('codex', '/missing/codex'))).cli).toBe('missing')
})

it('discards an in-flight check on invalidation', async () => {
  const { cliPath } = fixture()
  const ep = endpoint('codex', cliPath)
  const health = new EndpointHealthProbe(undefined, async () => '1.0.0')
  const result = health.probe(ep)
  health.invalidate(ep.id)
  await expect(result).rejects.toMatchObject({ status: 'STALE_GENERATION' })
})

for (const engine of ['codex', 'antigravity'] as const) {
  const path = discoverExecutable(engine)
  it.skipIf(!path || process.platform !== 'darwin')('isolated local ' + engine + ' version and help only', async () => {
    const ep = endpoint(engine, path)
    const health = new EndpointHealthProbe()
    const result = await health.probe(ep)
    console.info(engine, result.version, 'auth:', result.auth, 'protocol:', result.protocol)
    expect(result).toMatchObject({ cli: 'present', auth: 'unknown', protocol: 'unknown', capabilities: [] })
    expect(result.version).toMatch(/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/)
    expect(await health.probe(ep)).toEqual(result)
  }, 12_000)
}

it('requires an explicit health check and never probes an unavailable provider on open', async () => {
  const check = vi.fn(async () => 'not called')
  const health = new EndpointHealthProbe(undefined, check)
  await expect(health.current(endpoint('codex', null))).rejects.toMatchObject({ status: 'DRIVER_UNAVAILABLE' })
  expect(check).not.toHaveBeenCalled()
})
