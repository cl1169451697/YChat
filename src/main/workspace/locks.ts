import { ErrorCode, type LockState, type Mode } from '@shared/contracts'
import type { RunKey } from '../runner'
import { requireSafe, WorkspaceError, WorkspaceIdentity } from './identity'

export type WorkspaceLockState = LockState
export type Lease = Readonly<RunKey & {
  rootKey: string; mode: Mode; owner: string; heartbeat: number; fence: number; state: 'held' | 'blocked'
}>
export type Ticket = RunKey & { root: WorkspaceIdentity; owner: string; mode: Mode }
type Entry = { root: WorkspaceIdentity; lease: Lease; maintenance?: LeaseAuthority }
type Waiter = { ticket: Ticket; resolve: (lease: Lease) => void; reject: (reason: unknown) => void }

// Track A supplies monotonically increasing fences and the current persisted
// lease. This arbiter is shared across all windows, contacts and chats.
export interface LeaseAuthority {
  hold(ticket: Readonly<Ticket>): number
  current(lease: Lease): boolean
  block(lease: Lease): void
  released(lease: Lease): boolean
}

export class WorkspaceLockManager {
  private readonly waiting: Waiter[] = []
  private readonly held = new Map<string, Entry>()
  private readonly latest = new Map<string, number>()

  constructor(private readonly authority: LeaseAuthority, recovered: readonly Entry[] = []) {
    for (const { root, lease } of recovered) {
      requireSafe(lease.rootKey === root.physicalKey && !this.held.has(lease.runId), ErrorCode.LOCK_CONFLICT)
      this.held.set(lease.runId, { root, lease: Object.freeze({ ...lease, state: 'blocked' }) })
      this.latest.set(lease.rootKey, Math.max(lease.fence, this.latest.get(lease.rootKey) ?? 0))
    }
  }

  state(root: WorkspaceIdentity): WorkspaceLockState {
    const relevant = [...this.held.values()].filter(entry => root.overlaps(entry.root))
    if (relevant.some(({ lease }) => lease.state === 'blocked')) return 'blocked'
    if (relevant.some(({ lease }) => lease.mode === 'write')) return 'writing'
    return relevant.length ? 'reading' : 'idle'
  }

  assertIdle(root: WorkspaceIdentity) {
    root.verify()
    requireSafe(this.state(root) === 'idle' && !this.waiting.some(w => w.ticket.root.overlaps(root)),
      ErrorCode.LOCK_CONFLICT)
  }

  // No queuing or jumping ahead of an existing dispatch for maintenance.
  maintenance(root: WorkspaceIdentity, id: string, owner: string, fence: number, authority: LeaseAuthority) {
    this.assertIdle(root)
    const rootKey = root.physicalKey
    requireSafe(!this.held.has(id) && Number.isSafeInteger(fence) && fence > (this.latest.get(rootKey) ?? 0),
      ErrorCode.LOCK_CONFLICT)
    const lease: Lease = Object.freeze({ rootKey, runId: id, generation: 1, mode: 'write',
      owner, fence, heartbeat: Date.now(), state: 'held' })
    this.latest.set(rootKey, fence)
    this.held.set(id, { root, lease, maintenance: authority })
    return lease
  }

  releaseReviewed(key: RunKey) {
    const entry = this.held.get(key.runId)
    if (entry && entry.lease.generation === key.generation && entry.lease.state === 'blocked')
      this.release(entry.lease)
  }

  async acquire(ticket: Ticket): Promise<Lease> {
    const { root, runId } = ticket
    root.verify()
    requireSafe(this.state(root) !== 'blocked' && !this.held.has(runId) &&
      !this.waiting.some(waiter => waiter.ticket.runId === runId), ErrorCode.LOCK_CONFLICT)
    return new Promise((resolve, reject) => {
      this.waiting.push({ ticket: Object.freeze({ ...ticket }), resolve, reject })
      this.pump()
    })
  }

  private pump() {
    for (let i = 0; i < this.waiting.length;) {
      const { ticket, resolve, reject } = this.waiting[i]!
      const { root, mode, runId, owner, generation } = ticket
      const state = this.state(root)
      if (state === 'blocked' || state === 'writing' || state === 'reading' && mode === 'write' ||
          this.waiting.slice(0, i).some(earlier => root.overlaps(earlier.ticket.root) &&
            (earlier.ticket.mode === 'write' || mode === 'write'))) {
        i++
        continue
      }
      this.waiting.splice(i, 1)
      try {
        root.verify()
        const rootKey = root.physicalKey
        const fence = this.authority.hold(ticket)
        requireSafe(Number.isSafeInteger(fence) && fence > (this.latest.get(rootKey) ?? 0), ErrorCode.LOCK_CONFLICT)
        const lease = Object.freeze({ rootKey, runId, generation, mode, owner, fence,
          heartbeat: Date.now(), state: 'held' as const })
        this.latest.set(rootKey, fence)
        this.held.set(runId, { root, lease })
        resolve(lease)
      } catch (error) { reject(error) }
    }
  }

  withdraw(key: RunKey) {
    const index = this.waiting.findIndex(({ ticket }) =>
      ticket.runId === key.runId && ticket.generation === key.generation)
    if (index < 0) return false
    this.waiting.splice(index, 1)[0]!.reject(new WorkspaceError(ErrorCode.STALE_GENERATION))
    this.pump()
    return true
  }

  private entry(lease: Lease) {
    const entry = this.held.get(lease.runId)
    requireSafe(entry && entry.lease.generation === lease.generation && entry.lease.fence === lease.fence &&
      entry.lease.owner === lease.owner && entry.lease.mode === lease.mode &&
      entry.lease.rootKey === lease.rootKey, ErrorCode.LOCK_CONFLICT)
    return entry
  }

  assertWrite(lease: Lease, root: WorkspaceIdentity, key: RunKey) {
    const entry = this.entry(lease)
    requireSafe(lease.mode === 'write' && lease.state === 'held' && entry.lease.state === 'held' &&
      lease.runId === key.runId && lease.generation === key.generation &&
      lease.rootKey === root.physicalKey && this.latest.get(root.physicalKey) === lease.fence &&
      (entry.maintenance ?? this.authority).current(entry.lease), ErrorCode.LOCK_CONFLICT)
    entry.root.verify()
  }

  block(lease: Lease) {
    const entry = this.entry(lease)
    if (entry.lease.state !== 'blocked') {
      entry.lease = Object.freeze({ ...entry.lease, state: 'blocked' })
      const authority = entry.maintenance ?? this.authority
      authority.block(entry.lease)
    }
    return entry.lease
  }

  release(lease: Lease) {
    const entry = this.entry(lease)
    // Even a blocked lease may leave only after Track A commits verified settlement.
    requireSafe((entry.maintenance ?? this.authority).released(entry.lease), ErrorCode.STOP_UNVERIFIED)
    this.held.delete(lease.runId)
    this.pump()
  }
}
