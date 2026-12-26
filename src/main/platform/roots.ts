import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathKey } from './paths'
import { privateAcl } from './windows'

// Stage 3 calls this before requestSingleInstanceLock and pins app.userData.
// Inspect only known profile locations; never search the home directory.
export function selectDataRoot(appData: string, explicit?: string) {
  const legacy = join(appData,'Y信')
  const candidates = explicit ? [explicit] : ['Y信','yxin','YChat'].map(name => join(appData,name,'yxin-data'))
  const existing = new Map<string,string>()
  for (const root of candidates) {
    if (!isAbsolute(root)) throw Error('Invalid data root')
    const st = lstatSync(root,{bigint:true,throwIfNoEntry:false})
    if (!st) continue
    if (!st.isDirectory() || pathKey(realpathSync.native(root)) !== pathKey(root) ||
      (process.platform === 'win32' ? !privateAcl(root) : st.uid !== BigInt(process.getuid!()) || !!(st.mode & 0o077n)))
      throw Error('Unsafe data root')
    const db = lstatSync(join(root,'yxin.sqlite'),{bigint:true,throwIfNoEntry:false})
    if (!db) continue
    if (!db.isFile() || db.nlink !== 1n || db.dev !== st.dev) throw Error('Unsafe database')
    existing.set(st.dev+':'+st.ino,root)
  }
  if (existing.size > 1) throw Error('Multiple data roots')
  return { userData:legacy, root:existing.values().next().value ?? candidates[0]! }
}
