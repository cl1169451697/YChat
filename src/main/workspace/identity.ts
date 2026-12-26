import { canonicalWindowsPath } from '../platform/windows-path'
import { drivePath, nestedPaths, pathKey } from '../platform/paths'
import { localVolume } from '../platform/windows'
import { constants, closeSync, fstatSync, lstatSync, openSync, readdirSync, realpathSync, statfsSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, parse } from 'node:path'
import { ErrorCode, isId, type Workspace } from '@shared/contracts'

export class WorkspaceError extends Error {
  constructor(readonly code: ErrorCode) { super(code) }
}
export function requireSafe(condition: unknown, code = ErrorCode.UNSAFE_PATH): asserts condition {
  if (!condition) throw new WorkspaceError(code)
}

type IdentityStat = { dev: bigint; ino: bigint }
export const physicalKey = (stat: IdentityStat) => stat.dev + ':' + stat.ino

export class WorkspaceIdentity {
  private constructor(readonly selectedPath: string, readonly canonicalPath: string,
                      readonly physicalKey: string, readonly ancestors: readonly string[],
                      readonly aliases: string) {}

  static resolve(path: string): WorkspaceIdentity {
    try {
      requireSafe(isAbsolute(path) && !/[\x00-\x1f]/.test(path))
      const windows = process.platform === 'win32'
      if (windows) path = drivePath(path)
      const canonical = windows ? canonicalWindowsPath(path) : realpathSync.native(path)
      if (windows) requireSafe(localVolume(canonical))
      const aliases: string[] = []
      for (let item = path; item !== dirname(item); item = dirname(item)) {
        const stat = lstatSync(item, { bigint: true })
        if (stat.isSymbolicLink()) aliases.push(physicalKey(stat) + ':' + stat.ctimeNs)
      }
      if (windows) requireSafe(!aliases.length)
      requireSafe(canonical !== parse(canonical).root && !/\.(app|bundle|framework|pkg)(\/|$)/i.test(pathKey(canonical)))
      // APFS / HFS, or local ext/overlay/tmpfs fixtures. Unknown mounts fail closed.
      const types = process.platform === 'darwin' ? [26, 17] : [0xef53, 0x794c7630, 0x01021994]
      requireSafe(windows || types.includes(statfsSync(canonical).type))
      const stat = statSync(canonical, { bigint: true })
      requireSafe(stat.isDirectory() && stat.ino > 0n && stat.dev !== 0n)
      const ancestors: string[] = []
      for (let parent = dirname(canonical); ; parent = dirname(parent)) {
        ancestors.push(physicalKey(statSync(parent, { bigint: true })))
        if (parent === dirname(parent)) break
      }
      requireSafe(physicalKey(statSync(path, { bigint: true })) === physicalKey(stat))
      return Object.freeze(new WorkspaceIdentity(path, canonical, physicalKey(stat), Object.freeze(ancestors),
        aliases.join('/')))
    } catch (error) {
      if (error instanceof WorkspaceError) throw error
      throw new WorkspaceError(ErrorCode.BASE_CHANGED)
    }
  }

  verify() {
    const next = WorkspaceIdentity.resolve(this.selectedPath)
    requireSafe(this.physicalKey === next.physicalKey && pathKey(this.canonicalPath) === pathKey(next.canonicalPath) &&
      this.aliases === next.aliases &&
      this.ancestors.join('/') === next.ancestors.join('/'), ErrorCode.BASE_CHANGED)
  }

  overlaps(other: WorkspaceIdentity) {
    return process.platform === 'win32' && nestedPaths(this.canonicalPath, other.canonicalPath) ||
      this.physicalKey === other.physicalKey || this.ancestors.includes(other.physicalKey) ||
      other.ancestors.includes(this.physicalKey)
  }

  // SQLite retains these keys even if an old canonical path has gone
  // offline. Test both directions of containment without following links.
  exclude(blocked: ReadonlySet<string>) {
    if (!blocked.size) return
    const check = (key: string) => requireSafe(!blocked.has(key), ErrorCode.LOCK_CONFLICT)
    this.verify()
    check(this.physicalKey)
    this.ancestors.forEach(check)
    let remaining = 50_000
    const visit = (dir: string) => {
      requireSafe(realpathSync.native(dir) === dir)
      for (const name of readdirSync(dir)) {
        requireSafe(--remaining >= 0, ErrorCode.CONTEXT_LIMIT)
        const path = join(dir, name)
        const stat = lstatSync(path, { bigint: true })
        if (stat.isDirectory()) {
          check(physicalKey(stat))
          requireSafe(stat.dev.toString() === this.physicalKey.split(':')[0])
          visit(path)
        }
      }
    }
    try { visit(this.canonicalPath) }
    catch (e) {
      if (e instanceof WorkspaceError) throw e
      throw new WorkspaceError(ErrorCode.LOCK_CONFLICT)
    }
    this.verify()
  }

