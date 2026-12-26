import { processes } from '../platform/windows'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { RunKey } from './index'

export const marker = (key: RunKey) => key.runId + ':' + key.generation

// Only identifiers cross this boundary. Never log ps output, put environment
// strings in an exception or persist command lines. Check the scanner itself
// with a fresh canary: successful exit alone doesn't prove -E was effective.
export class BackgroundTracker {
  private readonly descendants = new Map<number, string>()
  private survivors = new Map<number, string>()
  private readonly jobs = new Set<string>()

  private reused = false
  constructor(private readonly key: RunKey, prior: [number, string][] = []) {
    for (const [pid, birth] of prior) this.descendants.set(pid, birth)
  }

  get identities() { return [...this.descendants.entries()] }

  // Read-only review never signals persisted identities. Even a recycled PID
  // with a different birth timestamp is a reason to withhold attestation.
  inspect(root: number): 'alive' | 'unknown' | 'exited' {
    if (process.platform === 'win32') {
      const known = this.descendants.has(root)
      const clear = this.scan(root,true)
      if (this.survivors.size) return 'alive'
      return known && clear && !this.reused ? 'exited' : 'unknown'
    }
    let groupAlive = false
    try { process.kill(-root, 0); groupAlive = true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return 'unknown' }
    const clear = this.scan(root, true)
    if (groupAlive || this.survivors.size) return 'alive'
    return clear && !this.reused ? 'exited' : 'unknown'
  }

  birth(pid: number) { return this.reused ? undefined : this.descendants.get(pid) }

  private windowsScan(root: number, final: boolean) {
    try {
      const rows = processes()
      if (!rows.some(row => row.pid === process.pid)) return false
      const leader = rows.find(row => row.pid === root)
      if (leader && !final && leader.parent === process.pid && !this.descendants.has(root))
        this.descendants.set(root, leader.birth)
      if (!this.descendants.has(root)) return false
      for (const row of rows) {
        if (this.descendants.has(row.pid) && this.descendants.get(row.pid) !== row.birth) this.reused = true
      }
      if (this.reused) return false
      // Windows retains the original parent PID after exit. Track even
      // orphaned children, but never send signals from a recovered audit.
      let size
      do {
        size = this.descendants.size
        for (const row of rows) {
          const birth = this.descendants.get(row.parent)
          if (birth && BigInt(row.birth) >= BigInt(birth)) this.descendants.set(row.pid,row.birth)
        }
      } while (this.descendants.size !== size)
      for (const row of rows) if (this.descendants.has(row.pid)) this.survivors.set(row.pid,row.birth)
      return !this.jobs.size && !this.survivors.size
    } catch { return false }
  }

  get pendingJobs() { return this.jobs.size }

  job(id: string, running: boolean) {
    if (running) this.jobs.add(id)
    else this.jobs.delete(id)
  }

  // Sample parentage while the leader is still alive, including immediately
  // before interrupt/EOF. A daemon can later lose both its ppid and its pgid.
  scan(root: number, final: boolean): boolean {
    this.survivors = new Map()
    if (process.platform === 'win32') return this.windowsScan(root,final)
    const uid = process.getuid?.()
    if (uid === undefined) return false
    const canary = randomUUID()
    const fields = 'pid=,ppid=,pgid=,lstart=' + (final ? ',command=' : '')
    const envFlags = process.platform === 'darwin' ? ['-Eww'] : ['eww']
    const ps = spawnSync('/bin/ps', [...(final ? envFlags : []), '-U', String(uid), '-o', fields],
      { env: { LC_ALL: 'C', YXIN_SCAN_CHECK: canary }, stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024, timeout: 2500, killSignal: 'SIGKILL' })
    if (ps.status !== 0 || ps.error || !ps.stdout) return false
    const children = new Map<number, number[]>()
    const live = new Map<number, string>()
    const tag = 'YXIN_RUN_MARKER=' + marker(this.key)
    let verified = false
    try {
      for (const line of ps.stdout.toString('latin1').split('\n')) {
        if (!line.trim()) continue
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d{4})(?:\s|$)/.exec(line)
        if (!match) return false
        const pid = Number(match[1]), parent = Number(match[2]), group = Number(match[3])
        if (pid === ps.pid) verified = !final || line.includes('YXIN_SCAN_CHECK=' + canary)
        const birth = match[4]!
        if (this.descendants.has(pid) && this.descendants.get(pid) !== birth) this.reused = true
        live.set(pid, birth)
        const marked = final && line.includes(tag) && line.split(/\s+/).includes(tag)
        if (group === root || pid === root || marked) this.descendants.set(pid, birth)
        if (!children.has(parent)) children.set(parent, [])
        children.get(parent)!.push(pid)
      }
    } finally { ps.stdout.fill(0) }
    if (!verified) return false
    for (const [parent, birth] of this.descendants) {
      if (live.get(parent) !== birth) continue
      for (const pid of children.get(parent) ?? []) this.descendants.set(pid, live.get(pid)!)
      this.survivors.set(parent, birth)
    }
    return !this.jobs.size && !this.survivors.size
  }

  // Only signal a live, attributable process seen twice with the same
  // identity in this supervisor's lifetime. Never signal a persisted PID.
  // Best-effort cleanup is not a receipt or a positive shutdown proof.
  cleanup(root: number) {
    const before = this.survivors
    const signalled: number[] = []
    const clear = this.scan(root, true)
    if (process.platform === 'win32') return { signalled, clear }
    for (const [pid, birth] of this.survivors) {
      if (pid <= 1 || pid === process.pid || pid === root || before.get(pid) !== birth) continue
      try {
        process.kill(pid, 'SIGKILL')
        signalled.push(pid)
      } catch { /* keep blocked */ }
    }
    return { signalled, clear }
  }
}
