import { deliverApi, type ApiDispatch } from './api'
import { randomUUID } from 'node:crypto'
import { StopReviewService, type StopWindow } from './review'
import { attachmentReader, projected, targets } from './inputs'
import { modified, scopeHash, parseProposal, preflight, preserved, RollbackService, type RollbackWindow,
  advance, logChange } from '../security'
import { ErrorCode, type Accepted, type CodeVersion, type Engine, type RunState,
  type Workspace, type PathRequest, type ToolCall } from '@shared/contracts'
import { guard, recordOutcome, type Ticket, type WriteTicket } from '../conversations/leases'
import type { Delivery } from '../conversations/ledger'
import { currentRun, finish, progress } from '../conversations/run-state'
import { driverPrompt, DriverError, type DriverEvent } from '../drivers'
import type { EngineHost } from '../drivers/local'
import { WorkspaceAccess } from '../ipc/workspaces'
import type { TokenBudget } from '../router/context'
import { ApprovalGate, RestrictedWriteApplier, WritePolicyGate, type NativeApprovalPrompter } from '../security'
import { authorized, check, DataError, type YxinData } from '../storage'
import { changedPaths, externalChanges, relativeParts, WorkspaceError, WorkspaceLockManager, WorkspaceSnapshotService,
  type Baseline, type Lease, type LeaseAuthority } from '../workspace'
import { ManagedRunSupervisor, type ExitAudit, type RunKey, type Timeouts } from './index'
import { ExitProofs } from './recovery'

export interface ExecutionOptions {
  step?: (key: RunKey, step: Pick<ToolCall, 'action' | 'state' | 'fileCount' | 'source'> & { callKey: string }) => void
  budget?: TokenBudget
  timeouts?: Timeouts
  // Trusted host-only evidence, never IPC.
  backgroundStopped?: (audit: ExitAudit) => boolean | Promise<boolean>
  report?: (key: RunKey, state: RunState, audit: ExitAudit) => void
}

export interface Trigger {
  title: string
  contactId: string
  inputId: string
  msgSeq: number
  text: string
}

export interface DispatchWindow {
  api?: ApiDispatch
  epoch?: string
  disclose?(input: Trigger & { name: string; files: PathRequest[]; dirty: string[]; provider: Engine; displayPath: string }): Promise<boolean>
  live(): boolean
  approval(name: string, directory: string, trigger: Trigger): NativeApprovalPrompter
}

type Project = { workspace: Workspace; lease: Lease; base: Baseline; evidence: CodeVersion }
type Batch = { accepted: Accepted; window: DispatchWindow }
type Active = { supervisor: ManagedRunSupervisor; dispose: () => void }
const terminal = (state: RunState) => ['failed', 'succeeded', 'cancelled'].includes(state)

// No provider tokenizer is bundled. Use UTF-8 bytes as a conservative upper
// bound on tokens over the exact driver projection, including JSON escaping.
const budget: TokenBudget = { window: 32_768, outputReserve: 4096, toolOverhead: 0,
  safetyMargin: 4096, fixedHistory: 1024, countTokens: text => Buffer.byteLength(text), serialize: driverPrompt }

function codeOf(error: unknown) {
  return error instanceof DataError ? error.detail.code :
    error instanceof WorkspaceError || error instanceof DriverError ? error.code : ErrorCode.RUN_FAILED
}

export class DispatchQueue {
  private readonly locks: WorkspaceLockManager
  private readonly snapshots: WorkspaceSnapshotService
  private readonly proofs: ExitProofs
  private retry?: NodeJS.Timeout
  private readonly active = new Map<string, Active>()
  private readonly streams = new Map<string, AbortController>()
  private readonly pending = new Map<string, Batch>()
  private readonly tasks = new Set<Promise<void>>()
  private readonly detach: () => void
  private pumping = false
  private dirty = false
  private closing = false

