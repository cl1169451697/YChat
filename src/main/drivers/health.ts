import { fileVersion } from '../platform/windows'
import { windowsCandidates } from '../platform/cli'
import { execFile } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { ENGINE_COMMAND, type EndpointHealth, type Engine, type ModelEndpoint } from '@shared/contracts'
import { DriverError, driverError } from './errors'
import { executable, type Executable } from './process'
import { discoverMacCodex, nativeMacCodex } from './codex/executable'

export const PROBE_TIMEOUT_MS = 10_000
const execute = promisify(execFile)
export function supportsAgy(version: string | null): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '')
  if (!match) return false
  const [major, minor, patch] = match.slice(1).map(Number)
  return major! > 1 || major === 1 && (minor! > 5 || minor === 5 && patch! >= 5)
}

function candidates(engine: Engine) {
  if (process.platform === 'win32') return windowsCandidates(engine)
  return [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
    .map(dir => join(dir, ENGINE_COMMAND[engine]))
}

function notAbsent(path: string) {
  try { return !!lstatSync(path, { throwIfNoEntry: false }) }
  catch { return true } // permission errors cannot prove absence
}

// A configured candidate is diagnostic data, never permission to execute it.
// Retain a non-executable or broken link for the probe to distinguish it from
// a missing CLI. executable() must succeed independently before every launch.
export function probeCandidate(engine: Engine): string | null {
  return discoverExecutable(engine) ?? candidates(engine).find(notAbsent) ?? null
}

export function discoverExecutable(engine: Engine): string | null {
  if (engine === 'codex' && process.platform === 'darwin') return discoverMacCodex(candidates(engine))
  for (const candidate of candidates(engine)) {
    try {
      executable(candidate, engine)
      return candidate
    } catch { /* try next trusted location */ }
  }
  return null
}

type Check = (file: Executable, args: readonly string[]) => Promise<string>

// No fallback to unsandboxed probes. Only entry flags, never an RPC connection.
const inspect: Check = async (file, args) => {
  if (process.platform !== 'darwin') throw new DriverError('DRIVER_UNAVAILABLE')
  const home = JSON.stringify(homedir())
  const profile = '(version 1)(allow default)(deny network*)(deny file-write*)' +
    '(deny mach-lookup (global-name "com.apple.securityd"))' +
    '(deny file-read-data (subpath ' + home + '))' +
    '(allow file-read-data (literal ' + JSON.stringify(file.path) + '))'
  const { stdout, stderr } = await execute('/usr/bin/sandbox-exec', ['-p', profile, file.path, ...args], {
    cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', CODEX_HOME: '/var/empty',
      TMPDIR: '/var/empty', XDG_CONFIG_HOME: '/var/empty', XDG_CACHE_HOME: '/var/empty' },
    timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, shell: false,
  }).catch((error: NodeJS.ErrnoException & { killed?: boolean; signal?: string }) => {
    // execFile callback fires after close. Retry only on confirmed timeout kill.
    if (error.killed && error.signal === 'SIGKILL' && !error.code) throw new DriverError('TIMEOUT')
    throw error
  })
  // agy prints successful help to stderr. Neither stream leaves the probe.
  return stdout.trim() ? stdout : stderr
}

// A trusted host may supply a non-inference protocol handshake on explicit
// checks. Version/help alone never imply authentication or capabilities.
type Evidence = Pick<EndpointHealth, 'auth' | 'protocol'> & Partial<Pick<EndpointHealth, 'capabilities'>>
export type LocalEvidence = (endpoint: Readonly<ModelEndpoint>, file: Executable, version: string) =>
  Evidence | Promise<Evidence>

export class EndpointHealthProbe {
  private readonly cache = new Map<string, { key: string; value: Promise<EndpointHealth>; at: number }>()
  constructor(private readonly evidence?: LocalEvidence, private readonly check: Check = inspect,
              private readonly now = Date.now, readonly ttlMs = 300_000) {}

  invalidate(endpointId: string): void { this.cache.delete(endpointId) }

  probe(endpoint: ModelEndpoint) { return this.lookup(endpoint, true) }

  // A run cannot implicitly start a probe or refresh expired evidence.
  current(endpoint: ModelEndpoint) { return this.lookup(endpoint, false) }

