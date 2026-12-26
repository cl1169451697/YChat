import { win32 } from 'node:path'

export function drivePath(raw: string) {
  const path = raw.replaceAll('/', '\\')
  if (!/^[a-z]:\\/i.test(path) || path.length > 32760 ||
    path.slice(3).split('\\').some(part => !part || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
      /^(?:aux|nul|prn|con|com\d|lpt\d|conin\$|conout\$)(?:\.|$)/i.test(part.normalize('NFKC'))))
    throw new Error('Unsafe drive path')
  return path[0]!.toUpperCase() + path.slice(1)
}

export function encodeCli(path: string) {
  return '/' + drivePath(path).replaceAll('\\', '/')
}
export function decodeCli(value: string) {
  const path = drivePath(value.slice(1))
  if (encodeCli(path) !== value) throw new Error('Invalid persisted CLI path')
  return path
}
export const pathKey = (path: string, windows = process.platform === 'win32') =>
  windows ? win32.normalize(path).toLowerCase().replaceAll('\\', '/') : path

export function nestedPaths(left: string, right: string, windows = process.platform === 'win32') {
  const a = pathKey(left, windows), b = pathKey(right, windows)
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
}

export function systemRoot(env = process.env) {
  const root = Object.entries(env).find(([k]) => k.toLowerCase() === 'systemroot')?.[1] ||
    Object.entries(env).find(([k]) => k.toLowerCase() === 'windir')?.[1]
  return drivePath(root || 'C:\\Windows')
}
export const system32 = (env = process.env) => win32.join(systemRoot(env), 'System32')

export function gitRuntime() {
  if (process.platform !== 'win32')
    return { git: '/usr/bin/git', hooks: '/dev/null', env: { PATH: '/usr/bin:/bin', HOME: '/var/empty' } }
  const git = win32.join(drivePath(process.env.ProgramFiles!), 'Git', 'cmd', 'git.exe')
  return { git, hooks: 'NUL', env: { SystemRoot: systemRoot(), PATH: system32(), GIT_CONFIG_GLOBAL: 'NUL' } }
}