  constructor(private readonly data: YxinData, private readonly access: WorkspaceAccess,
    private readonly host: EngineHost, private readonly options: ExecutionOptions) {
    const s = data.store
    this.snapshots = new WorkspaceSnapshotService(access.grants)
    this.proofs = new ExitProofs(data, access, this.snapshots)
    this.proofs.recoverChanges()
    const authority: LeaseAuthority = {
      hold: ticket => {
        ticket.root.exclude(this.blockedKeys())
        const row = s.one<{ fence: number }>(`SELECT l.fence FROM leases l JOIN workspaces w ON w.id=l.workspace_id
          JOIN runs r ON r.id=l.run_id WHERE l.run_id=? AND r.generation=? AND l.mode=? AND w.physical_key=?
          AND r.fence=l.fence AND l.status='held' AND r.state='starting'`,
        ticket.runId, ticket.generation, ticket.mode, ticket.root.physicalKey)
        return row.fence
      },
      current: lease => !!s.get(`SELECT 1 FROM leases l JOIN runs r ON r.id=l.run_id
        WHERE l.run_id=? AND l.fence=? AND r.generation=? AND l.status='held' AND r.state='running'`,
      lease.runId, lease.fence, lease.generation),
      block: lease => s.tx(() => {
        const r = currentRun(s, lease.runId, lease.generation)
        s.changeLock(r.workspaceId, () =>
          s.run("UPDATE leases SET status='blocked',rev=rev+1 WHERE run_id=? AND fence=? AND status='held'",
            r.id, lease.fence))
      }),
      released: lease => !!s.get("SELECT 1 FROM leases WHERE run_id=? AND fence=? AND status='released'",
        lease.runId, lease.fence),
    }
    // YxinData.recover already blocked uncertain deliveries. Never adopt a
    // previous process's ready tickets, even when another message is sent.
    s.tx(() => {
      for (const row of data.ledger.pending()) {
        const r = currentRun(s, row.runId, row.generation)
        // Startup only, before acquiring new leases. A read-only API call
        // owns just an in-process HTTP socket, which cannot survive the
        // previous app instance. Never apply this to a CLI or a write.
        if (r.state === 'reconciling' && r.error === ErrorCode.DELIVERY_UNKNOWN &&
            row.stage === 'unknown' && s.get(`SELECT 1 FROM runs a JOIN dispatches d ON d.id=a.dispatch_id
              JOIN sessions t ON t.id=a.session_id JOIN endpoints e ON e.id=t.endpoint_id
              JOIN outbox o ON o.run_id=a.id WHERE a.id=? AND d.id=? AND d.mode='read'
              AND t.native_id IS NULL AND e.provider='api' AND o.receipt IS NULL`, r.id, r.dispatchId)) {
          data.ledger.settleInTransaction(row, 'failed', ErrorCode.DELIVERY_UNKNOWN)
          continue
        }
        if (r.state === 'queued') finish(s, r, 'cancelled', null)
        else if (r.state === 'reconciling' && r.error === ErrorCode.STOP_UNVERIFIED)
          progress(s, r, 'stop_unverified', ErrorCode.STOP_UNVERIFIED)
      }
    })
    const recovered = s.all<Lease & { workspaceId: string }>(`SELECT l.run_id,r.generation,l.workspace_id,l.mode,l.fence
      FROM leases l JOIN runs r ON r.id=l.run_id WHERE l.status='blocked'`).flatMap(row => {
      try {
        const { identity: root } = access.bound(row.workspaceId)
        return [{ root, lease: { ...row, owner: s.localUser, rootKey: root.physicalKey,
          state: 'blocked' as const, heartbeat: 0 } }]
      } catch { return [] } // The DB block remains authoritative even if the directory vanished.
    })
    this.locks = new WorkspaceLockManager(authority, recovered)
    const pending = new Map(data.ledger.pending()
      .filter(key => key.state === 'reconciling').map(key => [key.runId, key]))
    const verify = (delay: number) => {
      if (this.closing) return
      for (const [id, key] of pending) {
        try {
          if (!this.proofs.recover(key)) continue
          pending.delete(id)
          const previous = recovered.find(item => item.lease.runId === id)
          if (previous) this.locks.release(previous.lease)
        } catch { /* Missing or changed evidence keeps the block in SQLite. */ }
      }
      if (pending.size) this.retry = setTimeout(() => verify(Math.min(30_000, delay * 2)), delay).unref()
    }
    verify(1000)
    this.detach = data.onStop(key => {
      const active = this.active.get(key.runId)
      if (this.streams.has(key.runId)) this.streams.get(key.runId)!.abort()
      else if (active) void active.supervisor.cancelRun(key.runId, key.generation)
      else this.locks.withdraw(key)
    })
  }

