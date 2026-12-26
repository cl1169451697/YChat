import { stopTree } from '../platform/windows'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { RUN_TRANSITIONS, type RunState } from '@shared/contracts'
import { BackgroundTracker, marker } from './background'
import { DriverError } from '../drivers/errors'
import { checkedLaunch, type Launch } from '../drivers/process'

export type RunKey = Readonly<{ runId: string; generation: number }>
type Outcome = 'succeeded' | 'failed' | 'cancelled'
type Evidence = 'clean' | 'applied' | 'unknown' | 'conflict'
export type ExitAudit = RunKey & {
  pid: number | undefined; code: number | null; signal: NodeJS.Signals | null
  signals: NodeJS.Signals[]; timedOut: boolean; drained: boolean; spawnFailed: boolean
  signalledDescendants: number[]
  stopRequested: boolean
  backgroundStopped: boolean
  pendingJobs: number
  identities?: [number, string][]
  requested?: Outcome
  delivery: 'none' | 'sending' | 'acknowledged' | 'rejected'
}

// Main-process callbacks. Track A owns durable transitions, lease and intent records.
// commit must persist terminal + outbox + lease release atomically. A non-terminal
// stop_unverified MUST persist the block, including across a restart.
export interface Supervision {
  updatedAudit?(audit: ExitAudit): void
  seal(key: RunKey): void
  commit(key: RunKey, state: RunState, audit: ExitAudit): void
  // Trusted host-only proof of containment. Process scans alone can disprove
  // quiescence, but cannot certify a cancellation after spawn.
  backgroundStopped?(audit: ExitAudit): boolean | Promise<boolean>
  // Optional candidate approval + publication, once, while still running.
  // Errors after publication must be resolved against the durable intent.
  publish?(key: RunKey): Promise<void>
  // Check background jobs, workspace diff and durable write intent. Never resend.
  reconcile(key: RunKey, requested: Outcome, audit: ExitAudit): Evidence | Promise<Evidence>
}

export interface Timeouts {
  runMs?: number
  // Grace between a native terminal frame and a fully drained EOF exit.
  eofMs?: number
  interruptMs?: number
  termMs?: number
  killMs?: number
  recheckMs?: number
  reconcileMs?: number
}

