import { lookup } from 'node:dns/promises'
import { hostname } from 'node:os'
import { BlockList, connect, isIP, type Socket } from 'node:net'
import { connect as secureConnect } from 'node:tls'
import { once } from 'node:events'
import { ErrorCode as Code, type ApiConfig, type Result } from '@shared/contracts'
import { phase3Input } from '@shared/contracts/phase3-input'

export type Issue = Exclude<Code, Code.ROLLBACK_CONFLICT>
export class Fault extends Error {
  constructor(readonly code: Issue) { super(code) }
}
export function ensure(valid: unknown, code: Issue = Code.PROTOCOL_ERROR): asserts valid {
  if (!valid) throw new Fault(code)
}
export function failure(code: Issue): Result<never> {
  return { ok: false, error: { code, message: '服务操作未完成。',
    retryable: [Code.NETWORK_ERROR, Code.PROBE_TIMEOUT, Code.RATE_LIMITED].includes(code) } }
}

// Reuse the strict IPC grammar even for a stored record. Never resolve on save.
export function validateBase(config: ApiConfig): Result<void> {
  const { apiBase, apiPreset, apiProtocol, access, label, model } = config
  const draft = { apiBase, apiPreset, apiProtocol, access, label, model,
    secret: { op: access === 'loopback-none' ? 'none' : 'keep' } }
  if (!phase3Input.testApi.safeParse({ draft, existingEndpointId: '00000000-0000-4000-8000-000000000001', configRev: 1 }).success)
    return failure(Code.INVALID_URL)
  const host = new URL(apiBase).hostname
  if (access === 'https-key' && (host.length > 253 || host === hostname().toLowerCase() ||
    /(?:^|\.)(?:example|invalid|test|arpa|onion|localhost|localdomain|corp|private|intranet|alt)$/.test(host)))
    return failure(Code.INVALID_URL)
  return { ok: true, data: undefined }
}

const reserved = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3], ['168.63.129.16', 32],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) reserved.addSubnet(ip, bits, isIP(ip) === 6 ? 'ipv6' : 'ipv4')
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
export function publicAddress(ip: string) {
  if (ip.includes('%')) return false
  if (isIP(ip) === 4) return !reserved.check(ip)
  return isIP(ip) === 6 && global6.check(ip, 'ipv6') && !reserved.check(ip, 'ipv6')
}

export function privateLanAddress(ip: string) {
  if (isIP(ip) !== 4) return false
  const octets = ip.split('.').map(Number)
  const [a, b] = [octets[0]!, octets[1]!]
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}
// Pin one approved address. No HTTP client, key lookup or application bytes
// until the socket has connected and (for HTTPS) authenticated the peer.
export async function dial(url: URL, signal: AbortSignal, own: (socket: Socket) => void) {
  const loopback = url.protocol === 'http:' &&
    /^(localhost|127\.0\.0\.1)$/i.test(url.hostname)
  const lanHttp = url.protocol === 'http:' && !loopback
  ensure(url.protocol === 'https:' || url.protocol === 'http:', Code.INVALID_URL)
  const rows = loopback ? [{ address: '127.0.0.1', family: 4 }] :
    await lookup(url.hostname, { all: true, verbatim: true })
  signal.throwIfAborted()
  ensure(rows.length, Code.NETWORK_ERROR)
  if (lanHttp) {
    ensure(
      isIP(url.hostname) === 4 &&
      rows.every(r => isIP(r.address) === 4 && privateLanAddress(r.address)),
      Code.INVALID_URL
    )
  } else if (!loopback) {
    ensure(rows.every(r => isIP(r.address) === r.family && publicAddress(r.address)), Code.INVALID_URL)
  }
  const { address, family } = rows[0]!
  const port = Number(url.port || (url.protocol === 'http:' ? 80 : 443))
  const options = { host: address, family, port, signal }
  const socket = url.protocol === 'http:' ? connect(options) :
    secureConnect({ ...options, servername: url.hostname,
      rejectUnauthorized: true, ALPNProtocols: ['http/1.1'] })
  own(socket)
  socket.on('error', () => {}) // errors during key resolution must not escape
  await once(socket, url.protocol === 'http:' ? 'connect' : 'secureConnect', { signal })
  ensure(
    url.protocol === 'http:' ||
    ('authorized' in socket && socket.authorized),
    Code.NETWORK_ERROR
  )
  const peer = new BlockList()
  const kind = family === 6 ? 'ipv6' : 'ipv4'
  peer.addAddress(address, kind)
  ensure(socket.remoteAddress && isIP(socket.remoteAddress) === family &&
    peer.check(socket.remoteAddress, kind) && socket.remotePort === port, Code.INVALID_URL)
  return socket
}
