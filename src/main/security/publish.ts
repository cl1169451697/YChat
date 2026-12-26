import { lstatSync } from 'node:fs'
import { gitRuntime } from '../platform/paths'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { ErrorCode } from '@shared/contracts'
import { requireSafe, type Baseline } from '../workspace'

// Node has no linkat. A short, fixed Node helper pins its cwd and compares it
// to the parent's inherited directory descriptor *before* creating anything.
// No project code, module search path, shell or user-supplied argv. The text
// and validated leaf name travel on stdin. A failed proof never retries.
const helper = String.raw`
const fs = require('node:fs')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
function same(a, b) { return a.dev === b.dev && a.ino === b.ino }
function check() {
  const stat = fs.statSync('.', {bigint:true})
  if (stat.dev + ':' + stat.ino !== input.parentKey ||
      (process.platform !== 'win32' && !same(stat, fs.fstatSync(3, {bigint:true}))) ||
      !same(stat, fs.lstatSync(input.parent, {bigint:true})) ||
      fs.realpathSync.native(input.parent) !== input.parent) throw Error()
}
// The immutable manifest arrives on stdin, never from the project. Check
// topology and file identity/ctime again here, including entries whose bytes
// may not be read. No untrusted symlinks, filters or project code.
function unchanged() {
  const { root, base } = input
  const key = stat => stat.dev + ':' + stat.ino
  if (fs.realpathSync.native(root) !== root || key(fs.lstatSync(root, {bigint:true})) !== base.rootKey)
    return false
  const files = new Map(base.files.map(f => [f.path, f]))
  const dirs = new Map(Object.entries(base.directories))
  const git = (...args) => require('node:child_process').execFileSync(input.runtime.git,
    ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + input.runtime.hooks, ...args],
    { cwd: root, env: { ...input.runtime.env, GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      timeout: 3000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const metadata = fs.lstatSync(join(root, '.git'), {throwIfNoEntry:false})
  if (!!metadata !== !!base.git) return false
  if (base.git) {
    if ((!metadata.isDirectory() && !metadata.isFile()) ||
        createHash('sha256').update(git('ls-files','--stage','-z')).digest('hex') !== base.git.indexSha256 ||
        (git('rev-parse','--revs-only','HEAD').trim() || null) !== base.git.head) return false
  }
  function walk(dir, prefix) {
    if (fs.realpathSync.native(dir) !== dir) return false
    for (const name of fs.readdirSync(dir)) {
      if (name === '.git' || dir === input.parent && name === input.temp) continue
      const path = prefix + name
      const stat = fs.lstatSync(join(dir,name), {bigint:true})
      if (stat.isDirectory()) {
        if (dirs.get(path) !== key(stat) || !walk(join(dir,name), path + '/')) return false
        dirs.delete(path)
      } else {
        const before = files.get(path)
        if (!before || before.key !== key(stat) || before.size !== Number(stat.size) ||
            before.mtime !== String(stat.mtimeNs) || before.ctime !== String(stat.ctimeNs)) return false
        if (before.sha256 !== null) {
          if (!stat.isFile() || stat.nlink !== 1n) return false
          const fd = fs.openSync(join(dir,name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
          try {
            const opened = fs.fstatSync(fd, {bigint:true})
            if (!same(opened, stat) || opened.ctimeNs !== stat.ctimeNs ||
                createHash('sha256').update(fs.readFileSync(fd)).digest('hex') !== before.sha256 ||
                fs.fstatSync(fd, {bigint:true}).ctimeNs !== stat.ctimeNs) return false
          } finally { fs.closeSync(fd) }
        }
        files.delete(path)
      }
    }
    return true
  }
  return walk(root, '') && !files.size && !dirs.size
}
check()
const fd = fs.openSync(input.temp, 'wx+', 0o600)
function ours() {
  const file = fs.lstatSync(input.temp, {bigint:true, throwIfNoEntry:false})
  return file && same(file, fs.fstatSync(fd, {bigint:true}))
}
try {
  fs.writeFileSync(fd, input.content)
  fs.fsyncSync(fd)
  const bytes = Buffer.alloc(Buffer.byteLength(input.content))
  if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length ||
      createHash('sha256').update(bytes).digest('hex') !== input.hash) throw Error()
  let stable = false
  try { stable = unchanged() } catch { /* reject before publication */ }
  check()
  if (!ours()) throw Error()
  if (!stable) process.exitCode = 17
  else {
    try { fs.linkSync(input.temp, input.name) }
    catch (error) { if (error.code === 'EEXIST') process.exitCode = 17
                    else throw error }
  }
} finally {
  if (ours()) fs.unlinkSync(input.temp)
  fs.closeSync(fd)
  if (process.platform !== 'win32') fs.fsyncSync(3)
}
`

export function publish(parent: string, name: string, dir: number | null, content: string, hash: string,
                        root: string, base: Baseline) {
  requireSafe(name && !name.startsWith('.') && !name.includes('/') && !name.includes('\\'))
  const pin = lstatSync(parent,{ bigint:true })
  const parentKey = pin.dev + ':' + pin.ino
  requireSafe(parent === root ? parentKey === base.rootKey : Object.values(base.directories).includes(parentKey))
  const runtime = gitRuntime()
  const { status } = spawnSync(process.execPath, ['-e', helper], {
    cwd: parent, env: { ...runtime.env, ELECTRON_RUN_AS_NODE: '1' }, shell: false,
    input: JSON.stringify({ parentKey, runtime, parent, name, content, hash, root, base, temp: '.yxin-' + randomUUID() }),
    stdio: dir === null ? ['pipe','ignore','ignore'] : ['pipe', 'ignore', 'ignore', dir], timeout: 5000, killSignal: 'SIGKILL',
  })
  requireSafe(status !== 17, ErrorCode.BASE_CHANGED)
  requireSafe(status === 0, ErrorCode.STOP_UNVERIFIED)
}
