import { ErrorCode, type Accepted, type ApiV3, type DeleteReview, type MenuAction, type EndpointViewV3,
  type AttachmentTicket, type Engine, type EndpointHealth, type Result } from '@shared/contracts'
import { DriverError } from './drivers'
import { LocalEngines, type EngineHost } from './drivers/local'
import { request } from './ipc/requests'
import { phase3Stubs } from './ipc/phase3'
import { createApiEndpoints } from './api-endpoints'
import { validateBase, probeMetadata } from './api-transport'
import { createHistory, type ApiAdmission } from './conversations'
import { CredentialVault } from './credentials'
import { createOnboarding, type DetectCli } from './onboarding'
import { createDetectCli } from './platform'
import { failure } from './ipc/services'
import type { StopWindow } from './runner/review'
import type { RollbackWindow } from './security'
import type { Disclosure } from './attachments'
import { type DirectoryPort, WorkspaceAccess } from './ipc/workspaces'
import { DispatchQueue, type DispatchWindow, type ExecutionOptions } from './runner/dispatch'
import { authorized, check, fail, parse, result, YxinData, type WindowPorts } from './storage'

export interface NativeWindow extends DirectoryPort, Pick<DispatchWindow, 'approval'>,
  Pick<WindowPorts, 'decoder' | 'attachmentDecoder'> {
  confirmDelete?(review: DeleteReview, label: string): Promise<boolean>
  confirmService?(from: EndpointViewV3 | null, to: EndpointViewV3): Promise<boolean>
  confirmApi?(scope: Parameters<ApiAdmission['review']>[0]): Promise<boolean>
  confirmEvidence?(name: string, base: string, files: { path: string; sha256: string }[]): Promise<boolean>
  pickImage: NonNullable<WindowPorts['pickImage']>
  pickAttachment: NonNullable<WindowPorts['pickAttachment']>
  saveAttachment: NonNullable<WindowPorts['saveAttachment']>
  confirmAttachments(scope: Disclosure & { services: string[] }): Promise<boolean>
  disclose: NonNullable<DispatchWindow['disclose']>
  confirmRollback: RollbackWindow['confirmRollback']
  confirmStop: StopWindow['confirmStop']
}

export class AppRuntime {
  readonly data: YxinData
  readonly vault: CredentialVault
  private readonly detect: DetectCli
  private readonly access: WorkspaceAccess
  private readonly queue: DispatchQueue
  private readonly host: EngineHost
  private readonly windows = new Set<() => void>()
  private readonly checked = new Map<string, EndpointHealth>()
  private readonly checks = new Map<string, Promise<EndpointHealth>>()
  private closing?: Promise<void>
  private nextEpoch = 0

  constructor(root: string, options: ExecutionOptions & {
    host?: EngineHost; vault?: (store: YxinData['store']) => CredentialVault; detectCli?: DetectCli
  } = {}) {
    this.data = new YxinData(root)
    const { store, endpoints } = this.data
    this.vault = options.vault?.(store) ?? new CredentialVault(store, undefined)
    this.detect = options.detectCli ?? createDetectCli(() => store.all<{ id: string }>(
      "SELECT id FROM endpoints WHERE provider IN ('codex','antigravity','claude-code') AND model='default'")
      .map(e => endpoints.endpoint(e.id)))
    this.host = options.host ?? new LocalEngines(this.data.store.root)
    this.access = new WorkspaceAccess(this.data)
    this.queue = new DispatchQueue(this.data, this.access, this.host, {
      ...options, step: (key, step) => {
        this.data.store.tx(() => this.data.trace.recordInTransaction(key, step))
        options.step?.(key, step)
      },
    })
  }

  private fresh(h: EndpointHealth) {
    const now = Date.now()
    const endpoint = this.data.endpoints.endpoint(h.endpointId)
    const scope = this.host.loginScope?.(endpoint.provider as Engine) ?? null
    return endpoint.configRev === h.configRev && this.data.endpoints.matchesScope(h.endpointId, h.configRev, scope) &&
      h.checkedAt !== null && h.checkedAt <= now && now - h.checkedAt < this.host.health.ttlMs &&
      this.checked.get(h.endpointId)?.checkedAt === h.checkedAt
  }

