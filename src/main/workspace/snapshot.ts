import { gitRuntime } from '../platform/paths'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { ErrorCode, type CodeVersion, type Workspace } from '@shared/contracts'
import { authorized, type Grants, physicalKey, requireSafe, sensitive, withParent,
  WorkspaceError, type WorkspaceIdentity } from './identity'

export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
export const MAX_TEXT_BYTES = 256 * 1024

export function textOnly(text: string) {
  return typeof text === 'string' && Buffer.byteLength(text, 'utf8') <= MAX_TEXT_BYTES &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) && Buffer.from(text).toString('utf8') === text
}

export type FileRecord = {
  mode: number; uid: number; gid: number
  path: string; key: string; size: number; mtime: string; ctime: string
  sha256: string | null; gitBlob: string | null; executable: boolean
}
export type GitState = {
  head: string | null; indexSha256: string; staged: string[]; unstaged: string[]
  untracked: string[]; dirty: string[]
}
export type Baseline = {
  id: string; workspaceId: string; bindingRev: number; rootKey: string
  files: FileRecord[]; directories: Readonly<Record<string, string>>; git: GitState | null; fingerprint: string
}

function readRegular(root: WorkspaceIdentity, relative: string, limit: number) {
  return withParent(root, relative, (parent, name, dir) => {
    const path = join(parent, name)
    const pin = dir === null ? lstatSync(parent,{ bigint:true }) : fstatSync(dir,{ bigint:true })
    const before = lstatSync(path, { bigint: true })
    requireSafe(before.isFile() && before.nlink === 1n && before.dev === pin.dev &&
      realpathSync.native(path) === path)
    requireSafe(before.size <= BigInt(limit), ErrorCode.CONTEXT_LIMIT)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd, { bigint: true })
      requireSafe(stat.isFile() && physicalKey(stat) === physicalKey(before) && stat.ctimeNs === before.ctimeNs &&
        realpathSync.native(path) === path &&
        physicalKey(lstatSync(parent, { bigint: true })) === physicalKey(pin))
      const bytes = Buffer.alloc(Number(stat.size))
      let pos = 0
      while (pos < bytes.length) {
        const count = readSync(fd, bytes, pos, bytes.length - pos, pos)
        requireSafe(count, ErrorCode.BASE_CHANGED)
        pos += count
      }
      requireSafe(fstatSync(fd, { bigint: true }).ctimeNs === stat.ctimeNs &&
        physicalKey(lstatSync(path, { bigint: true })) === physicalKey(stat), ErrorCode.BASE_CHANGED)
      return bytes
    } finally { closeSync(fd) }
  })
}

