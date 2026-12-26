import { windowsExecutable } from '../platform/cli'
import { privateAcl } from '../platform/windows'
import { systemRoot, system32 } from '../platform/paths'
import { accessSync, constants, realpathSync, statSync, type BigIntStats } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { ENGINE_COMMAND, type Engine } from '@shared/contracts'
import { DriverError } from './errors'

export type Executable = Readonly<{ path: string; fingerprint: string }>

export const fingerprint = (file: BigIntStats) => [file.dev, file.ino, file.ctimeNs, file.size].join(':')

export function executable(path: string, engine?: Engine): Executable {
  try {
    if (process.platform === 'win32') return windowsExecutable(path, engine)
    if (!isAbsolute(path) || /[\0\r\n]/.test(path)) throw new Error()
    if (engine && basename(path) !== ENGINE_COMMAND[engine]) throw new Error()
    const target = realpathSync.native(path)
    const file = statSync(target, { bigint: true })
    if (!file.isFile() || (file.mode & 0o022n) !== 0n ||
        (file.uid !== 0n && file.uid !== BigInt(process.getuid!()))) throw new Error()
    accessSync(target, constants.X_OK)
    return Object.freeze({ path: target, fingerprint: fingerprint(file) })
  } catch {
    throw new DriverError('DRIVER_UNAVAILABLE')
  }
}

export type Launch = {
  file: Executable
  args: readonly string[]
  // Supplied only by the main-process isolation service. Never use the project as cwd.
  cwd: string
  home: string
  // agy resolves its OS login against HOME. Its writable data and work
  // directories remain inside the sandbox checked below.
  loginHome?: string
}

export function checkedLaunch({ file, args, cwd, home, loginHome }: Launch) {
  const current = executable(file.path)
  if (current.path !== file.path || current.fingerprint !== file.fingerprint ||
      !Array.isArray(args) || args.some(value => typeof value !== 'string' || value.includes('\0')))
    throw new DriverError('DRIVER_UNAVAILABLE')
  for (const dir of [cwd, home]) {
    const stat = statSync(dir)
    if (!isAbsolute(dir) || !stat.isDirectory() || realpathSync.native(dir) !== dir ||
        (process.platform === 'win32' ? !privateAcl(dir) : stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0))
      throw new DriverError('ISOLATION_REQUIRED')
  }
  return {
    file: current.path, args: [...args], cwd,
    env: { ...(process.platform === 'win32'
        ? { PATH: system32(), SystemRoot: systemRoot(), USERPROFILE: home, APPDATA: join(home,'appdata'),
          LOCALAPPDATA: join(home,'local'), TEMP: join(home,'tmp'), TMP: join(home,'tmp') }
        : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }), LANG: 'en_US.UTF-8', HOME: loginHome ?? home,
      CODEX_HOME: join(home, '.codex'), XDG_CONFIG_HOME: join(home, '.config'),
      XDG_CACHE_HOME: join(home, '.cache'), TMPDIR: join(home, 'tmp') },
  }
}
