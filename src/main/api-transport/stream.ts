import { ErrorCode as Code, type ApiProtocol } from '@shared/contracts'
import { ensure, Fault } from './network'
import { decoder } from './protocol'

const MiB = 1024 * 1024

export async function* chunks(source: AsyncIterable<Buffer>, limit = MiB) {
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of source) {
    limit -= chunk.length
    ensure(limit >= 0)
    let value: string
    try { value = utf8.decode(chunk, { stream: true }) } catch { throw new Fault(Code.PROTOCOL_ERROR) }
    yield value
  }
  try { utf8.decode() } catch { throw new Fault(Code.PROTOCOL_ERROR) }
}

async function* events(source: AsyncIterable<Buffer>) {
  let line = '', cr = false, bytes = 0, event = ''
  let data: string[] = []
  for await (const chunk of chunks(source, 8 * MiB)) {
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]
      if (cr && c === '\n') { cr = false; start = i + 1; continue }
      cr = c === '\r'
      if (!cr && c !== '\n') continue
      line += chunk.slice(start, i)
      start = i + 1
      bytes += Buffer.byteLength(line) + 1
      ensure(bytes <= MiB)
      if (!line) {
        if (data.length) yield { data: data.join('\n'), event }
        data = []
        event = ''
        bytes = 0
      } else {
        const colon = line.indexOf(':')
        const key = colon < 0 ? line : line.slice(0, colon)
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
        if (key === 'event') event = value
        if (key === 'data') data.push(value)
      }
      line = ''
    }
    line += chunk.slice(start)
    ensure(bytes + Buffer.byteLength(line) <= MiB)
  }
  ensure(!line && !data.length && !event)
}

export async function consume(source: AsyncIterable<Buffer>, protocol: ApiProtocol, secret: string,
                              write: (value: string) => Promise<void>, signal: AbortSignal, received?: () => void) {
  const parser = decoder(protocol)
  const markers = ['sk-', 'aiza', 'bearer ', 'ghp_', 'gho_', 'ghs_', 'ghu_', 'ghr_', 'github_pat_',
    'akia', 'xoxb-', 'xoxp-', 'api_key=', 'api-key:', 'authorization:', '-----begin private key']
  if (secret) markers.push(secret.toLowerCase())
  let pending = ''
  for await (const { data, event } of events(source)) {
    signal.throwIfAborted()
    pending += parser.frame(data, event)
    received?.()
    received = undefined
    const lower = pending.toLowerCase()
    let keep = 0
    for (const marker of markers) {
      ensure(!lower.includes(marker))
      // Hold only a possible prefix, even when a secret spans many events.
      for (let i = Math.min(marker.length - 1, lower.length); i > keep; i--) {
        if (lower.endsWith(marker.slice(0, i))) { keep = i; break }
      }
    }
    const ready = pending.slice(0, pending.length - keep)
    pending = pending.slice(ready.length)
    if (ready) await write(ready)
  }
  parser.end()
  signal.throwIfAborted()
  if (pending) await write(pending)
}
