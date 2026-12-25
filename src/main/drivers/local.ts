import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Engine, ModelEndpoint } from '@shared/contracts'
import { ManagedRunSupervisor, type ExitAudit } from '../runner'
import { DriverError, driverError, EndpointHealthProbe, probeCandidate, StructuredDriverRegistry,
  type DriverOptions, type Permit } from './index'
import { executable, type Executable } from './process'
import { nativeMacCodex } from './codex/executable'

export interface EngineHost {
  health: EndpointHealthProbe
  resolve(engine: Engine): string | null
  loginScope?(engine: Engine): string | null
  isolate(endpoint: ModelEndpoint, workspace?: string): { permit: Permit; dispose(): void }
  create(options: DriverOptions): ReturnType<StructuredDriverRegistry['create']>
  dispose(): Promise<void>
}

export type ProbeReport = (engine: Engine, outcome: string, audit: ExitAudit) => void

// The model sees an empty working directory. Home, temp, data and logs are
// unique to this invocation. No inherited API keys, CLI config, MCPs or shell.
// macOS agy locates its existing OAuth login via HOME and the OS keychain.
// Never copy credentials into Y信, give a project path to a model or fall back
// to an unrestricted launch when the OS profile or login isn't available.
function sandbox(file: Executable, engine: Engine, home: string, denied: string[]) {
  const quote = (path: string) => JSON.stringify(path)
  const tree = (path: string) => '(subpath ' + quote(path) + ')'
  const literal = (path: string) => '(literal ' + quote(path) + ')'
  const codex = engine === 'codex'
  const auth = join(homedir(), '.codex/auth.json')
  const cwd = join(home, 'work')
  for (const dir of [cwd, join(home, 'tmp'), join(home, '.codex')]) mkdirSync(dir, { mode: 0o700 })
  const rules = [
    '(version 1)(allow default)(deny process-exec)',
    '(allow process-exec ' + literal(file.path) + (codex ? '' : ' (literal "/usr/bin/security")') + ')',
    '(deny file-read-data (subpath "/Users")(subpath "/Volumes")(subpath "/private/var/folders")' +
      '(subpath "/private/tmp")(subpath "/private/var/tmp")' + denied.map(tree).join('') + ')',
    '(allow file-read-data ' + tree(home) + literal(file.path) + ')',
    '(deny file-write*)(allow file-write* ' + tree(home) + '(literal "/dev/null"))',
    '(deny network*)(allow network-outbound (remote tcp "*:443") (remote udp "*:53")' +
      '(remote unix-socket (path "/private/var/run/mDNSResponder")))',
  ]
  if (codex) {
    const stat = lstatSync(auth, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.uid === process.getuid!() && stat.nlink === 1 && realpathSync.native(auth) === auth) {
      // Read-only access for the CLI only. Neither the app nor the renderer
      // opens the login file. Its contents are never staged or logged.
      symlinkSync(auth, join(home, '.codex/auth.json'))
      rules.push('(allow file-read-data ' + literal(auth) + ')')
    }
    rules.push('(deny mach-lookup (global-name "com.apple.securityd"))')
  } else {
    rules.push('(allow file-read-data ' + tree(join(homedir(), 'Library/Keychains')) + ')')
    if (engine === 'antigravity') rules.push('(allow network* (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))')
  }
  const permit: Permit = { isolated: true, home, cwd, billing: 'native-login',
    sandboxHelper: executable('/usr/bin/sandbox-exec'), sandboxProfile: rules.join('\n'),
    grant: ['stream', 'cancel', 'read', 'write'] }
  if (!codex) {
    if (engine === 'claude-code') return permit
    permit.loginHome = homedir()
    permit.agyData = { geminiDir: join(home, 'gemini'), appDataDir: join(home, 'antigravity-cli') }
  }
  return permit
}

export class LocalEngines implements EngineHost {
  private readonly registry = new StructuredDriverRegistry()
  private readonly checks = new Set<ManagedRunSupervisor>()
  readonly resolve = probeCandidate
  readonly health = new EndpointHealthProbe((endpoint, file, version) => this.inspect(endpoint, file, version))

  constructor(private readonly root: string, private readonly report?: ProbeReport) {}

