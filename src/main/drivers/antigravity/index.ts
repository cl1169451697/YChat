import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { ProtocolDriver, type Capability } from '../base'
import { DriverError } from '../errors'
import { supportsAgy } from '../health'
import { object, type Frame } from '../transport'

export class AntigravityDriver extends ProtocolDriver {
  protected readonly engine = 'antigravity'
  private readonly reads = new Set<string>()
  private canResume = false
  private loading = false
  private readonly replay = createHash('sha256')

  protected args(version: string | null) {
    if (!supportsAgy(version)) throw new DriverError('UNSUPPORTED_VERSION')
    const args = ['acp', '--stdio', '--disable-telemetry', '--process-per-session', '--sandbox',
      '--include-default-customizations=false']
    const dirs = this.permit.agyData
    if (dirs) {
      const privateDir = (path: string) => isAbsolute(path) && resolve(path) === path &&
        path !== this.permit.home && !isAbsolute(relative(this.permit.home,path)) && !relative(this.permit.home, path).startsWith('..')
      if (!privateDir(dirs.appDataDir) || !privateDir(dirs.geminiDir) || dirs.appDataDir === dirs.geminiDir)
        throw new DriverError('ISOLATION_REQUIRED')
      // agy joins HOME / gemini-dir / app-data-dir. Absolute flags make
      // session/new fail with -32603 "must not be absolute" on macOS.
      const gemini = relative(this.permit.loginHome ?? this.permit.home, dirs.geminiDir)
      const data = relative(this.permit.home, dirs.appDataDir)
      if (!gemini || isAbsolute(gemini) || gemini.startsWith('..') || /[\\/]/.test(data)) throw new DriverError('ISOLATION_REQUIRED')
      args.push('--app-data-dir', data, '--gemini-dir', gemini)
    }
    return args
  }

  protected encode(body: Frame) { return { jsonrpc: '2.0', ...body } }
  protected valid(frame: Frame) { return frame.jsonrpc === '2.0' }

  protected async handshake(): Promise<Capability[]> {
    const hello = await this.rpc.request('initialize', {
      protocolVersion: 1, clientInfo: { name: 'yxin', version: '0.1.1' },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    })
    if (hello.protocolVersion !== 1) throw new DriverError('PROTOCOL_ERROR')
    const caps = object(hello.agentCapabilities)
    const sessions = object(caps.sessionCapabilities ?? {})
    this.canResume = !!sessions.resume && typeof sessions.resume === 'object' && !Array.isArray(sessions.resume)
    const result: Capability[] = ['stream', 'cancel', 'read', 'write']
    if (this.canResume || caps.loadSession === true) result.push('resume')
    if (this.permit.image && object(caps.promptCapabilities ?? {}).image === true) result.push('image')
    return result
  }

  protected async connect(resume: boolean) {
    const params: Frame = { cwd: this.permit.cwd, mcpServers: [] }
    let method = 'session/new'
    if (resume) {
      this.nativeId = this.permit.resume!.nativeId
      params.sessionId = this.nativeId
      method = this.canResume ? 'session/resume' : 'session/load'
      this.loading = !this.canResume
      if (this.loading && !this.permit.resume?.replaySha256) throw new DriverError('STALE_GENERATION')
    }
    const result = await this.rpc.request(method, params)
    // Offered authMethods do not attest a plan. Reject an explicit API
    // backend, never select one and keep billingSource unknown after ACP.
    const selected = result.authMethodId ?? result.authMethod
    if (selected && /api[-_ ]?key|agent[-_ ]?platform|vertex/i.test(JSON.stringify(selected)))
      throw new DriverError('BILLING_DENIED')
    if (this.loading) {
      this.loading = false
      if (this.replay.digest('hex') !== this.permit.resume?.replaySha256)
        throw new DriverError('STALE_GENERATION')
    }
    const id = resume ? result.sessionId ?? this.nativeId : result.sessionId
    if (typeof id !== 'string' || !id || resume && id !== this.nativeId)
      throw new DriverError('PROTOCOL_ERROR')
    if (this.endpoint.model !== 'default') {
      this.checkStarting()
      const available = object(result.models).availableModels
      if (!Array.isArray(available) || !available.some(model => object(model).modelId === this.endpoint.model))
        throw new DriverError('DRIVER_UNAVAILABLE')
      await this.rpc.request('session/set_model', { sessionId: id, modelId: this.endpoint.model })
    }
    if (this.capabilities.includes('image')) {
      const selectedModel = this.endpoint.model === 'default' ? object(result.models ?? {}).currentModelId : this.endpoint.model
      this.verifiedImage = !!selectedModel && this.permit.image!.model === selectedModel
    }
    return id
  }

  private verifiedImage?: boolean
  override get capabilities() {
    return this.verifiedImage === false ? super.capabilities.filter(cap => cap !== 'image') : super.capabilities
  }

  protected async submit(text: string) {
    if (this.images.length && !this.verifiedImage) throw new DriverError('ATTACHMENT_UNSUPPORTED')
    // ACP replies to the prompt only at the end of the turn. The first live
    // update (or the final response) is the receipt, never the stdin write.
    const params = {
      sessionId: this.nativeId, prompt: [{ type: 'text', text },
        ...this.images.map(data => ({ type: 'image', mimeType: 'image/png', data: data.toString('base64') }))],
    }
    this.beginDelivery(this.rpc.preview('session/prompt', params))
    void this.rpc.request('session/prompt', params).then(({ stopReason }) => {
      if (stopReason === 'end_turn') this.finish('succeeded')
      else if (stopReason === 'cancelled') this.finish('cancelled')
      else this.fail(new DriverError('RUN_FAILED'))
    }).catch(error => this.fail(error))
  }

  protected async interrupt() {
    if (!this.done && this.sent)
      await this.rpc.write({ method: 'session/cancel', params: { sessionId: this.nativeId } })
  }

  protected handle(frame: Frame): void | Promise<void> {
    const { method, id } = frame
    if (id !== undefined) {
      if (method === 'session/request_permission')
        return this.rpc.write({ id, result: { outcome: { outcome: 'cancelled' } } })
      return this.rpc.deny(id)
    }
    if (method !== 'session/update') return
    const params = object(frame.params)
    if (params.sessionId !== this.nativeId) return
    const update = object(params.update)
    if (this.loading) {
      // Pin a digest of ordered updates supplied by the host. No historical
      // text, tool requests or completion events may escape as live output.
      this.replay.update(JSON.stringify(update) + '\n')
      return
    }
    if (typeof update.toolCallId === 'string' &&
      (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
      this.run.backgroundJob(update.toolCallId, !['completed', 'failed', 'cancelled'].includes(String(update.status)))
    }
    if (!this.sent || this.done) return
    this.acknowledge()
    if (update.sessionUpdate === 'agent_message_chunk') {
      const content = object(update.content)
      if (content.type === 'text' && typeof content.text === 'string')
        this.update({ kind: 'delta', text: content.text }, update.eventId)
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const key = update.toolCallId ?? randomUUID()
      if (update.kind === 'read' && typeof key === 'string') this.reads.add(key)
      const inspect = typeof key === 'string' && this.reads.has(key) && (!update.kind || update.kind === 'read')
      this.step(key, !inspect ? 'denied' : update.status === 'completed' ? 'done' :
        ['failed', 'cancelled'].includes(String(update.status)) ? 'failed' : 'running', inspect ? 'inspect' : 'restricted')
      if (Array.isArray(update.content) && update.content.some(entry => object(entry).type === 'diff'))
        this.step(key, 'denied', 'restricted', 'diff')
    }
  }
}