  blockedKeys() {
    const keys = this.access.blockedKeys()
    for (const row of this.data.store.all<{ physicalKey: string }>(`SELECT physical_key FROM workspaces w
      JOIN root_locks l ON w.id=l.workspace_id WHERE l.lock_state='blocked'
      OR EXISTS(SELECT 1 FROM rollbacks WHERE workspace_id=w.id AND stage IN ('checking','prepared','applying'))`))
      keys.add(row.physicalKey)
    return keys
  }

  window(port: StopWindow & RollbackWindow) {
    const stop = new StopReviewService(this.data.store, this.snapshots, this.locks, port, {
      active: id => this.active.get(id)?.supervisor,
      released: key => {
        const item = this.active.get(key.runId)
        item?.supervisor.reviewed()
        this.active.delete(key.runId)
        item?.dispose()
        this.wake()
      },
    })
    const rollback = new RollbackService(this.data.store, this.access.grants, this.locks, port, () => this.wake())
    return { run: stop.run, workspace: stop.workspace, diff: rollback.diff }
  }

  enqueue(accepted: Accepted, window: DispatchWindow) {
    if (this.closing || !accepted.targets.length || this.pending.has(accepted.inputId)) return
    this.pending.set(accepted.inputId, { accepted, window })
    this.wake()
  }

  private wake() {
    if (this.closing) return
    this.dirty = true
    if (!this.pumping) {
      this.pumping = true
      this.track(this.pump())
    }
  }

  private track(task: Promise<void>) {
    this.tasks.add(task)
    const done = () => { this.tasks.delete(task) }
    void task.then(done, done)
  }

  private async pump() {
    try {
      while (this.dirty && !this.closing) {
        this.dirty = false
        for (const [id, batch] of this.pending) {
          if (this.closing) break
          try {
            const tickets = await this.data.ledger.claim(id, batch.window.api?.apiLease)
            this.pending.delete(id)
            if (tickets.length) this.track(this.startBatch(tickets, id, batch.window))
          } catch (error) {
            if (codeOf(error) === ErrorCode.LOCK_CONFLICT && !this.blocked(id)) continue
            this.pending.delete(id)
            for (const key of batch.accepted.targets) this.reject(key, codeOf(error))
          }
        }
      }
    } finally { this.pumping = false }
  }

  private blocked(id: string) {
    return !!this.data.store.get(`SELECT 1 FROM dispatches d JOIN root_locks l ON l.workspace_id=d.workspace_id
      WHERE d.input_id=? AND l.lock_state='blocked'`, id)
  }

  private reject(key: RunKey, error: ErrorCode) {
    const s = this.data.store
    s.tx(() => {
      const r = currentRun(s, key.runId, key.generation)
      if (r.state === 'stopping') finish(s, r, 'cancelled', null)
      else if (r.state === 'queued' || r.state === 'starting') finish(s, r, 'failed', error)
    })
    this.wake()
  }

