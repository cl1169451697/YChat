import { nestedPaths } from '../../platform/paths'
import { owned } from '../../platform/files'
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ProtocolDriver, type Capability } from '../base'
import { DriverError } from '../errors'
import { object, type Frame } from '../transport'

export class CodexDriver extends ProtocolDriver {
  protected readonly engine = 'codex'
  private turnId = ''
  private interruptPending = false

  protected args() { return ['app-server', '--stdio', '--forced-login-method', 'chatgpt'] }
  protected encode(body: Frame) { return body }
  protected valid(frame: Frame) { return !('jsonrpc' in frame) }

  protected async handshake(): Promise<Capability[]> {
    const hello = await this.rpc.request('initialize', {
      clientInfo: { name: 'yxin', version: '0.1.0' }, capabilities: { experimentalApi: false },
    })
    if (typeof hello.userAgent !== 'string') throw new DriverError('PROTOCOL_ERROR')
    await this.rpc.write({ method: 'initialized' })
    this.checkStarting()
    const { account } = await this.rpc.request('account/read', { refreshToken: false })
    if (!account) throw new DriverError('AUTH_REQUIRED')
    if (object(account).type !== 'chatgpt') throw new DriverError('BILLING_DENIED')
    // A successful v2 initialization supports these core methods. 'write'
    // means candidate text only. The process never receives a project grant.
    const caps: Capability[] = ['stream', 'cancel', 'read', 'write', 'resume']
    const image = this.permit.image
    if (image?.copyDirectory) {
      let data: unknown
      try { data = (await this.rpc.request('model/list', {})).data }
      catch (error) {
        if (error instanceof DriverError && error.status === 'RUN_FAILED') return caps
        throw error
      }
      const models = Array.isArray(data) ? data.map(object).filter(m => this.endpoint.model === 'default'
        ? m.isDefault === true : m.model === this.endpoint.model) : []
      const model = models[0]
      if (models.length === 1 && model && typeof model.model === 'string' &&
        (image.model === 'default' || model.model === image.model) &&
        Array.isArray(model.inputModalities) && model.inputModalities.includes('image')) {
        image.model = model.model
        caps.push('image')
      }
    }
    return caps
  }

  protected async connect(resume: boolean) {
    const params: Frame = { cwd: this.permit.cwd, sandbox: 'read-only', approvalPolicy: 'never',
      ephemeral: !resume,
      modelProvider: 'openai', ...(this.endpoint.model === 'default' ? {} : { model: this.endpoint.model }) }
    if (resume) params.threadId = this.permit.resume!.nativeId
    const response = await this.rpc.request(resume ? 'thread/resume' : 'thread/start', params)
    if (response.modelProvider && response.modelProvider !== 'openai') throw new DriverError('BILLING_DENIED')
    if (this.capabilities.includes('image') && response.model !== this.permit.image!.model)
      this.imageMismatch = true
    return object(response.thread).id as string
  }

  private imageMismatch = false

  protected async submit(text: string) {
    const images = this.images.map(bytes => {
      const dir = this.permit.image?.copyDirectory
      if (!dir || this.imageMismatch || realpathSync.native(dir) !== dir ||
          nestedPaths(dir,this.permit.home))
        throw new DriverError('ATTACHMENT_UNSUPPORTED')
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || !owned(dir,stat,0o077))
        throw new DriverError('ISOLATION_REQUIRED')
      const path = join(dir, randomUUID() + '.png')
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o400, flush: true })
      return { type: 'localImage', path }
    })
    const params = {
      threadId: this.nativeId, input: [{ type: 'text', text }, ...images],
      approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false },
    }
    this.beginDelivery(this.rpc.preview('turn/start', params))
    const result = await this.rpc.request('turn/start', params)
    const id = object(result.turn).id
    if (typeof id !== 'string' || !id || this.turnId && this.turnId !== id)
      throw new DriverError('PROTOCOL_ERROR')
    this.turnId = id
    this.acknowledge()
    if (this.interruptPending) await this.interrupt()
  }

  protected async interrupt() {
    if (this.done || !this.sent) return
    if (!this.turnId) { this.interruptPending = true; return }
    this.interruptPending = false
    await this.rpc.request('turn/interrupt', { threadId: this.nativeId, turnId: this.turnId })
  }

  protected handle(frame: Frame): void | Promise<void> {
    const { method, id } = frame
    if (id !== undefined) {
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval')
        return this.rpc.write({ id, result: { decision: 'decline' } })
      return this.rpc.deny(id)
    }
    const params = object(frame.params ?? {})
    if (method === 'account/updated' && params.authMode !== 'chatgpt')
      throw new DriverError(params.authMode ? 'BILLING_DENIED' : 'AUTH_REQUIRED')
    if (params.threadId === this.nativeId && (method === 'item/started' || method === 'item/completed')) {
      const item = object(params.item)
      if (typeof item.id === 'string' && (item.background === true || item.type === 'commandExecution' ||
        item.type === 'backgroundTask')) this.run.backgroundJob(item.id, method === 'item/started')
    }
    if (!this.sent || this.done || params.threadId !== this.nativeId) return
    const turn = params.turn ? object(params.turn) : null
    const turnId = turn?.id ?? params.turnId
    if (method === 'turn/started' && typeof turnId === 'string' && !this.turnId) {
      this.turnId = turnId
      this.acknowledge()
      if (this.interruptPending) void this.interrupt().catch(() => {})
      return
    }
    if (!this.turnId || turnId !== this.turnId) return
    switch (method) {
      case 'item/agentMessage/delta':
        if (typeof params.delta !== 'string') throw new DriverError('PROTOCOL_ERROR')
        this.update({ kind: 'delta', text: params.delta }, params.eventId)
        break
      case 'turn/diff/updated':
        this.step(this.turnId, 'denied', 'restricted', 'diff')
        break
      case 'item/started':
      case 'item/completed':
        if (['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch']
          .includes(String(object(params.item).type))) this.step(object(params.item).id ?? randomUUID(), 'denied')
        break
      case 'error':
        this.fail(params.error)
        break
      case 'turn/completed':
        if (turn?.status === 'completed') this.finish('succeeded')
        else if (turn?.status === 'interrupted' || turn?.status === 'cancelled') this.finish('cancelled')
        else this.fail(turn?.error)
    }
  }
}
