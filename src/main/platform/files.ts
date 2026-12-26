import { closeSync, constants, fsyncSync, lstatSync, openSync, realpathSync } from 'node:fs'
import { pathKey } from './paths'
import { privateAcl } from './windows'

export function directorySync(path: string) {
  if (process.platform === 'win32') {
    // Node cannot open an NTFS directory for FlushFileBuffers. File data is
    // flushed separately. Verify namespace and rely on the durable intent
    // plus readback for recovery, never suppress a failed file flush.
    const st = lstatSync(path,{bigint:true})
    if (!st.isDirectory() || !st.ino || pathKey(realpathSync.native(path)) !== pathKey(path)) throw Error('Directory changed')
    return
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function owned(path: string, stat: { uid:number; mode:number }, denied: number) {
  return process.platform === 'win32' ? privateAcl(path) :
    stat.uid === process.getuid!() && !(stat.mode & denied)
}