  private async lookup(endpoint: ModelEndpoint, refresh: boolean): Promise<EndpointHealth> {
    const { id, provider, cliPath, configRev, model } = endpoint
    if (provider !== 'codex' && provider !== 'antigravity' && provider !== 'claude-code') throw new DriverError('DRIVER_UNAVAILABLE')
    let file: Executable | undefined
    if (cliPath) {
      try { file = executable(cliPath, provider) } catch { /* missing or invalid */ }
      // probeCandidate may retain an unusable path for diagnostics. Never
      // invoke the system version/help probe on a fallback script.
      if (file && this.check === inspect && provider === 'codex' && process.platform === 'darwin' &&
        !nativeMacCodex(file)) file = undefined
    }
    const unsafe = !file && !!cliPath && notAbsent(cliPath)
    const key = JSON.stringify([configRev, provider, model, cliPath, file, unsafe])
    const cached = this.cache.get(id)
    const at = this.now()
    const valid = cached && cached.key === key && at >= cached.at && at - cached.at < this.ttlMs
    if (!valid && !refresh) throw new DriverError('DRIVER_UNAVAILABLE')
    const record = valid ? cached : { key, at, value: this.read(Object.freeze({ ...endpoint }), file, at,
      unsafe, () => this.cache.get(id)?.key === key && this.cache.get(id)?.at === at) }
    this.cache.set(id, record)
    const result = await record.value
    if (this.cache.get(id) !== record || endpoint.configRev !== result.configRev)
      throw new DriverError('STALE_GENERATION')
    if (file && cliPath) {
      const current = executable(cliPath, provider)
      if (file.path !== current.path || file.fingerprint !== current.fingerprint)
        throw new DriverError('STALE_GENERATION')
    }
    if (result.probeIssue === 'timeout' && refresh) record.at = -Infinity
    return structuredClone(result)
  }

  private async read(endpoint: ModelEndpoint, file: Executable | undefined, checkedAt: number, unsafe: boolean,
                     current: () => boolean) {
    const { id: endpointId, provider, configRev, cliPath } = endpoint
    const health: EndpointHealth = { endpointId, configRev, checkedAt, version: null,
      cli: file ? 'present' : cliPath ? 'missing' : 'unknown',
      auth: 'unknown', protocol: 'unknown', capabilities: [] }
    if (!file) {
      if (unsafe) {
        health.cli = 'unknown'
        health.probeIssue = 'unsafe_executable'
      } else if (provider === 'claude-code') {
        health.cli = 'missing'
        health.probeIssue = 'NOT_INSTALLED'
      }
      return health
    }
    try {
      const pinned = () => {
        const next = executable(cliPath!, provider as Engine)
        if (!current() || next.path !== file.path || next.fingerprint !== file.fingerprint)
          throw new DriverError('STALE_GENERATION')
      }
      // The native probe waits for child close and uses execFile's kill
      // deadline. A custom checker may fail to settle; never retry a race
      // timeout without an explicit completion from that checker.
      const attempt = async (args: string[]) => {
        const job = this.check(file, args)
        if (this.check === inspect) return job
        let timer: NodeJS.Timeout | undefined
        try {
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error(), { code: 'ETIMEDOUT' })), PROBE_TIMEOUT_MS)
          })
          return await Promise.race([job, timeout])
        } finally { clearTimeout(timer) }
      }
      let retried = false
      const check = async (args: string[]) => {
        try { return await attempt(args) }
        catch (error) {
          if (retried || !(error instanceof DriverError && error.status === 'TIMEOUT')) throw error
          retried = true
          await new Promise(resolve => setTimeout(resolve, 300))
          pinned()
          return attempt(args)
        }
      }
      if (process.platform === 'win32' && this.check === inspect) {
        // This synchronous read runs before lookup installs its cache entry.
        // lookup rechecks both the entry and executable before returning.
        health.version = fileVersion(file.path)
        if (provider === 'antigravity' && health.version && !supportsAgy(health.version)) health.cli = 'unsupported'
        return health
      }
      const raw = await check(['--version'])
      health.version = provider === 'claude-code'
        ? /^(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/.exec(raw.trim())?.[1] ?? null
        : /^(?:codex-cli\s+|agy\s+)?v?(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?)\s*$/m.exec(raw)?.[1] ?? null
      if (!health.version || provider === 'antigravity' && !supportsAgy(health.version)) {
        health.cli = 'unsupported'
        return health
      }
      const entry = provider === 'codex' ? 'app-server' : 'acp'
      pinned()
      const help = await check(provider === 'claude-code' ? ['--help'] : [entry, '--help'])
      const supportsEntry = provider === 'claude-code'
        ? ['--input-format', '--output-format', 'stream-json'].every(flag => help.includes(flag))
        : help.includes(entry) && help.includes('--stdio')
      if (!supportsEntry) {
        health.protocol = 'failed'
        health.probeIssue = 'handshake_failed'
        return health
      }
      pinned()
      const evidence = await this.evidence?.(endpoint, file, health.version)
      if (evidence) {
        health.auth = evidence.auth
        health.protocol = evidence.protocol
        if (health.auth === 'verified' && health.protocol === 'ok')
          health.capabilities = evidence.capabilities ?? []
      }
    } catch (error) {
      const status = driverError(error).status
      if (status === 'TIMEOUT' || (error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT') {
        health.probeIssue = 'timeout'
      } else if (status === 'AUTH_REQUIRED' || status === 'BILLING_DENIED') {
        health.auth = 'required'
      } else {
        health.protocol = 'failed'
        health.probeIssue = 'handshake_failed'
      }
    }
    return health
  }
}