// No git status, checkout, diff filters, hooks or lazy fetching of missing objects.
// Compare raw index/tree entries against local bytes, conservatively treating
// transformed files (e.g. line endings) as dirty.
function gitState(cwd: string, files: FileRecord[]): GitState | null {
  const metadata = lstatSync(join(cwd, '.git'), { throwIfNoEntry: false })
  if (!metadata) return null
  requireSafe(metadata.isDirectory() || metadata.isFile())
  const runtime = gitRuntime()
  const git = (...args: string[]) => execFileSync(runtime.git,
    ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + runtime.hooks, ...args],
    { cwd, env: { ...runtime.env, GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      shell: false, timeout: 5000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    const head = git('rev-parse', '--revs-only', '--verify', '--quiet', 'HEAD').trim()
    return compare(head)
  } catch {
    // A repository with no first commit has a symbolic HEAD and no local branch.
    try {
      const ref = git('symbolic-ref', 'HEAD').trim()
      requireSafe(ref.startsWith('refs/heads/') && git('for-each-ref', '--format=%(refname)', ref) === '')
      return compare(null)
    } catch { throw new WorkspaceError(ErrorCode.BASE_CHANGED) }
  }

  function compare(head: string | null) {
    const records = (raw: string) => raw.split('\0').filter(Boolean)
    const index = git('ls-files', '--stage', '-z')
    const entries = new Map<string, string>()
    const tree = new Map<string, string>()
    const conflicts = new Set<string>()
    for (const line of records(index)) {
      const [mode, hash, stage] = line.slice(0, line.indexOf('\t')).split(' ')
      const path = line.slice(line.indexOf('\t') + 1)
      if (stage !== '0') conflicts.add(path)
      entries.set(path, mode + ':' + hash)
    }
    if (head) for (const line of records(git('ls-tree', '-rz', head))) {
      const [mode, , hash] = line.split(' ')
      tree.set(line.slice(line.indexOf('\t') + 1), mode + ':' + hash!.split('\t')[0])
    }
    const working = new Map(files.map(file =>
      [file.path, (file.executable ? '100755:' : '100644:') + file.gitBlob]))
    const staged = [...new Set([...tree.keys(), ...entries.keys()])]
      .filter(path => conflicts.has(path) || tree.get(path) !== entries.get(path))
    const unstaged = [...entries.keys()].filter(path => conflicts.has(path) || working.get(path) !== entries.get(path))
    const untracked = records(git('ls-files', '--others', '--exclude-standard', '-z'))
    const dirty = [...new Set([...staged, ...unstaged, ...untracked])].sort()
    return { head, indexSha256: sha256(index), staged, unstaged, untracked, dirty }
  }
}

function manifest(root: WorkspaceIdentity) {
  const files: FileRecord[] = []
  const directories: Record<string, string> = Object.create(null)
  let remaining = 512 * 1024 * 1024
  let entries = 0
  function walk(prefix: string, privateDir: boolean) {
    const directory = join(root.canonicalPath, prefix, '.')
    requireSafe(realpathSync.native(directory) === directory)
    for (const name of readdirSync(directory).sort()) {
      if (name === '.git') continue
      requireSafe(++entries <= 50_000, ErrorCode.CONTEXT_LIMIT)
      const path = prefix + name
      const stat = lstatSync(join(directory, name), { bigint: true })
      requireSafe(stat.dev.toString() === root.physicalKey.split(':')[0])
      const hidden = privateDir || sensitive(name)
      if (stat.isDirectory()) {
        directories[path] = physicalKey(stat)
        walk(path + '/', hidden)
        continue
      }
      // Record private/special entries by metadata only, never follow or open them.
      const bytes = !hidden && stat.isFile() && stat.nlink === 1n
        ? readRegular(root, path, remaining) : null
      if (bytes) remaining -= bytes.length
      files.push({ path, mode: Number(stat.mode & 0o7777n), uid: Number(stat.uid), gid: Number(stat.gid), key: physicalKey(stat), size: Number(stat.size),
        mtime: stat.mtimeNs.toString(), ctime: stat.ctimeNs.toString(),
        sha256: bytes ? sha256(bytes) : null, executable: !!(stat.mode & 0o111n),
        gitBlob: bytes ? createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') : null })
    }
  }
  walk('', false)
  return { files, directories: Object.freeze(directories) }
}

export function changedPaths(before: Baseline, after: Baseline): string[] {
  const map = (base: Baseline) => new Map(base.files.map(file => [file.path, JSON.stringify(file)]))
  const a = map(before)
  const b = map(after)
  const directories = new Set([...Object.keys(before.directories), ...Object.keys(after.directories)])
  return [...new Set([...a.keys(), ...b.keys(), ...directories])].filter(path =>
    a.get(path) !== b.get(path) || before.directories[path] !== after.directories[path])
}

export function externalChanges(before: Baseline, after: Baseline, created: string) {
  const paths = changedPaths(before, after).filter(path => path !== created)
  if (before.git?.head !== after.git?.head) paths.push('.git/HEAD')
  if (before.git?.indexSha256 !== after.git?.indexSha256) paths.push('.git/index')
  return paths
}

export class WorkspaceSnapshotService {
  private readonly issued = new WeakSet<Baseline>()
  private readonly selection = new WeakMap<Baseline, string>()
  constructor(readonly grants: Grants) {}

  capture(workspace: Workspace): Baseline {
    const root = authorized(this.grants, workspace, 'read')
    const { files, directories } = manifest(root)
    const git = gitState(root.canonicalPath, files)
    root.verify()
    const data = { files, directories, git, workspaceId: workspace.id, rootKey: root.physicalKey,
      bindingRev: workspace.bindingRev }
    const fingerprint = sha256(JSON.stringify(data))
    for (const file of files) Object.freeze(file)
    Object.freeze(files)
    if (git) {
      for (const value of Object.values(git)) if (Array.isArray(value)) Object.freeze(value)
      Object.freeze(git)
    }
    const base = Object.freeze({ ...data, fingerprint, id: randomUUID() })
    this.issued.add(base)
    return base
  }

  unchanged(workspace: Workspace, base: Baseline) {
    return this.issued.has(base) && this.capture(workspace).fingerprint === base.fingerprint
  }

  evidence(workspace: Workspace, base: Baseline, paths: readonly string[]): CodeVersion {
    const root = authorized(this.grants, workspace, 'read')
    requireSafe(this.issued.has(base) && base.workspaceId === workspace.id &&
      base.bindingRev === workspace.bindingRev && base.rootKey === root.physicalKey, ErrorCode.BASE_CHANGED)
    let remaining = MAX_TEXT_BYTES
    const files = [...new Set(paths)].map(path => {
      const bytes = readRegular(root, path, remaining)
      remaining -= bytes.length
      const hash = sha256(bytes)
      requireSafe(base.files.some(file => file.path === path && file.sha256 === hash), ErrorCode.BASE_CHANGED)
      const text = bytes.toString('utf8')
      requireSafe(textOnly(text) && sha256(text) === hash)
      return Object.freeze({ path, sha256: hash, text })
    })
    requireSafe(this.unchanged(workspace, base), ErrorCode.BASE_CHANGED)
    const selection = JSON.stringify(files.map(file => file.path))
    const previous = this.selection.get(base)
    requireSafe(previous === undefined || previous === selection, ErrorCode.BASE_CHANGED)
    this.selection.set(base, selection)
    Object.freeze(files)
    return Object.freeze({ id: base.id, workspaceId: workspace.id, bindingRev: workspace.bindingRev, files })
  }
}