  // Contract §4: no new nested bindings. Existing aliases reuse one physical key.
  checkBinding(existing: readonly WorkspaceIdentity[]) {
    this.verify()
    for (const root of existing) {
      root.verify()
      requireSafe(root.physicalKey === this.physicalKey || !root.overlaps(this), ErrorCode.LOCK_CONFLICT)
    }
  }
}

// Resolve from the main process' current grant table. Returning a grant attests
// user, window, binding, volume and (for reveal) a fresh native gesture.
export type Grants = (id: string, purpose: 'read' | 'write' | 'reveal') =>
  { workspace: Workspace; identity: WorkspaceIdentity } | null

export function authorized(grants: Grants, supplied: Workspace, purpose: Parameters<Grants>[1]) {
  requireSafe(isId(supplied.id), ErrorCode.UNAUTHORIZED)
  const grant = grants(supplied.id, purpose)
  requireSafe(grant && grant.workspace.id === supplied.id && grant.workspace.grantRef === supplied.grantRef &&
    grant.workspace.bindingRev === supplied.bindingRev, ErrorCode.UNAUTHORIZED)
  const { identity, workspace } = grant
  requireSafe(workspace.physicalKey === identity.physicalKey && pathKey(workspace.canonicalPath) === pathKey(identity.canonicalPath) &&
    supplied.physicalKey === identity.physicalKey && pathKey(supplied.canonicalPath) === pathKey(identity.canonicalPath), ErrorCode.BASE_CHANGED)
  identity.verify()
  return identity
}

export function revealWorkspaceInFinder(workspace: Workspace, grants: Grants,
                                        showItemInFolder: (path: string) => void): void {
  const root = authorized(grants, workspace, 'reveal')
  requireSafe(!lstatSync(root.canonicalPath).isSymbolicLink(), ErrorCode.BASE_CHANGED)
  showItemInFolder(root.canonicalPath)
}

// One rule per path component for snapshots, file grants, publication,
// historical diffs and exported material. Check normalized aliases too.
export function sensitive(name: string) {
  const key = name.normalize('NFKC').toLowerCase()
  return !key || key.startsWith('.') || key.endsWith('.') || key.trim() !== key ||
    /[\\/:*?"<>|%[\]{}\p{Cc}\p{Cf}]/u.test(key) ||
    /^(?:con|conin\$|conout\$|prn|aux|nul|com\d|lpt\d)(?:\.|$)/.test(key) ||
    /\.env|auth|cookie|token|secret|credential|service[-_ ]?account|(?:private|api|access)[-_ ]?key/.test(key) ||
    /(?:^|[._-])(?:passwords?|passwd|known_hosts|keychain|login data|web data|pem|p12|pfx)(?:[._-]|$)/.test(key) ||
    /(?:^|[._-])id_(?:rsa|dsa|ecdsa|ed25519)/.test(key) ||
    /\.(?:key|kdbx|keystore|jks|keychain-db|gpg|mobileprovision|app|bundle|framework|pkg)$/.test(key) ||
    /^(?:node_modules|vendor|build|dist|hooks|__pycache__|target|deps)$/.test(key) ||
    /^(?:package(?:-lock)?\.json|composer\.json|tsconfig.*\.json|.+\.config\..+|.*rc\.js)$/.test(key)
}

export function relativeParts(path: string) {
  requireSafe(typeof path === 'string' && path.length <= 1024 && !isAbsolute(path))
  const parts = path.split('/')
  requireSafe(!parts.some(sensitive))
  return parts
}

// Pin and revalidate each ordinary directory. Final operations additionally
// verify file descriptors, and publishing is relative to a pinned cwd.
export function withParent<T>(root: WorkspaceIdentity, path: string,
                              action: (parent: string, name: string, fd: number | null) => T,
                              blocked?: ReadonlySet<string>): T {
  const parts = relativeParts(path)
  const name = parts.pop()!
  let parent = root.canonicalPath
  const fds: number[] = []
  const pins = new Map<string,string>()
  try {
    root.verify()
    for (const part of ['', ...parts]) {
      if (part) parent = join(parent, part)
      const fd = process.platform === 'win32' ? null :
        openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
      if (fd !== null) fds.push(fd)
      const stat = fd === null ? lstatSync(parent,{ bigint:true }) : fstatSync(fd, { bigint: true })
      pins.set(parent,physicalKey(stat))
      requireSafe(!blocked?.has(physicalKey(stat)), ErrorCode.LOCK_CONFLICT)
      requireSafe(stat.isDirectory() && stat.dev.toString() === root.physicalKey.split(':')[0] &&
        realpathSync.native(parent) === parent && (part || physicalKey(stat) === root.physicalKey))
    }
    const result = action(parent, name, fds.at(-1) ?? null)
    for (const [path,key] of pins) requireSafe(key === physicalKey(lstatSync(path, { bigint: true })) &&
      realpathSync.native(path) === path, ErrorCode.BASE_CHANGED)
    root.verify()
    return result
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    throw new WorkspaceError(ErrorCode.UNSAFE_PATH)
  } finally { for (const fd of fds.reverse()) closeSync(fd) }
}
