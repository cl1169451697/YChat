import { Agent, request, type IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import { ErrorCode as Code, SKIP_METADATA_MESSAGE, type ApiConfig, type Result, type TestResult } from '@shared/contracts'
import { dial, ensure, failure, Fault, validateBase } from './network'
import { auth, json, metadata, payload, statusError, type Message } from './protocol'
import { chunks, consume } from './stream'

export { validateBase }
export type Target = ApiConfig & { resolveKey?: () => Promise<string> }
export type DeliveryHooks = { beforePost(): void; received(): void }
type Chat = { hooks?: DeliveryHooks; input: readonly Message[]; onText: (value: string) => Promise<void> }

async function body(response: IncomingMessage) {
  let result = ''
  for await (const chunk of chunks(response)) result += chunk
  return result
}

async function run<T>(target: Target, parent: AbortSignal, chat: Chat | null,
                      success: (unsupported: boolean, ms: number) => T): Promise<Result<T>> {
  const config = Object.freeze({ ...target })
  const validation = validateBase(config)
  if (!validation.ok) return validation
  if (parent.aborted) return failure(Code.STALE_GENERATION)
  const start = performance.now()
  const abort = new AbortController()
  const signal = AbortSignal.any([parent, abort.signal])
  const timeout = () => abort.abort()
  const total = setTimeout(timeout, chat ? 180_000 : 10_000)
  const idle = chat ? setTimeout(timeout, 30_000) : undefined
  let socket: Socket | undefined
  let closed: Promise<void> | undefined
  const agent = new Agent({ keepAlive: false })
  const work = async () => {
    const url = new URL(config.apiBase)
    const post = chat && payload(config, chat.input)
    const bytes = post ? Buffer.from(JSON.stringify(post.body)) : undefined
    const path = !post && config.apiPreset === 'ollama' ? '/api/tags' :
      url.pathname.replace(/\/$/, '') + (post?.route ?? '/models')
    const pinned = await dial(url, signal, value => {
      socket = value
      closed = new Promise(resolve => value.once('close', () => resolve()))
    })
    signal.throwIfAborted()
    let key = ''
    if (config.access === 'https-key') {
      try { key = await config.resolveKey!() } catch { throw new Fault(Code.KEYCHAIN_UNAVAILABLE) }
      ensure(typeof key === 'string' && /^[\x21-\x7e]{12,4096}$/.test(key) &&
        ![config.model, config.label, config.apiBase].some(field => field.includes(key)), Code.KEYCHAIN_UNAVAILABLE)
    }
    signal.throwIfAborted()
    ensure(!pinned.destroyed, Code.NETWORK_ERROR)
    // HTTP framing on the already authenticated socket. This agent cannot dial,
    // pool across origins, use a proxy, follow a redirect or replay a POST.
    chat?.hooks?.beforePost()
    agent.createConnection = () => pinned
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({ agent, host: url.hostname, port: pinned.remotePort, path, signal,
        method: bytes ? 'POST' : 'GET', headers: {
          Host: url.host, Connection: 'close', 'Accept-Encoding': 'identity', Accept: bytes ? 'text/event-stream' : 'application/json',
          ...(bytes && { 'Content-Type': 'application/json', 'Content-Length': bytes.length }),
          ...(key && auth(config.apiProtocol, key)),
        } }, resolve)
      req.on('error', reject)
      req.end(bytes)
    })
    idle?.refresh()
    // Observe socket activity without switching the response to flowing mode.
    if (idle) pinned.on('data', () => idle.refresh())
    const code = response.statusCode!
    ensure(code < 300 || code >= 400, Code.INVALID_URL)
    if (!chat && [404, 405, 501].includes(code)) return true
    if (code !== 200) {
      const raw = await body(response)
      let error
      try { error = json(raw).error } catch { /* status alone */ }
      if (!chat && (error?.status === 'UNIMPLEMENTED' || error?.code === 'unsupported_endpoint')) return true
      throw new Fault(statusError(code, error))
    }
    ensure(!response.headers['content-encoding'] || response.headers['content-encoding'] === 'identity')
    let truncated = false
    if (chat) {
      ensure(/^text\/event-stream(?:;|$)/i.test(response.headers['content-type'] ?? ''))
      const result = await consume(response, config.apiProtocol, key, chat.onText, signal, chat.hooks?.received)
      truncated = result.truncated
    } else {
      const raw = await body(response)
      const detail = json(raw).error
      if (detail?.status === 'UNIMPLEMENTED' || detail?.code === 'unsupported_endpoint') return true
      metadata(config, raw)
    }
    ensure(response.complete)
    if (truncated) throw new Fault(Code.OUTPUT_TRUNCATED)
    return false
  }
  try {
    const stopped = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error()), { once: true }))
    const unsupported = await Promise.race([work(), stopped])
    signal.throwIfAborted()
    return { ok: true, data: success(unsupported, Math.floor(performance.now() - start)) }
  } catch (error) {
    return failure(parent.aborted ? Code.STALE_GENERATION : signal.aborted ? Code.PROBE_TIMEOUT :
      error instanceof Fault ? error.code : Code.NETWORK_ERROR)
  } finally {
    clearTimeout(idle)
    clearTimeout(total)
    agent.destroy()
    socket?.destroy()
    await closed
  }
}

export function probeMetadata(target: Target, signal: AbortSignal): Promise<Result<TestResult>> {
  return run<TestResult>(target, signal, null, (skip, latencyMs) => skip
    ? { status: 'skipped_unsupported', message: SKIP_METADATA_MESSAGE, checkedAt: Date.now() }
    : { status: 'metadata_ok', latencyMs, checkedAt: Date.now() })
}

export function streamChat(target: Target, input: readonly Message[], signal: AbortSignal,
                           onText: (text: string) => Promise<void>, hooks?: DeliveryHooks): Promise<Result<void>> {
  return run(target, signal, { input, onText, ...(hooks && { hooks }) }, () => undefined)
}