  // ACP supplies no stable verified account identity. Every explicit
  // recheck gets a fresh scope. Codex login rotation can also be detected
  // locally from inode metadata without opening the credential.
  loginScope(engine: Engine) {
    if (engine !== 'codex') return null
    const stat = lstatSync(join(homedir(), '.codex/auth.json'), { bigint: true, throwIfNoEntry: false })
    return stat?.isFile() ? [stat.dev, stat.ino, stat.ctimeNs].join(':') : null
  }

  create(options: DriverOptions) { return this.registry.create(options) }

  isolate(endpoint: ModelEndpoint, workspace?: string) {
    const engine = endpoint.provider
    if (process.platform !== 'darwin' || !endpoint.cliPath || engine !== 'codex' && engine !== 'antigravity' && engine !== 'claude-code')
      throw new DriverError('ISOLATION_REQUIRED')
    const file = executable(endpoint.cliPath, engine)
    if (engine === 'codex' && !nativeMacCodex(file)) throw new DriverError('DRIVER_UNAVAILABLE')
    const cache = realpathSync.native(join(homedir(), 'Library/Caches'))
    if (workspace && (cache === workspace || cache.startsWith(workspace + '/')))
      throw new DriverError('ISOLATION_REQUIRED')
    const home = mkdtempSync(join(cache, 'yxin-run-'))
    const dispose = () => rmSync(home, { recursive: true, force: true })
    try {
      const permit = sandbox(file, engine, home, workspace ? [this.root, workspace] : [this.root])
      if (engine === 'codex') {
        const dir = mkdtempSync(join(cache, 'yxin-images-'))
        permit.image = { model: endpoint.model, tokensPerImage: 8192, copyDirectory: dir }
        permit.sandboxProfile += '\n(allow file-read-data (subpath ' + JSON.stringify(dir) + '))'
        permit.grant = [...permit.grant, 'image']
        return { permit, dispose: () => { dispose(); rmSync(dir, { recursive: true, force: true }) } }
      }
      // Only exact model IDs with a reviewed image budget may receive images.
      if (engine === 'claude-code' && /^claude-(sonnet|opus|haiku)-4-[0-9]+$/.test(endpoint.model) ||
          engine === 'antigravity' && /^gemini-2\.5-(pro|flash)$/.test(endpoint.model)) {
        permit.image = { model: endpoint.model, tokensPerImage: 8192 }
        permit.grant = [...permit.grant, 'image']
      }
      return { permit, dispose }
    } catch (error) { dispose(); throw error }
  }

  private async inspect(endpoint: ModelEndpoint, file: Executable, version: string) {
    const box = this.isolate(endpoint)
    const supervisor = new ManagedRunSupervisor({ runId: randomUUID(), generation: 1 }, {
      seal() {}, commit() {}, reconcile: () => 'clean',
    }, { runMs: 20_000 })
    this.checks.add(supervisor)
    let outcome = 'verified'
    try {
      const driver = this.create({ endpoint, supervisor, health: this.health, authorize: () => null, emit() {} })
      await driver.inspect(file, box.permit, version)
      const exit = supervisor.exitAudit
      if (supervisor.state !== 'succeeded' || !exit.drained || !exit.backgroundStopped ||
          exit.signal !== null || exit.code !== 0)
        throw new DriverError('DRIVER_UNAVAILABLE')
      return { auth: 'verified' as const, protocol: 'ok' as const, capabilities: [...driver.capabilities] }
    } catch (error) {
      outcome = supervisor.exitAudit.timedOut ? 'TIMEOUT' : driverError(error).status
      if (outcome === 'TIMEOUT') throw new DriverError('TIMEOUT')
      if (outcome === 'AUTH_REQUIRED' || outcome === 'BILLING_DENIED')
        return { auth: 'required', protocol: 'ok' } as const
      throw error
    } finally {
      await supervisor.dispose()
      this.checks.delete(supervisor)
      this.report?.(endpoint.provider as Engine, outcome, supervisor.exitAudit)
      if (!supervisor.exitAudit.pid || supervisor.exitAudit.backgroundStopped) box.dispose()
    }
  }

  async dispose() { await Promise.all([...this.checks].map(check => check.dispose())) }
}
