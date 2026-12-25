import { randomUUID } from 'node:crypto'
import { isId } from '@shared/contracts'
import { ProtocolDriver, type Capability } from '../base'
import { DriverError, driverError } from '../errors'
import { object, type Frame } from '../transport'

// stablyai/orca@391e4c9, structured/journal/claude-auth-error-classification.
// This adapter only allows first-party accounts. Classify declared failures,
// never normal assistant prose, and never surface the provider's diagnostics.
function failure(frame: Frame) {
  const api = frame.api_error ?? frame.apiError
  const message = frame.message && typeof frame.message === 'object' ? (frame.message as Frame).content : null
  const text = Array.isArray(message) ? message.flatMap(block =>
    block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n')
    : typeof frame.result === 'string' ? frame.result : ''
  const status = frame.api_error_status ?? frame.apiErrorStatus ??
    Number(/(?:\bAPI Error:\s*|\(HTTP\s+|^\s*)([45]\d\d)\b/i.exec(text)?.[1] ?? 0)
  const codes = [frame.api_error_code, frame.apiErrorCode, frame.api_error_type, frame.apiErrorType]
  const upstream = new Set(['api_error', 'overloaded_error', 'server_error', 'service_unavailable',
    'internal_error', 'bad_gateway', 'gateway_timeout', 'timeout_error', 'upstream_error'])
  let error: DriverError
  if (api === 'token_revoked' || api === 'api_key_auth_disabled') {
    error = new DriverError('AUTH_REQUIRED')
  } else if (status === 429 || codes.includes('rate_limit_error')) {
    error = new DriverError('RATE_LIMITED')
  } else if ((status && status !== 401) || api === 'provider_credentials' ||
    codes.some(value => typeof value === 'string' && upstream.has(value.toLowerCase())) ||
    /<html\b|<!doctype\s+html\b|bad gateway|gateway timeout|service (?:temporarily )?unavailable|upstream (?:connect error|request timeout|error)/i.test(text)) {
    error = new DriverError('RUN_FAILED')
  } else if (frame.error === 'authentication_failed' || api === 'no_credential' || status === 401) {
    error = new DriverError('AUTH_REQUIRED')
  } else {
    error = driverError([frame.error, frame.errors, text, frame.status])
  }
  if (error.status === 'AUTH_REQUIRED' || error.status === 'RATE_LIMITED') error.rejectedBeforeExecution = true
  return error
}

// Claude speaks SDK control envelopes, not JSON-RPC. initialize is a
// non-inference account check. system/init belongs to the first live turn.
export class ClaudeCodeDriver extends ProtocolDriver {
  protected readonly engine = 'claude-code'
  private readonly init = randomUUID()
  private readonly fresh = randomUUID()
  private pending?: { resolve: (value: Capability[]) => void; reject: (error: DriverError) => void }
  private initialized = false
  private partial = ''
  private output = ''
  private readonly seenMessages = new Set<string>()
  private readonly tools = new Set<string>()

  protected args() {
    const id = this.session?.nativeId
    if (id && !isId(id)) throw new DriverError('STALE_GENERATION')
    const args = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-mode', 'dontAsk', '--tools', '', '--disallowedTools', '*',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands',
      '--setting-sources', '', '--settings', '{"disableAllHooks":true}']
    if (this.endpoint.model !== 'default') {
      if (!/^[a-z0-9][\w.-]{0,100}$/i.test(this.endpoint.model)) throw new DriverError('DRIVER_UNAVAILABLE')
      args.push('--model', this.endpoint.model)
    }
    if (id) args.push('--resume', id)
    else args.push('--session-id', this.fresh, '--no-session-persistence')
    return args
  }

  protected encode(frame: Frame) { return frame }
  protected valid(frame: Frame) { return typeof frame.type === 'string' }

  protected handshake() {
    return new Promise<Capability[]>((resolve, reject) => {
      this.pending = { resolve, reject }
      void this.rpc.write({ type: 'control_request', request_id: this.init,
        request: { subtype: 'initialize', hooks: {} } }).catch(error => this.abortHandshake(driverError(error)))
    })
  }

  protected override abortHandshake(error: DriverError) {
    this.pending?.reject(error)
    delete this.pending
  }

  protected async connect() { return this.session?.nativeId ?? this.fresh }

  protected async submit(text: string) {
    const message = { type: 'user', session_id: this.nativeId, parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'text', text }, ...this.images.map(data => ({
        type: 'image', source: { type: 'base64', media_type: 'image/png', data: data.toString('base64') },
      }))] } }
    this.beginDelivery(message)
    await this.rpc.write(message)
  }

  protected async interrupt() {
    if (!this.done) await this.rpc.write({ type: 'control_request', request_id: randomUUID(),
      request: { subtype: 'interrupt' } })
  }

  private account(body: Frame) {
    const account = object(body.account ?? {})
    if (account.tokenSource && /api[_ -]?key|helper|third.party/i.test(String(account.tokenSource)) ||
        account.apiKeySource && account.apiKeySource !== 'none' ||
        account.apiProvider && !['firstParty', 'anthropic'].includes(String(account.apiProvider)) ||
        account.authMethod && !['claude.ai', 'oauth_token'].includes(String(account.authMethod)) ||
        account.extraUsageEnabled === true || account.isExtraUsageEnabled === true)
      throw new DriverError('BILLING_DENIED')
    if (!account.subscriptionType || account.loggedIn === false) throw new DriverError('AUTH_REQUIRED')
    if (typeof account.subscriptionType !== 'string' || !/^(?:claude )?(?:pro|max|team|enterprise)$/i.test(account.subscriptionType))
      throw new DriverError('BILLING_DENIED')
    const caps: Capability[] = ['read', 'write', 'stream', 'cancel', 'resume']
    const image = this.permit.image
    if (image && image.model !== 'default' && this.endpoint.model === image.model &&
      Array.isArray(body.models) && body.models.some(m => object(m).value === image.model))
      caps.push('image')
    this.pending!.resolve(caps)
    delete this.pending
  }

  private append(text: unknown) {
    if (typeof text !== 'string' || this.output.length + text.length > 1024 * 1024)
      throw new DriverError('PROTOCOL_ERROR')
    this.output += text
    if (text) this.update({ kind: 'delta', text })
  }

  protected async handle(frame: Frame) {
    if (frame.type === 'control_response') {
      const response = object(frame.response)
      if (response.request_id !== this.init || !this.pending) return
      if (response.subtype !== 'success') throw driverError(response.error)
      return this.account(object(response.response))
    }
    if (frame.type === 'control_request') {
      if (typeof frame.request_id !== 'string') throw new DriverError('PROTOCOL_ERROR')
      await this.rpc.write({ type: 'control_response', response: { subtype: 'success',
        request_id: frame.request_id, response: { behavior: 'deny', message: 'Operation disabled' } } })
      this.step(object(frame.request).tool_use_id ?? frame.request_id, 'denied')
      throw new DriverError('ISOLATION_REQUIRED')
    }
    if (frame.type === 'error' || frame.type === 'result' && (frame.is_error || frame.subtype !== 'success')) {
      if (this.sent && frame.session_id && frame.session_id !== this.nativeId) throw new DriverError('PROTOCOL_ERROR')
      if (this.run.state === 'stopping') return this.finish('cancelled')
      throw failure(frame)
    }
    if (!this.sent || frame.type === 'keep_alive') return
    // Orca's lifecycle captures show queued/started before init and even a
    // cancelled sibling command during a successful turn. Neither is a
    // delivery receipt or the terminal result of this single-turn driver.
    if (frame.type === 'command_lifecycle' ||
      frame.type === 'system' && frame.subtype !== 'init' && frame.task_id === undefined) {
      if (frame.session_id !== undefined && frame.session_id !== this.nativeId) throw new DriverError('PROTOCOL_ERROR')
      return
    }
    if (frame.session_id !== this.nativeId) throw new DriverError('PROTOCOL_ERROR')
    if (frame.type === 'system') {
      if (frame.subtype === 'init') {
        if (this.initialized) throw new DriverError('PROTOCOL_ERROR')
        if (frame.apiKeySource && frame.apiKeySource !== 'none') throw new DriverError('BILLING_DENIED')
        if (!Array.isArray(frame.tools) || frame.tools.length || frame.permissionMode !== 'dontAsk' ||
          frame.mcp_servers && (!Array.isArray(frame.mcp_servers) || frame.mcp_servers.length))
          throw new DriverError('ISOLATION_REQUIRED')
        this.initialized = true
      }
      if (typeof frame.task_id === 'string') {
        this.run.backgroundJob(frame.task_id, frame.subtype !== 'task_notification')
        if (frame.subtype === 'task_started') throw new DriverError('ISOLATION_REQUIRED')
      }
      return
    }
    if (frame.type === 'rate_limit_event') {
      const info = object(frame.rate_limit_info)
      if (info.isUsingOverage === true) throw new DriverError('BILLING_DENIED')
      if (info.status === 'rejected') throw new DriverError('RATE_LIMITED')
      return
    }
    if (!this.initialized || frame.parent_tool_use_id) throw new DriverError('PROTOCOL_ERROR')
    if (typeof frame.uuid === 'string') {
      if (this.seenMessages.has(frame.uuid)) return
      this.seenMessages.add(frame.uuid)
    }
    if (frame.type === 'stream_event') {
      const event = object(frame.event)
      if (event.type === 'message_start') this.acknowledge()
      if (event.type === 'content_block_delta') {
        const delta = object(event.delta)
        if (delta.type === 'text_delta') {
          this.append(delta.text)
          this.partial += delta.text
        }
      }
    } else if (frame.type === 'assistant' || frame.type === 'user') {
      if (frame.error) throw failure(frame)
      const message = object(frame.message)
      if (message.role !== frame.type || !Array.isArray(message.content)) throw new DriverError('PROTOCOL_ERROR')
      let text = ''
      for (const item of message.content) {
        const block = object(item)
        if (block.type === 'text' && frame.type === 'assistant' && typeof block.text === 'string') text += block.text
        if (block.type === 'tool_use') {
          if (typeof block.id !== 'string' || !block.id) throw new DriverError('PROTOCOL_ERROR')
          if (block.name !== 'Read') {
            this.step(block.id, 'denied')
            throw new DriverError('ISOLATION_REQUIRED')
          }
          // Read-only status notification. Never invoke a tool or return data.
          this.tools.add(block.id)
          this.run.backgroundJob(block.id, true)
          this.step(block.id, 'running', 'inspect')
        } else if (block.type === 'tool_result') {
          const id = block.tool_use_id
          if (typeof id !== 'string' || !this.tools.delete(id)) throw new DriverError('PROTOCOL_ERROR')
          this.run.backgroundJob(id, false)
          this.step(id, block.is_error ? 'failed' : 'done', 'inspect')
        }
      }
      if (frame.type === 'assistant') {
        if (!text.startsWith(this.partial)) throw new DriverError('PROTOCOL_ERROR')
        this.append(text.slice(this.partial.length))
        this.partial = ''
      }
    } else if (frame.type === 'result') {
      if (this.run.state === 'stopping') return this.finish('cancelled')
      if (frame.is_error !== false || typeof frame.result !== 'string' || this.tools.size)
        throw new DriverError('PROTOCOL_ERROR')
      if (!this.output) this.append(frame.result)
      this.finish('succeeded')
    }
  }
}