function groupExists(pid: number): boolean {
  try { process.kill(-pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

const terminal = (state: RunState) => ['succeeded', 'failed', 'cancelled'].includes(state)

export class ManagedRunSupervisor {
  readonly key: RunKey
  private readonly audit: ExitAudit
  private current: RunState = 'queued'
  private child?: ChildProcessWithoutNullStreams
  private readonly background: BackgroundTracker
  private sample?: NodeJS.Timeout
  private alarm?: NodeJS.Timeout
  private retry?: NodeJS.Timeout
  private phase: Outcome | undefined
  private interrupt: () => Promise<void> = async () => {}
  private drain = Promise.resolve()
  private abandonRpc?: () => void
  private gone = false
  private sealed = false
  private nativeDone = false
  private probeComplete = false
  private settlement: Promise<RunState> | undefined
  private delay: number
  private closed = false
  private publicationAttempted = false
  private detached = false
  private readonly stopping = new AbortController()

  constructor(key: RunKey, private readonly port: Supervision, private readonly limits: Timeouts = {}) {
    this.key = Object.freeze({ ...key })
    this.background = new BackgroundTracker(this.key)
    this.audit = { ...key, stopRequested: false, backgroundStopped: false, pendingJobs: 0, pid: undefined, code: null, signal: null, timedOut: false,
      signals: [], signalledDescendants: [], drained: false, spawnFailed: false, delivery: 'none' }
    this.delay = limits.recheckMs ?? 1000
  }

  get state() { return this.current }
  get exitAudit(): ExitAudit {
    return { ...structuredClone(this.audit), identities: this.background.identities,
      pendingJobs: this.background.pendingJobs, ...(this.phase ? { requested: this.phase } : {}) }
  }
  get reviewable() { return this.sealed && this.current === 'stop_unverified' && this.needsManualProof }
  reviewed() {
    if (!this.reviewable) throw new DriverError('STALE_GENERATION')
    this.detached = true
    clearTimeout(this.retry)
    clearTimeout(this.alarm)
    clearInterval(this.sample)
  }
  get allowsEffects() { return this.current === 'running' && !this.sealed }

  private move(state: RunState) {
    const allowed: readonly RunState[] = RUN_TRANSITIONS[this.current]
    if (!allowed.includes(state)) throw new DriverError('STALE_GENERATION')
    this.port.commit(this.key, state, this.exitAudit)
    this.current = state
  }

  private seal() {
    if (this.sealed) return
    this.sealed = true
    this.stopping.abort()
    this.port.seal(this.key)
  }

  start(launch: Launch, interrupt: () => Promise<void>): ChildProcessWithoutNullStreams {
    if (this.current !== 'queued' || this.sealed) throw new DriverError('STALE_GENERATION')
    const { file, args, cwd, env } = checkedLaunch(launch)
    this.move('starting')
    this.interrupt = interrupt
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(file, args, { cwd, env: { ...env, YXIN_RUN_MARKER: marker(this.key) }, shell: false, detached: process.platform !== 'win32', windowsHide: true, stdio: 'pipe' })
    } catch {
      this.audit.spawnFailed = true
      this.seal()
      this.move('failed')
      throw new DriverError('DRIVER_UNAVAILABLE')
    }
    this.child = child
    this.audit.pid = child.pid
    const pid = child.pid
    if (pid) this.background.scan(pid, false)
    if (pid) this.sample = setInterval(() => this.background.scan(pid, false), process.platform === 'win32' ? 2500 : 300).unref()
    this.alarm = setTimeout(() => {
      this.audit.timedOut = true
      void this.cancelRun(this.key.runId, this.key.generation)
    }, this.limits.runMs ?? 120_000)
    child.once('error', () => {
      this.audit.spawnFailed = child.pid === undefined
      void this.finish('failed')
    })
    child.once('exit', (code, signal) => {
      clearInterval(this.sample)
      this.audit.code = code
      this.audit.signal = signal
      // A grandchild can retain the pipes after the leader has exited.
      setTimeout(() => { if (!this.phase) void this.finish('failed') }, 100).unref()
    })
    child.once('close', () => {
      this.closed = true
      void this.drain.then(() => {
        this.audit.drained = true
        if (this.current === 'stop_unverified') this.port.updatedAudit?.(this.exitAudit)
        if (!this.phase) void this.finish('failed')
      })
    })
    return child
  }

  observeDrain(drained: Promise<void>, abandonRpc: () => void) {
    this.drain = drained
    this.abandonRpc = abandonRpc
  }
  sending() {
    if (this.current !== 'starting' || this.sealed || this.audit.delivery !== 'none')
      throw new DriverError('STALE_GENERATION')
    this.audit.delivery = 'sending'
  }

  rejected() {
    if (this.audit.delivery === 'sending') this.audit.delivery = 'rejected'
  }

  backgroundJob(id: string, running: boolean) { this.background.job(id, running) }

  acknowledged() {
    if (this.current === 'starting' && !this.sealed) {
      this.audit.delivery = 'acknowledged'
      this.move('running')
    }
  }

  // Health checks finish normally after the handshake, without a turn,
  // receipt, interrupt or publication. They have a dedicated supervisor.
  completeProbe() {
    if (this.current !== 'starting' || this.audit.delivery !== 'none' || this.sealed || this.port.publish)
      throw new DriverError('STALE_GENERATION')
    this.probeComplete = true
    this.move('running')
    return this.finish('succeeded')
  }

  private requestStop() {
    if (this.audit.pid) {
      this.audit.stopRequested = true
      this.audit.backgroundStopped = false
    }
  }

  private stopped() {
    const pid = this.audit.pid
    if (!this.gone && pid && (process.platform === 'win32' ? this.closed : !groupExists(pid))) this.gone = true
    return (this.gone || this.audit.spawnFailed) && this.closed && this.audit.drained
  }

  private signal(signal: NodeJS.Signals) {
    const pid = this.audit.pid
    // Never address an unowned pid, or reuse a process group once observed gone.
    if (!pid || pid <= 1 || this.gone || this.stopped()) return
    if (this.gone) return
    try {
      this.requestStop()
      if (process.platform === 'win32') {
        if (signal !== 'SIGKILL' || this.child?.pid !== pid || this.child.exitCode !== null ||
            this.child.signalCode !== null || !stopTree(pid, this.background.birth(pid))) return
      } else process.kill(-pid, signal)
      this.audit.signals.push(signal)
    } catch { /* absence must still be proved independently */ }
  }

  private async wait(ms: number, native = false) {
    const deadline = performance.now() + ms
    while (!this.stopped() && !(native && this.nativeDone) && performance.now() < deadline)
      await sleep(Math.min(15, Math.max(1, deadline - performance.now())))
  }

  async cancelRun(runId: string, generation: number): Promise<RunState> {
    if (runId !== this.key.runId || generation !== this.key.generation)
      throw new DriverError('STALE_GENERATION')
    if (terminal(this.current) || this.current === 'stop_unverified' || this.current === 'reconciling')
      return this.current
    if (this.current !== 'stopping') {
      this.seal()
      if (this.current === 'queued') {
        this.move('cancelled')
        return this.current
      }
      this.requestStop()
      if (this.audit.pid) this.background.scan(this.audit.pid, false)
      this.phase = 'cancelled'
      this.move('stopping')
      // A hung RPC or a full stdin must not delay escalation.
      void Promise.resolve().then(this.interrupt).catch(() => {})
    }
    return this.settle()
  }

  finish(outcome: Outcome): Promise<RunState> {
    if (terminal(this.current) || this.current === 'stop_unverified') return Promise.resolve(this.current)
    if (this.current === 'queued') {
      this.seal()
      this.move(outcome === 'cancelled' ? 'cancelled' : 'failed')
      return Promise.resolve(this.current)
    }
    this.nativeDone = true
    if (outcome === 'cancelled' && this.current !== 'stopping') return this.cancelRun(this.key.runId, this.key.generation)
    if (outcome === 'failed') this.seal()
    this.phase ??= outcome
    return this.settle()
  }

  private settle() {
    this.settlement ??= Promise.resolve().then(async () => {
      if (this.current === 'stopping') await this.wait(this.limits.interruptMs ?? 3000, true)
      if (this.audit.pid && !this.gone) this.background.scan(this.audit.pid, false)
      this.child?.stdin.end()
      // After a native terminal reply (including an acknowledged interrupt),
      // give the CLI time to flush and exit on EOF. A hung interrupt still
      // goes straight to SIGTERM after its original three-second deadline.
      if (this.nativeDone) await this.wait(this.limits.eofMs ?? 500)
      if (!this.stopped()) {
        this.signal('SIGTERM')
        await this.wait(this.limits.termMs ?? 2000)
      }
      if (!this.stopped()) {
        this.signal('SIGKILL')
        await this.wait(this.limits.killMs ?? 1000)
      }
      return this.verify()
    })
    return this.settlement
  }

  private get needsManualProof() {
    return this.audit.stopRequested && !this.port.backgroundStopped
  }

  private async verifyBackground(): Promise<boolean> {
    const { pid, spawnFailed } = this.audit
    this.audit.pendingJobs = this.background.pendingJobs
    if (!pid) return spawnFailed && this.stopped()
    // Always look for survivors, including after the original group has gone.
    // An EOF child can setsid(), drop its environment and be reparented
    // between samples. Repeating a negative scan never resolves that gap.
    const clear = this.background.scan(pid, true)
    if (!clear || this.audit.stopRequested) {
      const cleanup = this.background.cleanup(pid)
      if (cleanup.signalled.length) {
        this.audit.signalledDescendants.push(...cleanup.signalled)
        this.requestStop()
      }
      if (!cleanup.clear) return false
    }
    if (!clear || !this.stopped() || this.needsManualProof) return false
    if (!this.port.backgroundStopped) return true
    let timer: NodeJS.Timeout | undefined
    try {
      const deadline = new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), this.limits.reconcileMs ?? 5000)
      })
      return await Promise.race([this.port.backgroundStopped(this.exitAudit), deadline]) === true
    } catch { return false }
    finally { clearTimeout(timer) }
  }

  private async verify(): Promise<RunState> {
    if (this.current === 'stop_unverified') this.move('reconciling')
    this.audit.backgroundStopped = await this.verifyBackground() && !this.needsManualProof
    const verifiedSuccess = this.audit.code === 0 && this.audit.signal === null &&
      (this.audit.delivery === 'acknowledged' || this.probeComplete && this.audit.delivery === 'none')
    if (this.phase === 'succeeded' && !verifiedSuccess) this.phase = 'failed'
    if (this.audit.backgroundStopped && this.phase === 'succeeded' && this.allowsEffects &&
        this.port.publish && !this.publicationAttempted) {
      this.publicationAttempted = true
      const aborted = new Promise<void>(resolve =>
        this.stopping.signal.addEventListener('abort', () => resolve(), { once: true }))
      try { await Promise.race([aborted, this.port.publish(this.key)]) }
      catch { if (!this.sealed) this.phase = 'failed' }
      // User cancellation can win while the approval sheet is open.
      this.audit.backgroundStopped = await this.verifyBackground() && !this.needsManualProof
    }
    clearTimeout(this.alarm)
    this.seal()
    if (this.audit.backgroundStopped && this.current !== 'reconciling' && this.audit.delivery === 'sending')
      this.move('reconciling')
    let evidence: Evidence = 'unknown'
    if (this.audit.backgroundStopped) {
      let timer: NodeJS.Timeout | undefined
      const deadline = new Promise<Evidence>(resolve => {
        timer = setTimeout(() => resolve('unknown'), this.limits.reconcileMs ?? 5000)
      })
      try { evidence = await Promise.race([this.port.reconcile(this.key, this.phase!, this.exitAudit), deadline]) }
      catch { /* missing evidence is never permission to release */ }
      finally { clearTimeout(timer) }
    }
    // A conflicting journal must not override an abnormal exit, even
    // when a matching output file is present.
    if (!this.audit.backgroundStopped || evidence === 'applied' && !verifiedSuccess) evidence = 'unknown'
    // Shutdown proof cannot resolve an unacknowledged external submission
    // or authorize automatic replay of a conflicting publication.
    if (evidence !== 'unknown' && (this.audit.delivery === 'sending' || evidence === 'conflict')) {
      if (this.current !== 'reconciling') this.move('reconciling')
      return this.current
    }
    if (evidence !== 'clean' && evidence !== 'applied') {
      if (this.current === 'running' || this.current === 'starting') this.move('stopping')
      this.move('stop_unverified')
      // A descendant retaining the pipes must not hold open()/send() forever.
      // Keep draining and keep the lease blocked while callers unwind.
      this.abandonRpc?.()
      if (!this.detached && !this.needsManualProof) {
        this.retry = setTimeout(() => { void this.recheck() }, this.delay)
        this.retry.unref()
      }
      this.delay = Math.min(this.delay * 2, 30_000)
    } else {
      let outcome = this.phase!
      if (evidence === 'applied') outcome = 'succeeded'
      else if (this.port.publish && outcome === 'succeeded') outcome = 'failed'
      if (this.current === 'stopping' && outcome !== 'cancelled') this.move('reconciling')
      if (this.current === 'starting' && outcome === 'succeeded') outcome = 'failed'
      this.move(outcome)
    }
    return this.current
  }

  // Main-process recovery only. No renderer route and no signal to a stale pid.
  async recheck(): Promise<RunState> {
    if (this.detached || this.needsManualProof || this.current !== 'stop_unverified') return this.current
    clearTimeout(this.retry)
    this.settlement = this.verify()
    return this.settlement
  }

  // Only on application teardown, after durable block or settlement.
  async dispose() {
    this.detached = true
    clearInterval(this.sample)
    clearTimeout(this.retry)
    await this.cancelRun(this.key.runId, this.key.generation)
    await this.settlement
  }

  async close() {
    if (!this.phase) await this.cancelRun(this.key.runId, this.key.generation)
    else await this.settlement
  }
}