  private async startBatch(tickets: Ticket[], id: string, window: DispatchWindow) {
    const leases = new Map<string, Lease>()
    const s = this.data.store
    try {
      const workspaceId = tickets[0]!.workspaceId
      let shared: Omit<Project, 'lease'> | undefined
      if (workspaceId) {
        const { workspace, identity } = this.access.bound(workspaceId)
        for (const ticket of tickets) {
          const lease = await this.locks.acquire({ ...ticket, root: identity, owner: s.localUser })
          leases.set(ticket.runId, lease)
        }
        const base = this.snapshots.capture(workspace)
        // A path is a disclosure request only when the entire human turn
        // is one allowlisted source-reading command. No prose, history,
        // code blocks, multiple text parts, negation or quoted instructions.
        const pinned = s.get('SELECT 1 FROM quote_snapshots WHERE message_id=?', id)
        const parts = s.all<{ kind: string; text: string }>(
          "SELECT kind,text FROM message_parts WHERE message_id=? AND kind!='mention' ORDER BY pos", id)
        const path = !pinned && parts.length === 1 && parts[0]?.kind === 'text'
          ? /^(?:读|读取|read) +((?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:tsx?|jsx?|css|html|py|rs|go|java|cpp|c|h|swift))$/u
            .exec(parts[0].text.trim())?.[1] : undefined
        const paths = path && base.files.some(f => f.path === path && f.sha256) ? [path] : []
        const files = targets(s, tickets[0]!)
        if (files) {
          authorized(tickets.length === 1 && tickets[0]!.mode === 'write')
          preflight(s, identity, base, files.map(f => f.path))
        }
        shared = { workspace, base, evidence: this.snapshots.evidence(workspace, base, files ? modified(files) : paths) }
        for (const ticket of tickets) {
          if (s.get('SELECT 1 FROM run_contexts WHERE run_id=?', ticket.runId))
            await this.data.diffs.bindBaseline(ticket, base.fingerprint)
        }
      }
      for (const ticket of tickets) {
        const project = shared && { ...shared, lease: leases.get(ticket.runId)! }
        this.track(this.start(ticket, window, project))
      }
    } catch (error) {
      for (const ticket of tickets) {
        this.reject(ticket, codeOf(error))
        const lease = leases.get(ticket.runId)
        if (lease) this.locks.release(lease)
      }
    }
  }

