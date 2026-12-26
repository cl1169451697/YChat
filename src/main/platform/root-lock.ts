import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// A separate, empty SQLite lock file provides OS-backed, process-lifetime
// exclusion even if Chromium profiles differ. Never modify the app DB schema,
// delete a stale PID file or take the lock by unlinking another owner's file.
export function lockDataRoot(root: string) {
  const name = join(root,'.yxin-root-lock')
  const before = lstatSync(name,{bigint:true,throwIfNoEntry:false})
  if (before && (!before.isFile() || before.nlink !== 1n || before.size !== 0n)) throw Error('Unsafe lock')
  const db = new DatabaseSync(name,{allowExtension:false})
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
    const after = lstatSync(name,{bigint:true})
    if (!after.isFile() || after.nlink !== 1n || after.dev !== lstatSync(root,{bigint:true}).dev ||
        before && (before.dev !== after.dev || before.ino !== after.ino)) throw Error('Lock changed')
    return () => db.close()
  } catch (error) {
    db.close()
    throw error
  }
}
