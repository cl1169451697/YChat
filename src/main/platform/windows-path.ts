import { lstatSync, realpathSync, type BigIntStats } from 'node:fs'
import { win32 } from 'node:path'
import { drivePath } from './paths'

type Entry = Pick<BigIntStats, 'dev' | 'ino' | 'isSymbolicLink' | 'isDirectory'>
const stat = (path: string): Entry => lstatSync(path, { bigint: true })

// Windows expands DOS names even when no link was traversed. For each
// differing prefix prove that both spellings identify the same ordinary
// entry. Never accept a junction just because its destination is valid.
export function canonicalWindowsPath(raw: string, real: (path: string) => string = realpathSync.native,
                                     inspect: (path: string) => Entry = stat) {
  const path = drivePath(raw)
  const canonical = drivePath(real(path))
  let named = path, resolved = canonical
  while (named !== resolved) {
    if (named === win32.dirname(named) || resolved === win32.dirname(resolved))
      throw Error('Unexpected Windows path root')
    const a = inspect(named), b = inspect(resolved)
    if (a.isSymbolicLink() || b.isSymbolicLink() || !a.ino || a.dev !== b.dev || a.ino !== b.ino ||
        (named !== path && (!a.isDirectory() || !b.isDirectory())))
      throw Error('Unexpected Windows path identity')
    named = win32.dirname(named)
    resolved = win32.dirname(resolved)
  }
  return canonical
}