  private async start(ticket: Ticket, window: DispatchWindow, project?: Project) {
    const { store: s, ledger } = this.data
    const { runId, generation } = ticket
    let supervisor: ManagedRunSupervisor | undefined
    let disposed = false
    let box: ReturnType<EngineHost['isolate']> | undefined
    const cleanup = () => {
      if (disposed) return
      disposed = true
      this.active.delete(runId)
      if (project) this.locks.release(project.lease)
      box?.dispose()
      this.wake()
    }
    try {
      const { d, session } = guard(s, ticket, 'starting', window.api?.apiLease)
      authorized(!this.closing && window.live())
      if (s.get("SELECT 1 FROM endpoints WHERE id=? AND provider='api'", session.endpointId)) {
        authorized(window.api)
        const cancel = new AbortController()
        this.streams.set(runId, cancel)
        try {
          await deliverApi(this.data, ticket, window.api, cancel, { ...budget, ...this.options.budget },
            project?.evidence ?? null, () => {
              authorized(!this.closing && window.live())
              if (!project) return
              this.access.bound(project.workspace.id).identity.exclude(this.blockedKeys())
              check(this.snapshots.unchanged(project.workspace, project.base), ErrorCode.BASE_CHANGED)
            })
        } finally { this.streams.delete(runId) }
        if (project && currentRun(s, runId, generation).state === 'reconciling') {
          this.locks.block(project.lease)
          this.wake()
        } else cleanup()
        return
      }
      const endpoint = this.data.endpoints.endpoint(session.endpointId)
      box = this.host.isolate(endpoint, project?.workspace.canonicalPath)
      const { permit } = box
      let error: ErrorCode | null = null
      let candidate = ''
      const files = targets(s, ticket)
      let response: 'proposal' | 'singleText' = 'proposal'
      const readAttachment = attachmentReader(s, ticket, d.inputId)
      const step = (action: ToolCall['action'], state: ToolCall['state']) => this.options.step?.(ticket, {
        source: 'host', action, state, callKey: 'host-' + action, fileCount: files?.length ?? null,
      })
      const trigger = s.one<{ title: string; msgSeq: number }>(`SELECT c.title,m.msg_seq FROM messages m
        JOIN conversations c ON c.id=m.chat_id WHERE m.id=?`, d.inputId)
      const text = s.all<{ text: string }>(`SELECT text FROM message_parts
        WHERE message_id=? AND kind!='mention' ORDER BY pos`, d.inputId).map(part => part.text).join(' ')
      const triggerInfo = { ...trigger, contactId: d.contactId, inputId: d.inputId, text }
      const { authorName } = s.one<{ authorName: string }>('SELECT author_name FROM messages WHERE id=?', d.replyId)
      if (files) {
        authorized(project && window.epoch && d.createPath === ':patch:v3:' && window.live())
        const dirty = project.base.git?.dirty ?? []
        const expires = performance.now() + 60000
        authorized(await window.disclose?.({ ...triggerInfo, name: authorName, files: structuredClone(files),
          provider: endpoint.provider as Engine, displayPath: project.workspace.displayPath,
          dirty: files.map(f => f.path).filter(path => dirty.includes(path)) }) === true &&
          window.live() && performance.now() < expires)
        guard(s, ticket, 'starting')
        check(this.snapshots.unchanged(project.workspace, project.base), ErrorCode.BASE_CHANGED)
      }
      const approvals = new ApprovalGate(new WritePolicyGate(this.snapshots, scope => {
        if (this.closing || !window.live() || !supervisor?.allowsEffects || scope.runId !== runId ||
          scope.generation !== generation) return false
        if (ticket.workspaceId) this.access.bound(ticket.workspaceId).identity.exclude(this.blockedKeys())
        const link = guard(s, ticket, 'running')
        return link.d.createPath === scope.createPath && link.d.workspaceId === scope.workspace.id &&
          link.d.bindingRev === scope.workspace.bindingRev && link.session.endpointId === endpoint.id
      }), window.approval(authorName, project?.workspace.canonicalPath ?? '', triggerInfo))

      const publish = async () => {
        try {
          const audit = supervisor!.exitAudit
          this.proofs.save(audit, 'succeeded', null)
          authorized(project && d.mode === 'write' && d.createPath && ticket.fence && ticket.workspaceId)
          check(candidate.length, ErrorCode.RUN_FAILED)
          const scope = { runId, generation, workspace: project.workspace, baseline: project.base,
            providerCode: endpoint.provider as Engine, mode: d.mode, createPath: d.createPath }
          if (files) {
            const proposal = parseProposal(candidate, files, response)
            step('generate', 'done')
            step('review', 'running')
            const batch = { ...scope, patchId: randomUUID(), inputId: d.inputId, chatId: d.chatId, contactId: d.contactId,
              configRev: endpoint.configRev, endpointId: endpoint.id, owner: s.localUser, windowEpoch: window.epoch!,
              files, fence: ticket.fence }
            await new RestrictedWriteApplier(approvals, this.locks).applyBatch(s, batch, proposal, project.lease)
            step('review', 'done')
            s.tx(() => ledger.publishedInTransaction(ticket))
            return
          }
          const proposal = { operation: 'create' as const, relativePath: d.createPath, content: candidate }
          const token = await approvals.request(scope, proposal)
          // One serialized critical section. No transaction spans file I/O.
          await s.enqueue(() => new RestrictedWriteApplier(approvals, this.locks, {
            prepare: intent => s.tx(() => {
              const saved = ledger.intents.prepareInTransaction(ticket as WriteTicket, candidate, project.evidence)
              s.run('INSERT INTO publication_checks(run_id,baseline) VALUES(?,?)', runId, JSON.stringify(project.base))
              authorized(saved.baseVersionId === intent.baseVersionId && saved.path === intent.path &&
                saved.candidateSha256 === intent.candidateSha256 && ticket.fence === intent.fence)
            }),
            applied: publication => s.tx(() => {
              recordOutcome(s, ticket, publication.output)
              s.run('UPDATE publication_checks SET after_hash=?,external=? WHERE run_id=?',
                publication.fingerprint, JSON.stringify(publication.external), runId)
              if (publication.external.length) {
                error = ErrorCode.BASE_CHANGED
                progress(s, currentRun(s, runId, generation), 'reconciling', error)
              }
            }),
            abort: (_, stage) => s.tx(() => recordOutcome(s, ticket, stage)),
          }).apply(scope, proposal, token, project.lease))
        } catch (cause) { error = codeOf(cause); throw cause }
      }

      const commit = (key: RunKey, state: RunState, audit: ExitAudit) => {
        s.tx(() => {
          const r = currentRun(s, runId, generation)
          if (terminal(r.state)) return
          // Invalidate even a pre-approval checkpoint when the ledger has
          // already entered stopping via run.cancel.
          if (state === 'stopping' || state === 'stop_unverified' || state === 'reconciling') this.proofs.audit(audit)
          if (state === r.state) return
          if (state === 'running') ledger.acknowledgeInTransaction(key, 'acknowledged')
          else if (state === 'stopping' && r.state !== 'reconciling') progress(s, r, state)
          else if (state === 'stop_unverified') progress(s, r, state, ErrorCode.STOP_UNVERIFIED)
          else if (state === 'reconciling') {
            s.run("UPDATE outbox SET stage='unknown',rev=rev+1 WHERE run_id=? AND stage='sending'", runId)
            progress(s, r, state, audit.delivery === 'sending' ? ErrorCode.DELIVERY_UNKNOWN :
              error ?? r.error ?? ErrorCode.DELIVERY_UNKNOWN)
          } else if (state === 'succeeded' || state === 'failed' || state === 'cancelled') {
            if (r.state === 'starting' && state === 'cancelled') progress(s, r, 'stopping')
            if (r.state === 'stopping' && state === 'failed') progress(s, r, 'reconciling')
            ledger.settleInTransaction(key, state, state === 'failed' ? error ?? ErrorCode.RUN_FAILED : null)
          }
        })
        if (state === 'stop_unverified' || state === 'reconciling') {
          if (project) this.locks.block(project.lease)
          this.wake()
        }
        if (terminal(state)) cleanup()
        this.options.report?.(key, state, audit)
      }

      supervisor = new ManagedRunSupervisor({ runId, generation }, {
        updatedAudit: audit => this.proofs.audit(audit),
        seal: key => approvals.revoke(key), commit,
        ...(this.options.backgroundStopped ? { backgroundStopped: this.options.backgroundStopped } : {}),
        ...(d.mode === 'write' ? { publish } : {}),
        reconcile: (_, outcome, audit) => {
          this.proofs.save(audit, outcome, error)
          const intent = s.get<{ stage: string; path: string; candidateSha256: string }>(
            'SELECT stage,path,candidate_sha256 FROM write_intents WHERE run_id=?', runId)
          if (project) {
            if (files) {
              const card = s.get<{ id: string; stage: string; afterHash: string }>(
                'SELECT d.id,d.stage,p.after_hash FROM diff_summaries d LEFT JOIN publication_checks p USING(run_id) WHERE d.run_id=?', runId)
              if (!card || ['aborted','declined'].includes(card.stage)) return 'clean'
              if (card.stage === 'proposed' && outcome === 'cancelled') {
                s.tx(() => {
                  advance(s, card.id, 'proposed', 'declined')
                  logChange(s, card.id, null, 'declined')
                })
                return 'clean'
              }
              if (card.stage === 'applied') {
                try {
                  preserved(s, card.id)
                  if (this.snapshots.capture(project.workspace).fingerprint === card.afterHash) return 'applied'
                } catch { /* post-publication drift */ }
                s.tx(() => {
                  advance(s, card.id, 'applied', 'blocked')
                  logChange(s, card.id, null, 'blocked')
                })
              }
              error = ErrorCode.PUBLICATION_UNCERTAIN
              return 'conflict'
            }
            const after = this.snapshots.capture(project.workspace)
            if (intent && intent.stage !== 'aborted') {
              if (intent.stage === 'applied') {
                const external = externalChanges(project.base, after, intent.path)
                if (external.length) s.run("UPDATE publication_checks SET external=? WHERE run_id=? AND external='[]'",
                  JSON.stringify(external), runId)
                if (s.get("SELECT 1 FROM publication_checks WHERE run_id=? AND external!='[]'", runId)) {
                  error = ErrorCode.BASE_CHANGED
                  return 'conflict'
                }
              }
              const file = after.files.find(f => f.path === intent.path)
              if (file?.sha256 !== intent.candidateSha256 || intent.stage !== 'applied') return 'unknown'
              return 'applied'
            }
            if (changedPaths(project.base, after).length && outcome === 'succeeded' && d.mode === 'write')
              return 'unknown'
          }
          return 'clean'
        },
      }, this.options.timeouts)
      const run = supervisor
      this.active.set(runId, { supervisor, dispose: box.dispose })
      const emit = (event: DriverEvent) => {
        if (event.runId !== runId || event.generation !== generation || disposed) return
        if (event.kind === 'finished' && event.outcome === 'failed') error ??= new DriverError(event.status).code
        if (event.kind === 'session') {
          s.tx(() => s.run('UPDATE sessions SET native_id=?,rev=rev+1 WHERE id=? AND native_id IS NULL',
            event.nativeId, session.id))
        }
        if (!run.allowsEffects) return
        if (files && event.kind === 'accepted') step('generate', 'running')
        if (event.kind === 'tool' || event.kind === 'diff') {
          this.options.step?.(ticket, { source: 'driver', callKey: event.callKey, action: event.action,
            state: event.state, fileCount: event.fileCount })
          if (event.action === 'inspect' && event.kind === 'tool') return
          // No raw tool frame belongs to the v1 event union. Persist the
          // refusal as a failed run, never grant or relay a tool request.
          error = ErrorCode.UNAUTHORIZED
          void run.finish('failed')
        } else if (event.kind === 'delta') {
          if (files) {
            if (Buffer.byteLength(candidate) + Buffer.byteLength(event.text) > 1048576) {
              error = ErrorCode.PATCH_INVALID
              void run.finish('failed')
            } else candidate += event.text
            return
          }
          if (s.tx(() => ledger.appendInTransaction(ticket, event.text)) && d.mode === 'write') candidate += event.text
        }
      }
      const runner = this.host.create({ endpoint, health: this.host.health, supervisor, emit, readAttachment,
        authorize: () => {
          guard(s, ticket, 'starting')
          if (!this.data.endpoints.matchesScope(endpoint.id, endpoint.configRev,
            this.host.loginScope?.(endpoint.provider as Engine) ?? null)) return null
          if (project) this.access.bound(project.workspace.id).identity.exclude(this.blockedKeys())
          return !this.closing && window.live() ? permit : null
        } })
      const v2 = !!s.get('SELECT 1 FROM run_contexts WHERE run_id=?', runId)
      const image = permit.image
      await ledger.deliver(ticket, { supervised: true, runner,
        budget: { ...budget, ...this.options.budget,
          ...(image ? { imageTokens: () => image.tokensPerImage } : {}),
          serializeV2: (pack, bytes) => driverPrompt(projected(pack, s, ticket, project?.evidence),
            (_, index) => bytes[index]!),
        },
        ...(v2 ? { sendV2: async (pack, bytes, prompt) => {
          const input = projected(pack, s, ticket, project?.evidence)
          // Check the exact budgeted projection against the live, authorized
          // sources. The driver checks the sources once more after the handshake.
          authorized(bytes.every((value, i) => value.equals(readAttachment(input, i))) &&
            prompt === driverPrompt(input, readAttachment))
          if ('response' in input.policy) response = input.policy.response
          await runner.sendV2(input)
        } } satisfies Pick<Delivery, 'sendV2'> : {}),
        evidence: project?.evidence ?? null,
        authorize: async (_, code) => {
          if (this.closing || !window.live()) return false
          if (project) {
            if (!code || code.workspaceId !== project.workspace.id || code.bindingRev !== project.workspace.bindingRev)
              return false
            for (const file of code.files) relativeParts(file.path)
            if (d.mode === 'write' && !files) this.access.checkCreate(project.workspace.id, d.createPath!)
            if (files) check(this.snapshots.unchanged(project.workspace, project.base), ErrorCode.BASE_CHANGED)
            permit.project = { workspaceId: code.workspaceId, bindingRev: code.bindingRev,
              createPath: files ? null : d.createPath, codeVersionId: code.id,
              ...(files ? { scopeHash: scopeHash(files, project.evidence), evidenceId: project.evidence.id } : {}) }
          }
          return true
        } })
    } catch (error) {
      if (disposed) return
      if (supervisor && supervisor.state !== 'queued') await supervisor.finish('failed')
      else {
        this.reject(ticket, codeOf(error))
        cleanup()
      }
    }
  }

  async dispose() {
    this.closing = true
    for (const stream of this.streams.values()) stream.abort()
    clearTimeout(this.retry)
    await Promise.all([...this.active.values()].map(item => item.supervisor.dispose()))
    while (this.tasks.size) await Promise.allSettled([...this.tasks])
    for (const { accepted } of this.pending.values())
      for (const key of accepted.targets) this.reject(key, ErrorCode.UNAUTHORIZED)
    for (const item of this.active.values()) if (item.supervisor.exitAudit.backgroundStopped) item.dispose()
    this.detach()
  }
}