  private async checkEndpoint(id: string, rev: number, live: () => boolean) {
    const store = this.data.endpoints
    const previous = store.endpoint(id)
    const path = this.host.resolve(previous.provider as Engine)
    const scope = () => this.host.loginScope?.(previous.provider as Engine) ?? null
    const endpoint = await store.configure(id, rev, path, false, scope())
    authorized(live())
    this.host.health.invalidate(id)
    this.checked.delete(id)
    try {
      const h = await this.host.health.probe(endpoint)
      authorized(live())
      if (!store.matchesScope(id, endpoint.configRev, scope())) {
        this.host.health.invalidate(id)
        await store.configure(id, endpoint.configRev, path, true, scope())
        fail(ErrorCode.REV_CONFLICT, '登录状态已变化，请重新检测。')
      }
      if (!path) h.cli = 'missing'
      const saved = await store.record(h)
      this.checked.set(id, saved)
      if (saved.probeIssue === 'timeout') fail(ErrorCode.PROBE_TIMEOUT, '检测超时，请重试。')
      return saved
    } catch (error) {
      if (error instanceof DriverError) fail(error.code, error.message)
      throw error
    }
  }

  window(port: NativeWindow) {
    let closed = false
    const live = () => !closed && !this.closing
    const epoch = ++this.nextEpoch
    let activeChat: string | null = null
    const gesture = () => live() && port.gesture()
    const guarded = <I, T>(fn: (input: I) => Promise<Result<T>>) => async (input: I): Promise<Result<T>> =>
      gesture() ? fn(input) : failure(ErrorCode.UNAUTHORIZED, '请重新点击操作。')
    const directories = this.access.window(port, live, () => this.queue.blockedKeys())
    const engine = this.queue.window({
      live, gesture, epoch: String(epoch), visible: id => live() && activeChat === id,
      confirmRollback: review => port.confirmRollback(review),
      confirmStop: review => port.confirmStop(review),
    })
    const s = this.data.store
    const controller = new AbortController()
    const cliFresh = (h: EndpointHealth) => this.fresh(h)
    const doc = { localUser: s.localUser, live, gesture, signal: controller.signal, epoch: () => epoch, cliFresh }
    const { documents, endpoints } = this.data
    const o = createOnboarding(s, documents, doc, this.detect, id => {
      const h = this.checked.get(id)
      return h && this.fresh(h) ? h : undefined
    })
    const a = createApiEndpoints(s, endpoints, this.vault, {
      ...doc, validateBase, probeMetadata,
      confirmDelete: async review => {
        const target = a.list().find(e => e.id === review.endpointId)
        return !!target && await port.confirmDelete?.(review, target.label) === true
      },
    })
    // A receipt returned by a duplicate clientMsgId has no new authority.
    const grants = new WeakMap<Accepted, () => boolean>()
    const win = this.data.window({
      admission: {
        readyApi: a.readyApi,
        review: async scope => {
          if (!scope.files.length) authorized(gesture())
          const deadline = performance.now() + 60_000
          authorized(await port.confirmApi?.(scope))
          return () => live() && performance.now() < deadline
        },
        committed: (accepted, grant) => grants.set(accepted, grant),
      },
      phase2: true, verifyStop: engine.run.verifyStop, visible: live, epoch: () => epoch, activeChat: () => activeChat,
      pickAttachment: kind => { authorized(gesture()); return port.pickAttachment(kind) },
      saveAttachment: name => { authorized(gesture()); return port.saveAttachment(name) },
      ...(port.attachmentDecoder ? { attachmentDecoder: port.attachmentDecoder } : {}),
      confirmAttachments: scope => {
        authorized(live())
        const services = scope.targets.map(t => {
          const provider = this.data.endpoints.endpoint(t.endpointId).provider as Engine
          return { codex: 'Codex', antigravity: 'Antigravity', 'claude-code': 'Claude Code' }[provider]
        })
        return port.confirmAttachments({ ...scope, services })
      },
      redeem: directories.redeem, pickImage: () => {
        authorized(live() && port.gesture())
        return port.pickImage()
      }, ...(port.decoder ? { decoder: port.decoder } : {}),
      // Admission only. Disclosure under the lease and native review of the
      // exact candidates after shutdown are separate, mandatory decisions.
      confirmPatch: async scope => {
        authorized(live())
        for (const file of scope.files) {
          if (file.op === 'create') this.access.checkCreate(scope.workspaceId, file.path)
        }
        return true
      },
      checkDispatch: (chat, targets, write) => {
        if (chat.workspaceId) check(!s.get("SELECT 1 FROM root_locks WHERE workspace_id=? AND lock_state='blocked'",
          chat.workspaceId), ErrorCode.LOCK_CONFLICT, '该目录仍在核实中。')
        for (const { endpointId, configRev } of targets) {
          if (s.get("SELECT 1 FROM endpoints WHERE id=? AND provider='api'", endpointId)) {
            authorized(!write)
            a.readyApi(endpointId, configRev)
            continue
          }
          const h = this.checked.get(endpointId)
          check(h && this.fresh(h) && h.configRev === configRev && h.auth === 'verified' && h.protocol === 'ok' &&
            h.cli === 'present' && h.capabilities.includes(write ? 'write' : 'read'),
          ErrorCode.ENDPOINT_UNAVAILABLE, '请先检测本机服务。')
        }
      },
    })
    const history = new Set<string>()
    const h = createHistory(s, documents, endpoints, {
      ...doc, state: o.state, list: a.list, visible: live,
      selectChat: id => { history.clear(); activeChat = id; win.selectChat(id) },
      grantAvatar: id => history.add(id),
    })
    const listeners = new Set<(action: MenuAction) => void>()
    const menu = (action: MenuAction) => {
      if (!live()) return
      if (action === 'recheck-services') void o.recheck()
      for (const listener of listeners) listener(action)
    }
    const { app, window } = phase3Stubs()
    const api: ApiV3 = {
      onboarding: o.onboarding, window,
      app: { ...app, onMenuAction: listener => result(() => {
        authorized(live())
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }) },
      ...win.api, ...h, directory: directories.directory,
      diff: engine.diff, workspace: engine.workspace,
      announcement: { ...win.api.announcement, update: guarded(win.api.announcement.update) },
      groupFile: { ...win.api.groupFile, apply: guarded(win.api.groupFile.apply) },
      contacts: { ...win.api.contacts,
        apply: win.contacts.applyV3(doc, a.list, async (from, to) => await port.confirmService?.(from, to) === true),
        decideSuggestion: guarded(win.api.contacts.decideSuggestion),
        resolveMemoryConflict: guarded(win.api.contacts.resolveMemoryConflict) },
      endpoint: { ...a.endpoint, check: input => result(async () => {
        const { endpointId, configRev } = parse(request.check, input)
        authorized(live() && port.gesture(endpointId))
        const key = endpointId + ':' + configRev
        const task = this.checks.get(key) ?? this.checkEndpoint(endpointId, configRev, live)
        this.checks.set(key, task)
        try {
          const health = await task
          authorized(live())
          return health
        } finally {
          if (this.checks.get(key) === task) this.checks.delete(key)
        }
      }) },
      message: { send: async input => {
        // A combined patch + attachment turn consumes exactly one gesture.
        const res = await (input.write || input.attachments?.length
          ? guarded(win.api.message.send) : win.api.message.send)(input)
        if (res.ok) {
          const grant = grants.get(res.data)
          grants.delete(res.data)
          const apiLease = (runId: string) => !!grant?.() && res.data.targets.some(t => t.runId === runId)
          this.queue.enqueue(res.data, { live, epoch: String(epoch),
            api: { live, apiLease, withChatTarget: a.withChatTarget, readyApi: a.readyApi,
              confirm: async (name, base, files) => await port.confirmEvidence?.(name, base, files) === true },
            disclose: review => port.disclose(review),
            approval: (name, path, trigger) => port.approval(name, path, trigger),
          })
        }
        return res
      } },
    }
    const dispose = () => {
      closed = true
      controller.abort()
      listeners.clear()
      activeChat = null
      directories.dispose()
      win.dispose()
      this.windows.delete(dispose)
    }
    this.windows.add(dispose)
    return { api, dispose, menu, onReady: o.onReady,
      resolveAttachment: (ticket: AttachmentTicket) => live() ? win.resolveAttachment(ticket) : null,
      resolveAvatar: (id: string) => live() ? win.avatars.resolve(id, history.has(id)) : null }
  }

  dispose() {
    return this.closing ??= this.shutdown()
  }

  private async shutdown() {
    for (const dispose of this.windows) dispose()
    await Promise.all([this.queue.dispose(), this.host.dispose(), Promise.allSettled(this.checks.values())])
    await this.data.close()
  }
}
